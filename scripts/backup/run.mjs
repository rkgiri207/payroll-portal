/**
 * One backup: the database (public schema) and every uploaded file, packed, encrypted and stored in
 * Cloudflare R2, with a small unencrypted "manifest" (date, size, result; no personal data) beside it.
 * Run by .github/workflows/backup.yml. It only reads from Supabase.
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { backupId, decryptFile, encryptFile, expired, safeReason, sha256File } from './lib.mjs';

const execFileAsync = promisify(execFile);

export function readConfig(env) {
  const need = ['DATABASE_URL', 'SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'BACKUP_PASSPHRASE',
    'R2_ACCOUNT_ID', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_BUCKET', 'BACKUP_ENV'];
  const missing = need.filter(n => !env[n]?.trim());
  if (missing.length) throw new Error(`Missing settings: ${missing.join(', ')}`);
  const value = Object.fromEntries(need.map(n => [n, env[n].trim()]));
  if (!['test', 'production'].includes(value.BACKUP_ENV)) throw new Error('BACKUP_ENV must be test or production');
  if (value.BACKUP_PASSPHRASE.length < 20) throw new Error('BACKUP_PASSPHRASE must be at least 20 characters');
  return { ...value, kind: env.BACKUP_KIND === 'manual' ? 'manual' : 'nightly' };
}

/** Runs a program. */
export const run = async (command, args, options = {}) =>
  (await execFileAsync(command, args, { maxBuffer: 64 * 1024 * 1024, ...options })).stdout;

export function storageClient(config, fetcher) {
  const base = `${config.SUPABASE_URL.replace(/\/$/, '')}/storage/v1`;
  const headers = { apikey: config.SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${config.SUPABASE_SERVICE_ROLE_KEY}` };
  const call = async (path, init = {}) => {
    const response = await fetcher(base + path, { ...init, headers: { ...headers, ...init.headers }, signal: AbortSignal.timeout(120_000) });
    if (!response.ok) throw new Error(`Uploaded-file storage answered ${response.status}`);
    return response;
  };
  async function listFiles(bucket, prefix = '') {
    const files = [];
    for (let offset = 0; ; offset += 1000) {
      const page = await (await call(`/object/list/${encodeURIComponent(bucket)}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prefix, limit: 1000, offset, sortBy: { column: 'name', order: 'asc' } }),
      })).json();
      for (const item of page) {
        const path = prefix ? `${prefix}/${item.name}` : item.name;
        // A folder comes back without an id.
        if (item.id === null) files.push(...await listFiles(bucket, path));
        else files.push(path);
      }
      if (page.length < 1000) return files;
    }
  }
  return {
    buckets: async () => (await (await call('/bucket')).json()).map(b => b.id),
    listFiles,
    createBucket: id => call('/bucket', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, name: id, public: false }) }),
    upload: (bucket, path, body) => call(`/object/${encodeURIComponent(bucket)}/${path.split('/').map(encodeURIComponent).join('/')}`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'x-upsert': 'true' }, body }),
    download: async (bucket, path) => Buffer.from(await (await call(`/object/${encodeURIComponent(bucket)}/${path.split('/').map(encodeURIComponent).join('/')}`)).arrayBuffer()),
  };
}

export function r2Client(config, exec) {
  const env = {
    ...process.env,
    AWS_ACCESS_KEY_ID: config.R2_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY: config.R2_SECRET_ACCESS_KEY, AWS_DEFAULT_REGION: 'auto',
    AWS_REQUEST_CHECKSUM_CALCULATION: 'when_required', AWS_RESPONSE_CHECKSUM_VALIDATION: 'when_required',
  };
  const aws = args => exec('aws', [...args, '--endpoint-url', `https://${config.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`], { env });
  const url = key => `s3://${config.R2_BUCKET}/${key}`;
  return {
    upload: (file, key) => aws(['s3', 'cp', file, url(key), '--only-show-errors']),
    download: (key, file) => aws(['s3', 'cp', url(key), file, '--only-show-errors']),
    remove: key => aws(['s3', 'rm', url(key), '--only-show-errors']),
    list: async prefix => {
      const out = await aws(['s3api', 'list-objects-v2', '--bucket', config.R2_BUCKET, '--prefix', prefix, '--output', 'json']);
      return out.trim() ? (JSON.parse(out).Contents ?? []).map(o => o.Key) : [];
    },
  };
}

/** A short fingerprint of every table and column, so a restore can refuse data from a different layout. */
export async function schemaHash(config, exec) {
  const columns = await exec('psql', [config.DATABASE_URL, '--no-psqlrc', '--tuples-only', '--no-align', '--command',
    "select table_name || '.' || column_name || ':' || udt_name from information_schema.columns where table_schema = 'public' order by 1"]);
  if (!columns.trim()) throw new Error('The database looks empty');
  return createHash('sha256').update(columns.replace(/\r/g, '').trim()).digest('hex').slice(0, 16);
}

/** Selfie photos are not backed up: they are large, kept only for the retention days, and the check-in records stay in the database. */
export const SKIPPED_BUCKETS = ['attendance-selfies'];

async function collect(config, work, storage, exec, step = async () => {}) {
  const data = join(work, 'data');
  await mkdir(data, { recursive: true });
  const dump = join(data, 'database.dump');
  await step('Copying the database');
  await exec('pg_dump', ['--dbname', config.DATABASE_URL, '--format=custom', '--schema=public', '--no-owner', '--no-privileges', '--file', dump]);
  // Proves the dump can be read back.
  await exec('pg_restore', ['--list', dump]);
  const schema = await schemaHash(config, exec);

  await step('Copying uploaded files');
  let files = 0;
  for (const bucket of await storage.buckets()) {
    if (SKIPPED_BUCKETS.includes(bucket)) continue;
    for (const path of await storage.listFiles(bucket)) {
      if (path.split('/').includes('..')) throw new Error('A stored file has an unsafe name');
      const target = join(data, 'files', bucket, path);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, await storage.download(bucket, path));
      files += 1;
    }
  }
  return { files, schema, skipped: SKIPPED_BUCKETS };
}

async function prune(r2, prefix, work, now) {
  const keys = await r2.list(prefix);
  const manifests = [];
  for (const key of keys.filter(k => k.endsWith('.json'))) {
    const file = join(work, 'manifest-read.json');
    await r2.download(key, file);
    manifests.push(JSON.parse(await readFile(file, 'utf8')));
  }
  for (const id of expired(manifests, now)) {
    for (const key of [`${prefix}${id}.ppbk`, `${prefix}${id}.json`]) if (keys.includes(key)) await r2.remove(key);
  }
}

export async function backup(config, { exec = run, fetcher = fetch, now = new Date(), log = console.log } = {}) {
  const work = await mkdtemp(join(tmpdir(), 'ppbk-'));
  const r2 = r2Client(config, exec);
  const id = backupId(now, config.kind);
  const prefix = `${config.BACKUP_ENV}/backups/`;
  const manifest = { id, kind: config.kind, createdAt: now.toISOString(), environment: config.BACKUP_ENV };
  const saveManifest = async value => {
    const file = join(work, 'manifest.json');
    await writeFile(file, JSON.stringify(value));
    await r2.upload(file, `${prefix}${id}.json`);
  };
  // Written first, so the Backups page can show a running timer from the real start time, on any device.
  const step = text => saveManifest({ ...manifest, status: 'RUNNING', step: text }).catch(() => {});
  try {
    await step('Starting');
    const found = await collect(config, work, storageClient(config, fetcher), exec, step);
    const packed = join(work, 'backup.tar.gz');
    // Relative names, so the same command works with any tar.
    await exec('tar', ['-czf', 'backup.tar.gz', '-C', 'data', '.'], { cwd: work });
    await step('Encrypting and saving');
    const sealed = join(work, 'backup.ppbk');
    await encryptFile(packed, sealed, config.BACKUP_PASSPHRASE);
    // Open it again before trusting it.
    const check = join(work, 'check.tar.gz');
    await decryptFile(sealed, check, config.BACKUP_PASSPHRASE);
    if (await sha256File(check) !== await sha256File(packed)) throw new Error('The encrypted copy did not open correctly');
    await r2.upload(sealed, `${prefix}${id}.ppbk`);
    const done = { ...manifest, status: 'OK', size: (await stat(sealed)).size, files: found.files, skipped: found.skipped, schema: found.schema, commit: process.env.GITHUB_SHA ?? null };
    await saveManifest(done);
    log(`Backup ${id} saved: ${done.size} bytes, ${done.files} uploaded files.`);
    // Tidying old copies must not turn a good backup into a failed one.
    await prune(r2, prefix, work, now).catch(error => log(`Old backups were not tidied: ${safeReason(error)}`));
    return done;
  } catch (error) {
    const reason = safeReason(error, [config.DATABASE_URL, config.SUPABASE_SERVICE_ROLE_KEY, config.BACKUP_PASSPHRASE, config.R2_SECRET_ACCESS_KEY]);
    await saveManifest({ ...manifest, status: 'FAILED', reason }).catch(() => log('The failure could not be recorded in storage.'));
    throw new Error(`Backup failed: ${reason}`);
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await backup(readConfig(process.env));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
