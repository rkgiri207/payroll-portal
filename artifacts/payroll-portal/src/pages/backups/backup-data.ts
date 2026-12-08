import { useQuery } from '@tanstack/react-query';
import { accessRequest } from '@/lib/access';

export interface Backup {
  id: string; createdAt: string; kind: 'nightly' | 'manual'; status: 'OK' | 'FAILED'; size: number | null; reason: string | null; monthly: boolean;
}
export interface BackupList { environment: 'test' | 'production'; backups: Backup[]; warning: string | null }

export const backupsKey = ['backups'] as const;
export const useBackups = (enabled = true, refetchInterval: number | false = false) =>
  useQuery({ queryKey: backupsKey, enabled, retry: false, staleTime: 60_000, refetchInterval, queryFn: () => accessRequest<BackupList>('/backups') });

export const sizeText = (bytes: number | null): string => {
  if (bytes === null) return '-';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
};

export const whenText = (iso: string): string =>
  new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true }).format(new Date(iso));

export const typeText = (b: Pick<Backup, 'kind' | 'monthly'>): string =>
  `${b.kind === 'manual' ? 'Manual' : 'Nightly'}${b.monthly ? ' · monthly copy' : ''}`;
