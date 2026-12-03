import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { TriangleAlert } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useToast } from '@/hooks/use-toast';
import { cn } from '@/lib/utils';
import { adminPost, WEEKDAYS, type Campus, type Shift, type ShiftChangePreview, type ShiftLock } from './api';
import { bodyOf, formOf, modeTitle, saveState, sameForm, type ShiftForm } from './shift-edit-helpers';
import { errorText } from './use-attendance';

/** What the review found: problems that stop the change, and warnings to read first. */
export function ChangeReview({ preview, acknowledged, onAcknowledge }: { preview: Pick<ShiftChangePreview, 'blockers' | 'warnings'>; acknowledged: boolean; onAcknowledge(v: boolean): void }) {
  return (
    <div className="space-y-3" data-testid="shift-review">
      {preview.blockers.length > 0 && (
        <Alert variant="destructive" role="alert">
          <TriangleAlert className="h-4 w-4" />
          <AlertDescription>
            <p className="font-medium">This change cannot be saved yet:</p>
            <ul className="mt-1 list-disc space-y-1 pl-5">{preview.blockers.map(b => <li key={b}>{b}</li>)}</ul>
          </AlertDescription>
        </Alert>
      )}
      {preview.warnings.length > 0 && (
        <Alert>
          <TriangleAlert className="h-4 w-4" />
          <AlertDescription>
            <p className="font-medium">Please read:</p>
            <ul className="mt-1 list-disc space-y-1 pl-5">{preview.warnings.map(w => <li key={w}>{w}</li>)}</ul>
            {preview.blockers.length === 0 && (
              <div className="mt-3 flex items-center gap-2">
                <Checkbox id="shift-ack" checked={acknowledged} onCheckedChange={v => onAcknowledge(v === true)} />
                <Label htmlFor="shift-ack" className="font-normal">I have read these and want to go ahead</Label>
              </div>
            )}
          </AlertDescription>
        </Alert>
      )}
      {preview.blockers.length === 0 && preview.warnings.length === 0 && <Alert><AlertDescription>No problems found. It is safe to save.</AlertDescription></Alert>}
    </div>
  );
}

export function ShiftEditDialog(props: { campus: Campus; shift: Shift; lock: ShiftLock | undefined; today: string; onClose(): void; onSaved(): void }) {
  const { campus, shift, lock, today, onClose, onSaved } = props;
  const { toast } = useToast();
  const initial = formOf(shift, lock, today);
  const [form, setForm] = useState<ShiftForm>(initial);
  const [reviewed, setReviewed] = useState<{ form: ShiftForm; preview: ShiftChangePreview } | null>(null);
  const [acknowledged, setAcknowledged] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // A review belongs to the values it was made for; any edit afterwards makes it stale.
  const preview = reviewed && sameForm(reviewed.form, form) ? reviewed.preview : null;
  const state = saveState(preview, acknowledged);
  const set = <K extends keyof ShiftForm>(key: K, value: ShiftForm[K]) => { setForm(f => ({ ...f, [key]: value })); setAcknowledged(false); };
  const toggle = (day: number) => set('days', form.days.includes(day) ? form.days.filter(d => d !== day) : [...form.days, day]);

  const review = useMutation({
    mutationFn: () => adminPost<ShiftChangePreview>(`/shifts/${shift.id}/change/preview`, bodyOf(form)),
    onSuccess: p => { setReviewed({ form, preview: p }); setAcknowledged(false); setError(null); },
    onError: e => setError(errorText(e)),
  });
  const save = useMutation({
    mutationFn: () => adminPost<{ mode: 'EDIT' | 'NEW_VERSION' }>(`/shifts/${shift.id}/change`, { ...bodyOf(form), confirm: acknowledged }),
    onSuccess: r => {
      toast({ title: r.mode === 'EDIT' ? 'Shift updated' : 'New version saved', description: r.mode === 'EDIT' ? undefined : `It applies from ${form.from}. Earlier dates keep the old times.` });
      onSaved();
    },
    onError: e => { setError(errorText(e)); setReviewed(null); },
  });

  const mode = preview?.mode ?? (lock?.locked ? 'NEW_VERSION' : 'EDIT');

  return (
    <Dialog open onOpenChange={o => { if (!o && !save.isPending) onClose(); }}>
      <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{modeTitle(preview?.mode ?? null, lock)}: {campus.name}</DialogTitle>
          <DialogDescription>
            {mode === 'EDIT'
              ? 'This shift has not started, so it can be changed directly. Nothing has been judged against it yet.'
              : `${lock?.reason ?? 'This shift has started.'} Your change is saved as a new version from the date you choose. The current times stay for earlier dates, so recorded attendance never changes.`}
          </DialogDescription>
        </DialogHeader>
        <form className="space-y-4" onSubmit={e => { e.preventDefault(); setError(null); review.mutate(); }}>
          <div className="grid gap-4 sm:grid-cols-3">
            <div className="space-y-1.5"><Label htmlFor="se-in">Login time</Label><Input id="se-in" type="time" value={form.loginTime} onChange={e => set('loginTime', e.target.value)} required /></div>
            <div className="space-y-1.5"><Label htmlFor="se-out">Logout time</Label><Input id="se-out" type="time" value={form.logoutTime} onChange={e => set('logoutTime', e.target.value)} required /></div>
            <div className="space-y-1.5"><Label htmlFor="se-grace">Grace (minutes)</Label><Input id="se-grace" inputMode="numeric" value={form.grace} onChange={e => set('grace', e.target.value)} /></div>
          </div>
          <div className="space-y-2">
            <Label>Working days</Label>
            <div className="flex flex-wrap gap-2" role="group" aria-label="Working days">
              {WEEKDAYS.map(d => (
                <button key={d.value} type="button" onClick={() => toggle(d.value)} aria-pressed={form.days.includes(d.value)}
                  className={cn('h-10 min-w-12 rounded-md border px-3 text-sm font-medium transition-colors', form.days.includes(d.value) ? 'border-primary bg-primary text-primary-foreground' : 'hover:bg-accent')}>
                  {d.short}
                </button>
              ))}
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="se-from">{mode === 'EDIT' ? 'Starts on' : 'Applies from'}</Label>
            <Input id="se-from" type="date" min={today} value={form.from} onChange={e => set('from', e.target.value)} required />
          </div>

          {error && <Alert variant="destructive" role="alert"><AlertDescription>{error}</AlertDescription></Alert>}
          {preview && <ChangeReview preview={preview} acknowledged={acknowledged} onAcknowledge={setAcknowledged} />}

          <DialogFooter className="gap-2 sm:gap-0">
            <Button type="button" variant="outline" onClick={onClose} disabled={save.isPending}>Cancel</Button>
            {!preview && <Button type="submit" disabled={review.isPending}>{review.isPending ? 'Checking…' : 'Review the change'}</Button>}
            {preview && (
              <>
                <Button type="submit" variant="outline" disabled={review.isPending}>{review.isPending ? 'Checking…' : 'Review again'}</Button>
                <Button type="button" disabled={!state.canSave || save.isPending} title={state.reason ?? undefined} onClick={() => { setError(null); save.mutate(); }} data-testid="save-shift-change">
                  {save.isPending ? 'Saving…' : mode === 'EDIT' ? 'Save changes' : 'Save new version'}
                </Button>
              </>
            )}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
