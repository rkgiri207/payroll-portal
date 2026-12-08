import { Link } from 'wouter';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { useAccess } from '@/lib/access';
import { useBackups } from './backup-data';

/** On the home page, for the Director, only when something is wrong. Silent where backups are not set up. */
export function BackupWarning() {
  const access = useAccess();
  const list = useBackups(Boolean(access.data?.canManageUsers));
  if (!list.data?.warning) return null;
  return (
    <Alert variant="destructive" data-testid="backup-warning">
      <AlertDescription>{list.data.warning} <Link href="/backups" className="font-medium underline">Open Backups</Link></AlertDescription>
    </Alert>
  );
}
