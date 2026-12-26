import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useToast } from '@/hooks/use-toast';
import { adminPost, describeWeekdays, todayIst, type Campus, type Shift } from './api';
import { halfDayBody, halfDayDefaults, nextDay, type HalfDayPreview } from './half-day-helpers';
import { errorText, keys, useRefresh } from './use-attendance';

/** Shorter hours for one date or a few, at one or more campuses. The normal timings come back by themselves afterwards. */
export function HalfDayDialog({ campuses, campusId, current, onClose }: { campuses: Campus[]; campusId: number; current: Shift | null; onClose(): void }) {
  const { toast } = useToast();
  const refresh = useRefresh();
  const start = nextDay(todayIst());
  const defaults = halfDayDefaults(current);
  const [form, setForm] = useState({ campusIds: [campusId], startDate: start, endDate: start, ...defaults });
  const [preview, setPreview] = useState<HalfDayPreview | null>(null);
  const [error, setError] = useState<string | null>(null);

  const set = <K extends keyof typeof form>(key: K, value: (typeof form)[K]) => { setForm(f => ({ ...f, [key]: value })); setPreview(null); setError(null); };
  const toggle = (id: number) => set('campusIds', form.campusIds.includes(id) ? form.campusIds.filter(x => x !== id) : [...form.campusIds, id]);
  const allChosen = form.campusIds.length === campuses.length;

  const check = useMutation({
    mutationFn: () => adminPost<HalfDayPreview>('/shifts/half-day/preview', halfDayBody(form)),
    onSuccess: r => { setPreview(r); setError(null); }, onError: e => { setPreview(null); setError(errorText(e)); },
  });
  const save = useMutation({
    mutationFn: () => adminPost<{ created: number; people: number }>('/shifts/half-day', halfDayBody(form)),
    onSuccess: r => {
      refresh(...form.campusIds.map(id => keys.shifts(id)), keys.campuses);
      toast({ title: 'Half-day timings added', description: `${r.people} ${r.people === 1 ? 'person' : 'people'} on ${form.startDate}${form.endDate !== form.startDate ? ` to ${form.endDate}` : ''}. The normal timings return afterwards.` });
      onClose();
    },
    onError: e => setError(errorText(e)),
  });

  return (
    <Dialog open onOpenChange={o => { if (!o && !save.isPending) onClose(); }}>
      <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-lg" data-testid="half-day-dialog">
        <DialogHeader>
          <DialogTitle>Half-day timings</DialogTitle>
          <DialogDescription>
            Shorter hours for the dates you choose. The normal timings come back by themselves after the last date. On these dates people can still apply for a permission or a full day of leave, but not for a morning or afternoon half-day leave.
          </DialogDescription>
        </DialogHeader>
        <form className="space-y-4" onSubmit={e => { e.preventDefault(); setError(null); check.mutate(); }}>
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <Label>Campuses</Label>
              <Button type="button" variant="ghost" size="sm" onClick={() => set('campusIds', allChosen ? [campusId] : campuses.map(c => c.id))}>{allChosen ? 'Only this campus' : 'All campuses'}</Button>
            </div>
            <div className="grid gap-2 sm:grid-cols-2" role="group" aria-label="Campuses">
              {campuses.map(c => (
                <label key={c.id} className="flex cursor-pointer items-center gap-2 rounded-md border px-3 py-2 text-sm">
                  <Checkbox checked={form.campusIds.includes(c.id)} onCheckedChange={() => toggle(c.id)} aria-label={c.name} />
                  {c.name}
                </label>
              ))}
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="hd-from">First date</Label>
              <Input id="hd-from" type="date" min={todayIst()} value={form.startDate} onChange={e => { const v = e.target.value; setForm(f => ({ ...f, startDate: v, endDate: f.endDate < v ? v : f.endDate })); setPreview(null); }} required />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="hd-to">Last date</Label>
              <Input id="hd-to" type="date" min={form.startDate} value={form.endDate} onChange={e => set('endDate', e.target.value)} required />
            </div>
          </div>
          <div className="grid gap-4 sm:grid-cols-3">
            <div className="space-y-1.5"><Label htmlFor="hd-in">Login time</Label><Input id="hd-in" type="time" value={form.loginTime} onChange={e => set('loginTime', e.target.value)} required /></div>
            <div className="space-y-1.5"><Label htmlFor="hd-out">Logout time</Label><Input id="hd-out" type="time" value={form.logoutTime} onChange={e => set('logoutTime', e.target.value)} required /></div>
            <div className="space-y-1.5"><Label htmlFor="hd-grace">Grace (minutes)</Label><Input id="hd-grace" inputMode="numeric" value={form.graceMinutes} onChange={e => set('graceMinutes', e.target.value)} /></div>
          </div>
          <p className="-mt-2 text-xs text-muted-foreground">Filled in from the shift now in use. Change only what is different, usually the logout time.</p>

          {error && <Alert variant="destructive" role="alert"><AlertDescription>{error}</AlertDescription></Alert>}
          {preview && (
            <div className="space-y-2" data-testid="half-day-preview">
              {preview.blockers.length > 0 && (
                <Alert variant="destructive" role="alert"><AlertTitle>This cannot be saved yet</AlertTitle>
                  <AlertDescription><ul className="list-disc pl-5">{preview.blockers.map(b => <li key={b}>{b}</li>)}</ul></AlertDescription></Alert>
              )}
              {preview.plans.length > 0 && (
                <div className="rounded-md border p-3 text-sm">
                  <p className="font-medium">{preview.people} {preview.people === 1 ? 'person' : 'people'} will work {form.loginTime} to {form.logoutTime}:</p>
                  <ul className="mt-1 list-disc space-y-0.5 pl-5">
                    {preview.plans.map(p => (
                      <li key={`${p.campusId}-${p.groupId}`}>{p.campusName}{p.groupName ? `, ${p.groupName}` : ''}: {p.dates.length === 1 ? p.dates[0] : `${p.dates[0]} to ${p.dates[p.dates.length - 1]}`} ({describeWeekdays(p.weekdays)}){p.normal ? `, normally ${p.normal}` : ''}</li>
                    ))}
                  </ul>
                </div>
              )}
              {preview.warnings.length > 0 && (
                <div className="rounded-md border border-amber-500/60 bg-amber-500/10 p-3 text-sm" data-testid="half-day-warnings">
                  <p className="font-semibold">Please note</p>
                  <ul className="mt-1 list-disc space-y-0.5 pl-5">{preview.warnings.map(w => <li key={w}>{w}</li>)}</ul>
                </div>
              )}
            </div>
          )}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="submit" variant="secondary" disabled={check.isPending || form.campusIds.length === 0}>{check.isPending ? 'Checking…' : 'Check'}</Button>
            <Button type="button" disabled={!preview || preview.blockers.length > 0 || preview.plans.length === 0 || save.isPending} onClick={() => { setError(null); save.mutate(); }} data-testid="apply-half-day">
              {save.isPending ? 'Saving…' : 'Apply half day'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
