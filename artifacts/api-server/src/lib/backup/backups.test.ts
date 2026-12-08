import assert from 'node:assert/strict';
import test from 'node:test';
import { signedUrl } from './r2';
import { backupWarning, downloadLink, listBackups, readBackupSettings, startBackup, type BackupSettings } from './backups';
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
  for (const [method, path] of [['GET', '/backups'], ['POST', '/backups/run'], ['GET', '/backups/x/download']] as const) {
    assert.equal(staffMayCall(all, method, path), false);
  }
});
