import assert from 'node:assert/strict';
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { loadScript, restore } from './restore.mjs';
import { backup, readConfig, run } from './run.mjs';

const PASS = 'a made-up backup password';
const RESTORE = '2026-12-09T14-00-00Z-restore';

/** The database tools and R2 are stood in for; tar, packing and encryption are real. */
async function rehearse({ layout = 'employees.id:int4\n' } = {}) {
  const r2 = await mkdtemp(join(tmpdir(), 'ppbk-restore-test-'));
  const stored = new Map();
  const loaded = [];
  const uploads = [];
  const local = key => join(r2, key.replace(/\//g, '_'));
  const keyOf = url => url.replace('s3://bucket/', '');
  let currentLayout = 'employees.id:int4\n';
  const exec = async (command, args, options) => {
    if (command === 'pg_dump') { await writeFile(args[args.indexOf('--file') + 1], 'dump'); return ''; }
    if (command === 'pg_restore') {
      if (args.includes('--file')) await writeFile(args[args.indexOf('--file') + 1], 'COPY employees FROM stdin;\n');
      return '';
    }
    if (command === 'psql') {
      if (args.includes('--file')) { loaded.push(await readFile(args[args.indexOf('--file') + 1], 'utf8')); return ''; }
      if (args.at(-1).includes('string_agg')) return 'public.employees, public.notification_outbox\n';
      return currentLayout;
    }
    if (command === 'tar') return run(command, args, options);
    if (args[0] === 's3' && args[1] === 'cp') {
      if (args[2].startsWith('s3://')) await copyFile(stored.get(keyOf(args[2])), args[3]);
      else { const key = keyOf(args[3]); await copyFile(args[2], local(key)); stored.set(key, local(key)); }
      return '';
    }
    if (args[0] === 's3api') return JSON.stringify({ Contents: [...stored.keys()].map(Key => ({ Key })) });
    throw new Error(`unexpected ${command}`);
  };
  const fetcher = async (url, init = {}) => {
    if (init.method === 'POST' && url.includes('/object/') && !url.includes('/object/list/')) { uploads.push(decodeURI(url.split('/storage/v1/object/')[1])); return new Response('{}'); }
    if (url.endsWith('/bucket') && init.method === 'POST') { uploads.push(`new bucket ${JSON.parse(init.body).id}`); return new Response('{}'); }
    if (url.endsWith('/bucket')) return Response.json([{ id: 'payslips' }]);
    if (url.includes('/object/list/')) return Response.json(JSON.parse(init.body).prefix === '' ? [{ name: '2026', id: null }] : [{ name: 'one.pdf', id: 'x' }]);
    return new Response('pdf-bytes');
  };
  const config = readConfig({
    DATABASE_URL: 'postgresql://u:secretpw@h/db', SUPABASE_URL: 'https://example.test', SUPABASE_SERVICE_ROLE_KEY: 'service-key',
    BACKUP_PASSPHRASE: PASS, R2_ACCOUNT_ID: 'acc', R2_ACCESS_KEY_ID: 'id', R2_SECRET_ACCESS_KEY: 'r2-secret', R2_BUCKET: 'bucket', BACKUP_ENV: 'test',
  });
  const made = await backup(config, { exec, fetcher, now: new Date('2026-12-08T19:30:00Z'), log: () => {} });
  currentLayout = layout;
  const go = (backupId = made.id, restoreId = RESTORE) => restore(config, { backupId, restoreId, exec, fetcher, now: new Date('2026-12-09T14:00:00Z'), log: () => {} });
  const status = async () => JSON.parse(await readFile(stored.get(`test/restores/${RESTORE}.json`), 'utf8'));
  return { go, made, stored, loaded, uploads, status, r2 };
}

test('the load script empties the tables, loads the saved rows and cancels queued messages in one transaction', () => {
  const sql = loadScript('public.a, public.b', '/tmp/data.sql');
  const lines = sql.split('\n');
  assert.equal(lines[0], 'begin;');
  assert.equal(lines.at(-1), 'commit;');
  assert.ok(sql.indexOf('truncate table public.a, public.b') < sql.indexOf('\i \'/tmp/data.sql\''));
  assert.ok(sql.indexOf('\i') < sql.indexOf("set status = 'CANCELLED'"));
});

test('a restore makes a safety backup first, loads the data, puts the files back and records the result', async () => {
  const { go, made, stored, loaded, uploads, status, r2 } = await rehearse();
  const done = await go();
  assert.equal(done.status, 'OK');
  assert.equal(loaded.length, 1);
  assert.match(loaded[0], /truncate table public\.employees, public\.notification_outbox/);
  assert.deepEqual(uploads, ['payslips/2026/one.pdf']);
  const record = await status();
  assert.equal(record.status, 'OK');
  assert.equal(record.backupId, made.id);
  assert.ok(record.safetyBackupId && record.safetyBackupId !== made.id);
  assert.ok(stored.has(`test/backups/${record.safetyBackupId}.ppbk`));
  await rm(r2, { recursive: true, force: true });
});

test('a backup from a different table layout is refused before anything is touched', async () => {
  const { go, stored, loaded, uploads, status, r2 } = await rehearse({ layout: 'employees.id:int4\nemployees.extra:text\n' });
  await assert.rejects(go(), /layout has changed/);
  assert.equal(loaded.length, 0);
  assert.equal(uploads.length, 0);
  assert.equal([...stored.keys()].filter(k => k.endsWith('.ppbk')).length, 1, 'no safety backup was needed');
  const record = await status();
  assert.equal(record.status, 'FAILED');
  assert.ok(!record.reason.includes('secretpw'));
  await rm(r2, { recursive: true, force: true });
});

test('odd ids are refused', async () => {
  const { go, r2 } = await rehearse();
  await assert.rejects(go('../../etc/passwd'), /backup id is not valid/);
  await assert.rejects(go(undefined, 'x'), /restore id is not valid/);
  await rm(r2, { recursive: true, force: true });
});
