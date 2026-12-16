import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile, copyFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { backupId, decryptFile, encryptFile, expired, safeReason } from './lib.mjs';
import { backup, readConfig, run } from './run.mjs';

const folder = () => mkdtemp(join(tmpdir(), 'ppbk-test-'));
const PASS = 'a made-up backup password';

test('an encrypted file opens with the password, and not with a wrong one or after a change', async () => {
  const dir = await folder();
  const [plain, sealed, out] = ['a', 'b', 'c'].map(n => join(dir, n));
  await writeFile(plain, 'salary figures '.repeat(10_000));
  await encryptFile(plain, sealed, PASS);
  assert.ok(!(await readFile(sealed)).includes('salary figures'));
  await decryptFile(sealed, out, PASS);
  assert.equal(await readFile(out, 'utf8'), await readFile(plain, 'utf8'));
  await assert.rejects(decryptFile(sealed, out, 'another password entirely'));
  const bytes = await readFile(sealed);
  bytes[100] ^= 1;
  await writeFile(sealed, bytes);
  await assert.rejects(decryptFile(sealed, out, PASS));
  await rm(dir, { recursive: true, force: true });
});

test('thirty days and twelve monthly copies are kept, and the newest good one always', () => {
  const m = (date, status = 'OK') => ({ id: date, createdAt: `${date}T19:30:00.000Z`, status });
  const now = new Date('2026-12-08T20:00:00Z');
  const list = [m('2025-10-01'), m('2026-01-05'), m('2026-01-06'), m('2026-09-01', 'FAILED'), m('2026-09-02'), m('2026-12-01'), m('2026-12-07', 'FAILED')];
  assert.deepEqual(expired(list, now), ['2025-10-01', '2026-01-06', '2026-09-01']);
  assert.deepEqual(expired([m('2020-01-01')], now), []);
});

test('error text never carries the connection string or keys', () => {
  const text = safeReason(new Error('could not connect postgresql://user:pw@host/db with key SECRETKEY'), ['SECRETKEY']);
  assert.ok(!/pw@host|SECRETKEY/.test(text));
});

test('settings are checked before anything runs', () => {
  assert.throws(() => readConfig({}), /Missing settings/);
  assert.equal(backupId(new Date('2026-12-08T19:30:00.123Z'), 'nightly'), '2026-12-08T19-30-00Z-nightly');
});

/** The database tools and R2 are stood in for; tar, packing and encryption are real. */
async function rehearse({ failDump = false } = {}) {
  const r2 = await folder();
  const stored = new Map();
  const written = [];
  const local = key => join(r2, key.replace(/\//g, '_'));
  const keyOf = url => url.replace('s3://bucket/', '');
  const exec = async (command, args, options) => {
    if (command === 'pg_dump') {
      if (failDump) throw new Error('connection refused for postgresql://u:secretpw@h/db');
      await writeFile(args[args.indexOf('--file') + 1], 'dump');
      return '';
    }
    if (command === 'pg_restore') return '';
    if (command === 'psql') return 'employees.id:int4\n';
    if (command === 'tar') return run(command, args, options);
    if (args[0] === 's3' && args[1] === 'cp') {
      if (args[2].startsWith('s3://')) await copyFile(stored.get(keyOf(args[2])), args[3]);
      else {
        const key = keyOf(args[3]); await copyFile(args[2], local(key)); stored.set(key, local(key));
        if (key.endsWith('.json')) written.push(JSON.parse(await readFile(args[2], 'utf8')));
      }
      return '';
    }
    if (args[0] === 's3api') return JSON.stringify({ Contents: [...stored.keys()].map(Key => ({ Key })) });
    throw new Error(`unexpected ${command}`);
  };
  const fetcher = async (url, init) => {
    if (url.endsWith('/bucket')) return Response.json([{ id: 'payslips' }, { id: 'attendance-selfies' }]);
    if (url.includes('/object/list/attendance-selfies')) throw new Error('selfie photos must not be read');
    if (url.includes('/object/list/')) {
      const { prefix } = JSON.parse(init.body);
      return Response.json(prefix === '' ? [{ name: '2026', id: null }] : [{ name: 'one.pdf', id: 'x' }]);
    }
    return new Response('pdf-bytes');
  };
  const config = readConfig({
    DATABASE_URL: 'postgresql://u:secretpw@h/db', SUPABASE_URL: 'https://example.test', SUPABASE_SERVICE_ROLE_KEY: 'service-key',
    BACKUP_PASSPHRASE: PASS, R2_ACCOUNT_ID: 'acc', R2_ACCESS_KEY_ID: 'id', R2_SECRET_ACCESS_KEY: 'r2-secret', R2_BUCKET: 'bucket', BACKUP_ENV: 'test',
  });
  const go = () => backup(config, { exec, fetcher, now: new Date('2026-12-08T19:30:00Z'), log: () => {} });
  return { go, stored, r2, written };
}

test('a whole backup holds the database and the uploaded files, encrypted, with a manifest', async () => {
  const { go, stored, r2 } = await rehearse();
  const done = await go();
  assert.equal(done.status, 'OK');
  assert.equal(done.files, 1);
  assert.deepEqual(done.skipped, ['attendance-selfies']);
  const base = `test/backups/${done.id}`;
  assert.deepEqual([...stored.keys()].sort(), [`${base}.json`, `${base}.ppbk`]);
  await decryptFile(stored.get(`${base}.ppbk`), join(r2, 'opened.tar.gz'), PASS);
  const names = await run('tar', ['-tzf', 'opened.tar.gz'], { cwd: r2 });
  assert.match(names, /database\.dump/);
  assert.match(names, /files\/payslips\/2026\/one\.pdf/);
  await rm(r2, { recursive: true, force: true });
});

test('a failed backup is recorded without secrets', async () => {
  const { go, stored, r2 } = await rehearse({ failDump: true });
  await assert.rejects(go(), /Backup failed/);
  const [[key, file]] = [...stored];
  assert.ok(key.endsWith('.json'));
  const manifest = JSON.parse(await readFile(file, 'utf8'));
  assert.equal(manifest.status, 'FAILED');
  assert.ok(!manifest.reason.includes('secretpw'));
  await rm(r2, { recursive: true, force: true });
});

test('a backup announces itself as running, with its step, before it finishes', async () => {
  const { go, written, r2 } = await rehearse();
  await go();
  assert.deepEqual(written.map(m => m.status), ['RUNNING', 'RUNNING', 'RUNNING', 'RUNNING', 'OK']);
  assert.deepEqual(written.slice(0, 4).map(m => m.step), ['Starting', 'Copying the database', 'Copying uploaded files', 'Encrypting and saving']);
  assert.equal(new Set(written.map(m => m.createdAt)).size, 1, 'the start time never changes');
  await rm(r2, { recursive: true, force: true });
});
