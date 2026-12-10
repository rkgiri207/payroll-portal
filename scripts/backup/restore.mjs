/**
 * One restore: puts the database data and the uploaded files from a chosen backup back, after making a fresh
 * safety backup of what is there now. Run by .github/workflows/restore.yml. Progress is written to
 * `<env>/restores/<id>.json` in storage (not in the database, which this job replaces) so the Backups page can show it.
 *
 * The data is loaded in ONE database transaction: if anything goes wrong nothing is changed.
 */
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import { decryptFile, safeReason } from './lib.mjs';
import { backup, r2Client, readConfig, run, schemaHash, storageClient } from './run.mjs';

const BACKUP_ID = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z-(nightly|manual)$/;
const RESTORE_ID = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z-restore$/;

async function walk(folder) {
  const found = [];
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) found.push(...await walk(path));
    else found.push(path);
  }
  return found;
}

/** The SQL that empties every table and loads the saved rows, all inside one transaction. */
export const loadScript = (tables, dataFile) => [
  'begin;',
  // Rows are loaded table by table, so the "must match another table" checks wait until the end.
  'set local session_replication_role = replica;',
  `truncate table ${tables} restart identity cascade;`,
  `\\i '${dataFile}'`,
  // Messages queued before the restore must not be sent now: they describe things that may not have happened.
  "update notification_outbox set status = 'CANCELLED', updated_at = now() where status in ('QUEUED', 'SENDING');",
  'commit;',
].join('\n');

export async function restore(config, { backupId, restoreId, exec = run, fetcher = fetch, now = new Date(), log = console.log } = {}) {
  if (!BACKUP_ID.test(backupId ?? '')) throw new Error('Restore failed: the backup id is not valid');
  if (!RESTORE_ID.test(restoreId ?? '')) throw new Error('Restore failed: the restore id is not valid');
  const work = await mkdtemp(join(tmpdir(), 'ppbk-restore-'));
  const r2 = r2Client(config, exec);
  const storage = storageClient(config, fetcher);
  const record = { id: restoreId, backupId, environment: config.BACKUP_ENV, startedAt: now.toISOString(), status: 'RUNNING', step: 'Starting', safetyBackupId: null };
  const save = async (changes = {}) => {
    Object.assign(record, changes);
    const file = join(work, 'status.json');
    await writeFile(file, JSON.stringify(record));
    await r2.upload(file, `${config.BACKUP_ENV}/restores/${restoreId}.json`);
  };
  const step = async text => { log(text); await save({ step: text }); };
  try {
    await save();
    const prefix = `${config.BACKUP_ENV}/backups/`;
    // Look at the chosen backup first, so a bad choice costs nothing.
    await step('Checking the chosen backup');
    await r2.download(`${prefix}${backupId}.json`, join(work, 'chosen.json'));
    const chosen = JSON.parse(await readFile(join(work, 'chosen.json'), 'utf8'));
    if (chosen.status !== 'OK') throw new Error('That backup did not finish properly, so it cannot be restored');
    if (chosen.environment !== config.BACKUP_ENV) throw new Error('That backup belongs to a different site');
    if (!chosen.schema) throw new Error('That backup has no table layout recorded, so it cannot be checked');
    const current = await schemaHash(config, exec);
    if (chosen.schema !== current) {
      throw new Error('The database layout has changed since that backup (updates were run after it), so its data would not fit. Nothing was changed.');
    }

    await step('Saving a safety backup of the current data');
    const safety = await backup({ ...config, kind: 'manual' }, { exec, fetcher, log });
    await save({ safetyBackupId: safety.id });

    await step('Downloading and opening the chosen backup');
    await r2.download(`${prefix}${backupId}.ppbk`, join(work, 'chosen.ppbk'));
    await decryptFile(join(work, 'chosen.ppbk'), join(work, 'chosen.tar.gz'), config.BACKUP_PASSPHRASE);
    await mkdir(join(work, 'data'));
    await exec('tar', ['-xzf', 'chosen.tar.gz', '-C', 'data'], { cwd: work });
    const dump = join(work, 'data', 'database.dump');
    await stat(dump);

    await step('Putting the database data back');
    await exec('pg_restore', ['--list', dump]);
    const dataFile = join(work, 'data.sql');
    await exec('pg_restore', ['--data-only', '--no-owner', '--no-privileges', '--file', dataFile, dump]);
    const tables = (await exec('psql', [config.DATABASE_URL, '--no-psqlrc', '--tuples-only', '--no-align', '--command',
      "select string_agg(format('%I.%I', schemaname, tablename), ', ') from pg_tables where schemaname = 'public'"])).trim();
    if (!tables) throw new Error('The database has no tables');
    const script = join(work, 'load.sql');
    await writeFile(script, loadScript(tables, dataFile));
    await exec('psql', [config.DATABASE_URL, '--no-psqlrc', '--set', 'ON_ERROR_STOP=1', '--quiet', '--file', script]);

    await step('Putting the uploaded files back');
    const root = join(work, 'data', 'files');
    const files = await stat(root).then(() => walk(root), () => []);
    const known = new Set(await storage.buckets());
    let copied = 0;
    for (const file of files) {
      const [bucket, ...rest] = relative(root, file).split(/[\\/]/);
      if (rest.length === 0 || rest.includes('..')) throw new Error('A saved file has an unsafe name');
      if (!known.has(bucket)) { await storage.createBucket(bucket); known.add(bucket); }
      await storage.upload(bucket, rest.join('/'), await readFile(file));
      copied += 1;
    }

    await save({ status: 'OK', step: 'Finished', finishedAt: new Date().toISOString(), files: copied });
    log(`Restore ${restoreId} finished: data and ${copied} files put back from ${backupId}.`);
    return record;
  } catch (error) {
    const reason = safeReason(error, [config.DATABASE_URL, config.SUPABASE_SERVICE_ROLE_KEY, config.BACKUP_PASSPHRASE, config.R2_SECRET_ACCESS_KEY]);
    await save({ status: 'FAILED', reason, finishedAt: new Date().toISOString() }).catch(() => log('The failure could not be recorded in storage.'));
    throw new Error(`Restore failed: ${reason}`);
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await restore(readConfig(process.env), { backupId: process.env.RESTORE_BACKUP_ID, restoreId: process.env.RESTORE_ID });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
