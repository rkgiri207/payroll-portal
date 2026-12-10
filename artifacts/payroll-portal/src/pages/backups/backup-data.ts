import { useQuery } from '@tanstack/react-query';
import { accessRequest } from '@/lib/access';

export interface Backup {
  id: string; createdAt: string; kind: 'nightly' | 'manual'; status: 'OK' | 'FAILED' | 'RUNNING'; size: number | null; reason: string | null; monthly: boolean;
  step: string | null;
}
export interface Restore {
  id: string; backupId: string; startedAt: string; status: 'RUNNING' | 'OK' | 'FAILED'; step: string;
  safetyBackupId: string | null; finishedAt: string | null; reason: string | null;
}
export interface BackupList { environment: 'test' | 'production'; backups: Backup[]; warning: string | null; restores: Restore[] }

export const backupsKey = ['backups'] as const;
/** Checked every few seconds while a backup is running (or the caller asks for it), so the timer and steps stay true. */
export const useBackups = (enabled = true, refetchInterval: number | false = false) =>
  useQuery({
    queryKey: backupsKey, enabled, retry: false, staleTime: 60_000, queryFn: () => accessRequest<BackupList>('/backups'),
    refetchInterval: query => (refetchInterval || query.state.data?.backups.some(b => b.status === 'RUNNING') ? refetchInterval || 10_000 : false),
  });

export const sizeText = (bytes: number | null): string => {
  if (bytes === null) return '-';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
};

export const whenText = (iso: string): string =>
  new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true }).format(new Date(iso));

export const typeText = (b: Pick<Backup, 'kind' | 'monthly'>): string =>
  `${b.kind === 'manual' ? 'Manual' : 'Nightly'}${b.monthly ? ' · monthly copy' : ''}`;
