import assert from 'node:assert/strict';
import test from 'node:test';
import { signedUrl } from './r2';
import { backupWarning, downloadLink, listBackups, listRestores, newRestoreId, readBackupSettings, startBackup, startRestore, type BackupSettings } from './backups';
import { staffMayCall } from '../access/staffAccess';

const env = {
  BACKUP_ENV: 'test', BACKUP_R2_ACCOUNT_ID: 'acc', BACKUP_R2_ACCESS_KEY_ID: 'key-id', BACKUP_R2_SECRET_ACCESS_KEY: 'key-secret',
  BACKUP_R2_BUCKET: 'bucket', BACKUP_GITHUB_TOKEN: 'gh-token', BACKUP_GITHUB_REPO: 'owner/repo', BACKUP_GITHUB_REF: 'main',
};
const settings = (readBackupSettings(env) as { settings: BackupSettings }).settings;

test('the signature matches the worked example in Amazon\'s documentation', () => {
  const url = signedUrl({
    host: 'examplebucket.s3.amazonaws.com', region: 'us-east-1', pathPrefix: '',
    accessKeyId: 'AKIAIOSFODNN7EXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
  }, 'test.txt', {}, 86400, new Date('2013-05-24T00:00:00Z'));
  assert.match(url, /X-Amz-Signature=aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404$/);
});

test('missing settings are named, and the environment must be test or production', () => {
  assert.deepEqual(readBackupSettings({ ...env, BACKUP_GITHUB_TOKEN: ' ' }), { missing: ['BACKUP_GITHUB_TOKEN'] });
  assert.deepEqual(readBackupSettings({ ...env, BACKUP_ENV: 'live' }), { missing: ['BACKUP_ENV'] });
});

const manifest = (createdAt: string, status: string, kind = 'nightly') => ({ createdAt, status, kind, size: 100 });
const files: Record<string, object> = {
  '2026-11-01T19-30-00Z-nightly': manifest('2026-11-01T19:30:00Z', 'OK'),
  '2026-12-06T19-30-00Z-nightly': manifest('2026-12-06T19:30:00Z', 'OK'),
  '2026-12-07T19-30-00Z-nightly': manifest('2026-12-07T19:30:00Z', 'FAILED'),
};
const storage = (async (url: string) => {
  const parsed = new URL(url);
  if (parsed.searchParams.get('list-type') === '2') {
    assert.equal(parsed.searchParams.get('prefix'), 'test/backups/');
    return new Response(Object.keys(files).map(id => `<Key>test/backups/${id}.json</Key>`).join('') + '<Key>test/backups/../x.json</Key>');
  }
  return Response.json(files[parsed.pathname.split('/').pop()!.replace('.json', '')]);
}) as unknown as typeof fetch;

test('backups are listed newest first, with each month\'s first good copy marked', async () => {
  const list = await listBackups(settings, storage);
  assert.deepEqual(list.map(b => [b.id.slice(0, 10), b.status, b.monthly]), [
    ['2026-12-07', 'FAILED', false], ['2026-12-06', 'OK', true], ['2026-11-01', 'OK', true],
  ]);
  assert.equal(backupWarning(list, new Date('2026-12-07T20:00:00Z')), 'The last backup failed.');
  assert.equal(backupWarning(list.slice(1), new Date('2026-12-07T20:00:00Z')), null);
  assert.equal(backupWarning(list.slice(1), new Date('2026-12-08T20:00:00Z')), 'There has been no successful backup for more than a day.');
  assert.equal(backupWarning([]), 'There is no successful backup yet.');
});

test('the download link points at the encrypted file and carries no secret', () => {
  const url = downloadLink(settings, '2026-12-06T19-30-00Z-nightly');
  assert.ok(url.startsWith('https://acc.r2.cloudflarestorage.com/bucket/test/backups/2026-12-06T19-30-00Z-nightly.ppbk?'));
  assert.ok(url.includes('X-Amz-Expires=300') && !url.includes('key-secret'));
});

test('"Back up now" starts the job for this site\'s own environment', async () => {
  let sent: { url: string; body: unknown } | null = null;
  await startBackup(settings, (async (url: string, init: RequestInit) => {
    sent = { url, body: JSON.parse(String(init.body)) };
    return new Response(null, { status: 204 });
  }) as unknown as typeof fetch);
  assert.deepEqual(sent, {
    url: 'https://api.github.com/repos/owner/repo/actions/workflows/backup.yml/dispatches',
    body: { ref: 'main', inputs: { environment: 'test', kind: 'manual' } },
  });
  await assert.rejects(startBackup(settings, (async () => new Response('no', { status: 403 })) as unknown as typeof fetch), /403/);
});

test('a staff login can never reach backups', () => {
  const all = { access: { attendanceDashboard: 'VIEW', reports: 'VIEW' }, mustChangePassword: false } as const;
  for (const [method, path] of [['GET', '/backups'], ['POST', '/backups/run'], ['GET', '/backups/x/download'], ['POST', '/backups/x/restore']] as const) {
    assert.equal(staffMayCall(all, method, path), false);
  }
});

const records: Record<string, object> = {
  '2026-12-09T10-00-00Z-restore': { startedAt: '2026-12-09T10:00:00Z', backupId: '2026-12-06T19-30-00Z-nightly', status: 'OK', step: 'Finished', safetyBackupId: '2026-12-09T10-00-30Z-manual', finishedAt: '2026-12-09T10:09:00Z' },
  '2026-12-09T12-00-00Z-restore': { startedAt: '2026-12-09T12:00:00Z', backupId: '2026-12-06T19-30-00Z-nightly', status: 'RUNNING', step: 'Putting the database data back' },
};
const restoreStorage = (async (url: string) => {
  const parsed = new URL(url);
  if (parsed.searchParams.get('list-type') === '2') {
    assert.equal(parsed.searchParams.get('prefix'), 'test/restores/');
    return new Response(Object.keys(records).map(id => `<Key>test/restores/${id}.json</Key>`).join('') + '<Key>test/restores/other.json</Key>');
  }
  return Response.json(records[parsed.pathname.split('/').pop()!.replace('.json', '')]);
}) as unknown as typeof fetch;

test('restores are listed newest first; one that stopped reporting is shown as failed', async () => {
  const fresh = await listRestores(settings, restoreStorage, new Date('2026-12-09T12:30:00Z'));
  assert.deepEqual(fresh.map(r => [r.id.slice(11, 13), r.status, r.step]), [['12', 'RUNNING', 'Putting the database data back'], ['10', 'OK', 'Finished']]);
  assert.equal(fresh[1]!.safetyBackupId, '2026-12-09T10-00-30Z-manual');
  const stale = await listRestores(settings, restoreStorage, new Date('2026-12-09T15:00:00Z'));
  assert.equal(stale[0]!.status, 'FAILED');
  assert.match(stale[0]!.reason ?? '', /stopped reporting/);
});

test('starting a restore asks GitHub for restore.yml with the backup and a restore name', async () => {
  let call: { url: string; body: Record<string, unknown> } | null = null;
  await startRestore(settings, '2026-12-06T19-30-00Z-nightly', '2026-12-09T12-00-00Z-restore', (async (url: string, init: RequestInit) => {
    call = { url, body: JSON.parse(String(init.body)) };
    return new Response(null, { status: 204 });
  }) as unknown as typeof fetch);
  assert.equal(call!.url, 'https://api.github.com/repos/owner/repo/actions/workflows/restore.yml/dispatches');
  assert.deepEqual(call!.body, { ref: 'main', inputs: { environment: 'test', backup_id: '2026-12-06T19-30-00Z-nightly', restore_id: '2026-12-09T12-00-00Z-restore' } });
  await assert.rejects(startRestore(settings, 'a', 'b', (async () => new Response('no', { status: 404 })) as unknown as typeof fetch), /404/);
  assert.equal(newRestoreId(new Date('2026-12-09T12:00:00.500Z')), '2026-12-09T12-00-00Z-restore');
});

test('a running backup shows its step, is ignored by the warning, and is shown as failed once it goes quiet', async () => {
  const running = { createdAt: '2026-12-07T10:00:00Z', status: 'RUNNING', kind: 'manual', step: 'Copying uploaded files' };
  const one = (async (url: string) => {
    const parsed = new URL(url);
    if (parsed.searchParams.get('list-type') === '2') return new Response('<Key>test/backups/2026-12-07T10-00-00Z-manual.json</Key><Key>test/backups/2026-12-06T19-30-00Z-nightly.json</Key>');
    return Response.json(parsed.pathname.includes('manual') ? running : files['2026-12-06T19-30-00Z-nightly']);
  }) as unknown as typeof fetch;
  const now = new Date('2026-12-07T10:05:00Z');
  const list = await listBackups(settings, one, now);
  assert.deepEqual([list[0]!.status, list[0]!.step], ['RUNNING', 'Copying uploaded files']);
  assert.equal(backupWarning(list, now), null);
  const late = await listBackups(settings, one, new Date('2026-12-07T13:00:00Z'));
  assert.equal(late[0]!.status, 'FAILED');
  assert.match(late[0]!.reason ?? '', /stopped reporting/);
});
