import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { PageHeader } from '@/components/page-header';
import { accessRequest } from '@/lib/access';
import { BackupTimelineCard, useNow } from './backup-timeline';
import { RestoreDialog, RestoreStatus } from './restore';
import { backupsKey, sizeText, typeText, useBackups, whenText, type Backup } from './backup-data';

export function BackupTable({ backups, onDownload, onRestore, busyId }: { backups: Backup[]; onDownload(b: Backup): void; onRestore?(b: Backup): void; busyId: string | null }) {
  if (backups.length === 0) return <p className="py-6 text-center text-sm text-muted-foreground" data-testid="backups-empty">No backups yet.</p>;
  return (
    <div className="overflow-x-auto">
      <Table data-testid="backups-table">
        <TableHeader><TableRow><TableHead>Date and time</TableHead><TableHead>Type</TableHead><TableHead>Size</TableHead><TableHead>Status</TableHead><TableHead /></TableRow></TableHeader>
        <TableBody>
          {backups.map(b => (
            <TableRow key={b.id} data-testid="backup-row">
              <TableCell className="font-medium">{whenText(b.createdAt)}</TableCell>
              <TableCell>{typeText(b)}</TableCell>
              <TableCell>{sizeText(b.size)}</TableCell>
              <TableCell>
                <Badge variant={b.status === 'FAILED' ? 'destructive' : 'secondary'}>{b.status === 'OK' ? 'Successful' : b.status === 'RUNNING' ? 'Running' : 'Failed'}</Badge>
                {b.status === 'FAILED' && b.reason && <div className="mt-1 max-w-md text-xs text-muted-foreground">{b.reason}</div>}
              </TableCell>
              <TableCell>
                {b.status === 'OK' && (
                  <div className="flex gap-2">
                    <Button size="sm" variant="outline" disabled={busyId === b.id} onClick={() => onDownload(b)}>Download</Button>
                    {onRestore && <Button size="sm" variant="outline" onClick={() => onRestore(b)}>Restore</Button>}
                  </div>
                )}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

export default function BackupsPage() {
  const client = useQueryClient();
  const [asked, setAsked] = useState<Date | null>(null);
  const [choice, setChoice] = useState<Backup | null>(null);
  const [restoreAsked, setRestoreAsked] = useState<Date | null>(null);
  const now = useNow();
  // After "Back up now" the list is checked every 30 seconds while this page is open.
  const list = useBackups(true, asked || restoreAsked ? 15_000 : false);
  const start = useMutation({
    mutationFn: () => accessRequest('/backups/run', 'POST', {}),
    onSuccess: () => { setAsked(new Date()); void client.invalidateQueries({ queryKey: backupsKey }); },
  });
  const restore = useMutation({
    mutationFn: ({ b, password }: { b: Backup; password: string }) => accessRequest(`/backups/${b.id}/restore`, 'POST', { confirm: 'RESTORE', password }),
    onSuccess: () => { setChoice(null); setRestoreAsked(new Date()); void client.invalidateQueries({ queryKey: backupsKey }); },
  });
  const download = useMutation({
    mutationFn: (b: Backup) => accessRequest<{ url: string }>(`/backups/${b.id}/download`),
    onSuccess: ({ url }) => { window.location.assign(url); },
  });
  const failed = start.error ?? download.error;
  // Running until a backup newer than the moment of the request appears in the list.
  const inList = list.data?.backups.find(b => b.status === 'RUNNING') ?? null;
  const finished = Boolean(asked && list.data?.backups.some(b => b.status !== 'RUNNING' && new Date(b.createdAt).getTime() >= asked.getTime() - 60_000));
  // The job's own start time and step when it has reported; until then the moment of the click.
  const running = inList ? { since: new Date(inList.createdAt), step: inList.step } : asked && !finished ? { since: asked, step: null } : null;
  const newest = list.data?.restores?.[0] ?? null;
  // A restore from this visit that has not shown up yet, or the newest one the job has reported.
  const waiting = restoreAsked && !(newest && new Date(newest.startedAt).getTime() >= restoreAsked.getTime() - 60_000) ? restoreAsked : null;
  const lastGood = list.data?.backups.find(b => b.status === 'OK');

  return (
    <div className="space-y-4">
      <PageHeader
        title="Backups"
        subtitle="The database and uploaded files, saved encrypted every night at about 1:00 AM."
        actions={<Button disabled={!list.data || start.isPending || Boolean(running)} onClick={() => start.mutate()}>{start.isPending ? 'Starting…' : running ? 'Backup running…' : 'Back up now'}</Button>}
      />
      {list.data?.environment === 'test' && <Alert><AlertDescription>This is the test site. The nightly run covers the live site only; use "Back up now" here.</AlertDescription></Alert>}
      <RestoreStatus restore={waiting ? null : newest} waiting={waiting} now={now} />
      {running && <Alert><AlertDescription data-testid="backup-started">Backup started. It usually appears in this list within a few minutes.</AlertDescription></Alert>}
      {list.data?.warning && !running && <Alert variant="destructive"><AlertDescription>{list.data.warning}</AlertDescription></Alert>}
      {failed && <Alert variant="destructive" role="alert"><AlertDescription>{failed.message}</AlertDescription></Alert>}
      {list.isLoading ? <Skeleton className="h-40 w-full" />
        : list.error ? <Alert variant="destructive" role="alert"><AlertDescription>{list.error.message}</AlertDescription></Alert>
        : list.data && (<>
          <BackupTimelineCard backups={list.data.backups} environment={list.data.environment} running={running} />
          <Card>
            <CardContent className="space-y-3 pt-4">
              <p className="text-sm text-muted-foreground">Last successful backup: <span className="font-medium text-foreground">{lastGood ? whenText(lastGood.createdAt) : 'none yet'}</span>. Copies are kept for 30 days, and one a month for 12 months.</p>
              <BackupTable backups={list.data.backups} busyId={download.isPending ? download.variables?.id ?? null : null} onDownload={b => download.mutate(b)} onRestore={newest?.status === 'RUNNING' || waiting ? undefined : b => { restore.reset(); setChoice(b); }} />
              <p className="text-xs text-muted-foreground">A downloaded file is encrypted and needs the backup password to open. Restoring replaces the current data with the chosen backup.</p>
            </CardContent>
          </Card>
        </>)}
      <RestoreDialog backup={choice} site={list.data?.environment ?? 'test'} busy={restore.isPending} error={restore.error?.message ?? null}
        onCancel={() => setChoice(null)} onConfirm={password => choice && restore.mutate({ b: choice, password })} />
    </div>
  );
}
