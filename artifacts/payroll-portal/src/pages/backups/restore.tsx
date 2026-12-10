import { useState } from 'react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { clock } from './backup-timeline';
import { whenText, type Backup, type Restore } from './backup-data';

/** The word that must be typed, in capitals. */
export const CONFIRM_WORD = 'RESTORE';
export const canRestore = (word: string, password: string): boolean => word === CONFIRM_WORD && password.length > 0;

export function RestoreDialog({ backup, site, busy, error, onCancel, onConfirm }: {
  backup: Backup | null; site: 'test' | 'production'; busy: boolean; error: string | null;
  onCancel(): void; onConfirm(password: string): void;
}) {
  const [word, setWord] = useState('');
  const [password, setPassword] = useState('');
  return (
    <Dialog open={backup !== null} onOpenChange={open => { if (!open && !busy) onCancel(); }}>
      <DialogContent data-testid="restore-dialog">
        <DialogHeader>
          <DialogTitle>Restore this backup?</DialogTitle>
          <DialogDescription>
            {backup && <>Backup of {whenText(backup.createdAt)} on the {site === 'test' ? 'test' : 'live'} site.</>}
          </DialogDescription>
        </DialogHeader>
        <ul className="list-disc space-y-1 pl-5 text-sm">
          <li><strong>Everything entered since that backup is replaced</strong> by what the backup holds, including logins and passwords.</li>
          <li>A safety backup of the current data is made first, so you can go back. This cannot be skipped.</li>
          <li>Uploaded files are put back too. Messages still waiting to be sent are cancelled.</li>
          <li>It takes several minutes. You can close this page; the progress shows here when you return.</li>
        </ul>
        <div className="space-y-3">
          <div className="space-y-1">
            <Label htmlFor="restore-word">Type {CONFIRM_WORD} to confirm</Label>
            <Input id="restore-word" value={word} autoComplete="off" onChange={e => setWord(e.target.value)} />
          </div>
          <div className="space-y-1">
            <Label htmlFor="restore-password">Your password</Label>
            <Input id="restore-password" type="password" value={password} autoComplete="current-password" onChange={e => setPassword(e.target.value)} />
          </div>
        </div>
        {error && <Alert variant="destructive" role="alert"><AlertDescription>{error}</AlertDescription></Alert>}
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={onCancel}>Cancel</Button>
          <Button variant="destructive" disabled={busy || !canRestore(word, password)} onClick={() => onConfirm(password)}>{busy ? 'Starting…' : 'Restore now'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const STEPS = ['Checking the chosen backup', 'Saving a safety backup of the current data', 'Downloading and opening the chosen backup', 'Putting the database data back', 'Putting the uploaded files back'];

/** What a failed restore says, and what it means for the data, depending on how far it got. */
export function failureText(r: Pick<Restore, 'reason' | 'step'>): string {
  const reason = (r.reason ?? 'unknown reason').trim().replace(/\.+$/, '');
  const at = STEPS.indexOf(r.step);
  // The reason may already say nothing was changed; do not say it twice.
  if (/nothing was changed/i.test(reason)) return `${reason}.`;
  if (at >= 0 && at < 3) return `${reason}. Nothing was changed.`;
  if (at === 3) return `${reason}. The data is loaded all-or-nothing, so it was most likely not changed. Check the Actions page on GitHub.`;
  if (at === 4) return `${reason}. The database data was put back, but some uploaded files may not have been. Check the Actions page on GitHub.`;
  return `${reason}.`;
}

/** Shows the latest restore: a timer while it runs, then the result. `waiting` is a restore just requested that has not reported yet. */
export function RestoreStatus({ restore, waiting, now }: { restore: Restore | null; waiting: Date | null; now: Date }) {
  if (!restore && !waiting) return null;
  if (!restore) {
    return (
      <Card data-testid="restore-status"><CardContent className="space-y-1 pt-4">
        <p className="text-sm font-medium">Restore requested. Waiting for it to start.</p>
        <p className="font-mono text-xl tabular-nums">{clock(now.getTime() - waiting!.getTime())}</p>
      </CardContent></Card>
    );
  }
  const started = new Date(restore.startedAt);
  if (restore.status === 'RUNNING') {
    const at = STEPS.indexOf(restore.step);
    return (
      <Card data-testid="restore-status"><CardContent className="space-y-2 pt-4">
        <p className="text-sm font-medium">Restore running: {restore.step || 'Starting'}{at >= 0 ? ` (step ${at + 1} of ${STEPS.length})` : ''}</p>
        <p className="font-mono text-xl tabular-nums" data-testid="restore-elapsed">{clock(now.getTime() - started.getTime())}</p>
        <p className="text-xs text-muted-foreground">Do not enter new data until it finishes: it would be replaced. You can close this page.</p>
      </CardContent></Card>
    );
  }
  const safety = restore.safetyBackupId ? ` A safety backup of the data from just before it is in the list (${restore.safetyBackupId.slice(0, 10)}).` : '';
  return (
    <Alert variant={restore.status === 'OK' ? 'default' : 'destructive'} data-testid="restore-status">
      <AlertDescription>
        {restore.status === 'OK'
          ? `Restore finished. The data and files from the ${whenText(restore.backupId.slice(0, 10).concat('T', restore.backupId.slice(11, 19).replace(/-/g, ':'), 'Z'))} backup are back.${safety} You may need to log in again.`
          : `Restore failed: ${failureText(restore)}${safety}`}
      </AlertDescription>
    </Alert>
  );
}
