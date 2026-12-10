/**
 * What the Backups page needs. The list comes from storage, not from the database, so it still shows every
 * backup after a restore. The backups themselves are made by the GitHub job (.github/workflows/backup.yml).
 */
import { signedUrl, type R2Settings } from './r2';

export interface BackupSettings {
  environment: 'test' | 'production';
  r2: R2Settings;
  github: { token: string; repo: string; ref: string };
}

export interface Backup {
  id: string; createdAt: string; kind: 'nightly' | 'manual'; status: 'OK' | 'FAILED' | 'RUNNING'; size: number | null; reason: string | null; monthly: boolean;
  /** What a running backup is doing now; null otherwise. */
  step: string | null;
}

export const BACKUP_ID = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z-(nightly|manual)$/;

const NEEDED = ['BACKUP_ENV', 'BACKUP_R2_ACCOUNT_ID', 'BACKUP_R2_ACCESS_KEY_ID', 'BACKUP_R2_SECRET_ACCESS_KEY', 'BACKUP_R2_BUCKET',
  'BACKUP_GITHUB_TOKEN', 'BACKUP_GITHUB_REPO', 'BACKUP_GITHUB_REF'] as const;

export function readBackupSettings(env: Record<string, string | undefined>): { settings: BackupSettings } | { missing: string[] } {
  const v = (name: string) => env[name]?.trim() ?? '';
  const missing = NEEDED.filter(name => !v(name));
  const environment = v('BACKUP_ENV');
  if (!missing.includes('BACKUP_ENV') && environment !== 'test' && environment !== 'production') missing.push('BACKUP_ENV');
  if (missing.length) return { missing };
  return {
    settings: {
      environment: environment as BackupSettings['environment'],
      r2: {
        host: `${v('BACKUP_R2_ACCOUNT_ID')}.r2.cloudflarestorage.com`, region: 'auto', pathPrefix: `/${v('BACKUP_R2_BUCKET')}`,
        accessKeyId: v('BACKUP_R2_ACCESS_KEY_ID'), secretAccessKey: v('BACKUP_R2_SECRET_ACCESS_KEY'),
      },
      github: { token: v('BACKUP_GITHUB_TOKEN'), repo: v('BACKUP_GITHUB_REPO'), ref: v('BACKUP_GITHUB_REF') },
    },
  };
}

type Fetch = typeof fetch;
const prefixOf = (s: BackupSettings) => `${s.environment}/backups/`;

async function read(s: BackupSettings, key: string, query: Record<string, string>, fetcher: Fetch): Promise<string> {
  const response = await fetcher(signedUrl(s.r2, key, query, 60), { signal: AbortSignal.timeout(15_000) });
  if (!response.ok) throw new Error(`Backup storage answered ${response.status}`);
  return response.text();
}

/** A backup that reports nothing for this long is treated as dead (the job's own limit is 60 minutes). */
const BACKUP_STALE_MS = 2 * 3_600_000;
const istMonth = (iso: string) => new Date(Date.parse(iso) + 5.5 * 3_600_000).toISOString().slice(0, 7);

/** Newest first. The first good nightly copy of a month is the one kept for a year. */
export async function listBackups(s: BackupSettings, fetcher: Fetch = fetch, now = new Date()): Promise<Backup[]> {
  const xml = await read(s, '', { 'list-type': '2', prefix: prefixOf(s) }, fetcher);
  const keys = [...xml.matchAll(/<Key>([^<]+)<\/Key>/g)].map(m => m[1]!);
  const ids = keys.filter(k => k.endsWith('.json')).map(k => k.slice(prefixOf(s).length, -5)).filter(id => BACKUP_ID.test(id)).sort().reverse().slice(0, 60);
  const found = await Promise.all(ids.map(async (id): Promise<Backup | null> => {
    try {
      const m = JSON.parse(await read(s, `${prefixOf(s)}${id}.json`, {}, fetcher)) as Record<string, unknown>;
      if (typeof m.createdAt !== 'string' || Number.isNaN(Date.parse(m.createdAt))) return null;
      let status: Backup['status'] = m.status === 'OK' ? 'OK' : m.status === 'RUNNING' ? 'RUNNING' : 'FAILED';
      let reason = typeof m.reason === 'string' ? m.reason : null;
      if (status === 'RUNNING' && now.getTime() - Date.parse(m.createdAt) > BACKUP_STALE_MS) {
        status = 'FAILED';
        reason = 'The backup stopped reporting. Check the Actions page on GitHub.';
      }
      return {
        id, createdAt: m.createdAt, kind: m.kind === 'manual' ? 'manual' : 'nightly', status,
        size: typeof m.size === 'number' ? m.size : null, reason, monthly: false,
        step: status === 'RUNNING' && typeof m.step === 'string' ? m.step : null,
      };
    } catch {
      return null;
    }
  }));
  const list = found.filter((b): b is Backup => b !== null);
  const firsts = new Map<string, Backup>();
  for (const b of [...list].reverse()) if (b.status === 'OK' && !firsts.has(istMonth(b.createdAt))) firsts.set(istMonth(b.createdAt), b);
  for (const b of firsts.values()) b.monthly = true;
  return list;
}

/** The warning shown on the page and the home screen, or null when all is well. */
export function backupWarning(list: Backup[], now = new Date()): string | null {
  const finished = list.filter(b => b.status !== 'RUNNING');
  const good = finished.find(b => b.status === 'OK');
  if (!good) return 'There is no successful backup yet.';
  if (finished[0]!.status === 'FAILED') return 'The last backup failed.';
  if (now.getTime() - Date.parse(good.createdAt) > 26 * 3_600_000) return 'There has been no successful backup for more than a day.';
  return null;
}

/** A link to the encrypted file that works for five minutes. */
export const downloadLink = (s: BackupSettings, id: string): string =>
  signedUrl(s.r2, `${prefixOf(s)}${id}.ppbk`, { 'response-content-disposition': `attachment; filename="${s.environment}-${id}.ppbk"` }, 300);

export async function startBackup(s: BackupSettings, fetcher: Fetch = fetch): Promise<void> {
  const response = await fetcher(`https://api.github.com/repos/${s.github.repo}/actions/workflows/backup.yml/dispatches`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${s.github.token}`, Accept: 'application/vnd.github+json', 'User-Agent': 'backup-button', 'Content-Type': 'application/json' },
    body: JSON.stringify({ ref: s.github.ref, inputs: { environment: s.environment, kind: 'manual' } }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error(`GitHub answered ${response.status}`);
}

export interface Restore {
  id: string; backupId: string; startedAt: string; status: 'RUNNING' | 'OK' | 'FAILED'; step: string;
  safetyBackupId: string | null; finishedAt: string | null; reason: string | null;
}

export const RESTORE_ID = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z-restore$/;
export const newRestoreId = (now = new Date()): string => `${now.toISOString().slice(0, 19).replace(/:/g, '-')}Z-restore`;

/** A restore that reports nothing for this long is treated as dead (the job's own limit is 90 minutes). */
const STALE_MS = 2 * 3_600_000;

/** Newest first, at most the latest five. Records live in storage because a restore replaces the database. */
export async function listRestores(s: BackupSettings, fetcher: Fetch = fetch, now = new Date()): Promise<Restore[]> {
  const prefix = `${s.environment}/restores/`;
  const xml = await read(s, '', { 'list-type': '2', prefix }, fetcher);
  const ids = [...xml.matchAll(/<Key>([^<]+)<\/Key>/g)].map(m => m[1]!).filter(k => k.endsWith('.json'))
    .map(k => k.slice(prefix.length, -5)).filter(id => RESTORE_ID.test(id)).sort().reverse().slice(0, 5);
  const found = await Promise.all(ids.map(async (id): Promise<Restore | null> => {
    try {
      const m = JSON.parse(await read(s, `${prefix}${id}.json`, {}, fetcher)) as Record<string, unknown>;
      if (typeof m.startedAt !== 'string' || typeof m.backupId !== 'string') return null;
      const text = (v: unknown) => (typeof v === 'string' ? v : null);
      let status: Restore['status'] = m.status === 'OK' ? 'OK' : m.status === 'FAILED' ? 'FAILED' : 'RUNNING';
      let reason = text(m.reason);
      if (status === 'RUNNING' && now.getTime() - Date.parse(m.startedAt) > STALE_MS) {
        status = 'FAILED';
        reason = 'The restore stopped reporting. Check the Actions page on GitHub.';
      }
      return { id, backupId: m.backupId, startedAt: m.startedAt, status, step: text(m.step) ?? '', safetyBackupId: text(m.safetyBackupId), finishedAt: text(m.finishedAt), reason };
    } catch {
      return null;
    }
  }));
  return found.filter((r): r is Restore => r !== null);
}

export async function startRestore(s: BackupSettings, backupId: string, restoreId: string, fetcher: Fetch = fetch): Promise<void> {
  const response = await fetcher(`https://api.github.com/repos/${s.github.repo}/actions/workflows/restore.yml/dispatches`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${s.github.token}`, Accept: 'application/vnd.github+json', 'User-Agent': 'backup-button', 'Content-Type': 'application/json' },
    body: JSON.stringify({ ref: s.github.ref, inputs: { environment: s.environment, backup_id: backupId, restore_id: restoreId } }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error(`GitHub answered ${response.status}`);
}
