import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useToast } from '@/hooks/use-toast';
import { adminGet, adminPost } from '@/pages/attendance/api';
import { errorText } from '@/pages/attendance/use-attendance';

export interface DeclareForm {
  kind: 'HOLIDAY' | 'SPECIAL_WORKING_DAY';
  date: string;
  /** '' = all campuses. */
  campusId: string;
  reason: string;
  compensationDate: string;
  notify: boolean;
}
interface Options { today: string; campuses: { id: number; name: string }[]; recipients: number }

export const emptyDeclareForm = (): DeclareForm => ({ kind: 'HOLIDAY', date: '', campusId: '', reason: '', compensationDate: '', notify: false });

/** What is sent to the server. A compensating date only goes with a holiday. */
export const declareBody = (f: DeclareForm) => ({
  kind: f.kind,
  date: f.date,
  campusId: f.campusId ? Number(f.campusId) : null,
  reason: f.reason.trim(),
  compensationDate: f.kind === 'HOLIDAY' && f.compensationDate ? f.compensationDate : null,
  notify: f.notify,
});

export function DeclareDayFields({ form, campuses, recipients, onChange }: {
  form: DeclareForm; campuses: Options['campuses']; recipients: number | null; onChange(patch: Partial<DeclareForm>): void;
}) {
  return (
    <div className="space-y-4 text-sm" data-testid="declare-day-fields">
      <fieldset className="flex flex-wrap gap-4">
        <legend className="mb-1 font-medium">What are you declaring?</legend>
        {([['HOLIDAY', 'Holiday'], ['SPECIAL_WORKING_DAY', 'Compensatory working day']] as const).map(([value, label]) => (
          <label key={value} className="flex items-center gap-2">
            <input type="radio" name="declare-kind" checked={form.kind === value} onChange={() => onChange({ kind: value })} />{label}
          </label>
        ))}
      </fieldset>
      <div className="space-y-1">
        <Label htmlFor="declare-date">Date</Label>
        <Input id="declare-date" type="date" required value={form.date} onChange={e => onChange({ date: e.target.value })} />
      </div>
      <div className="space-y-1">
        <Label htmlFor="declare-campus">Campus</Label>
        <select id="declare-campus" className="flex h-9 w-full rounded-md border border-input bg-background px-3 text-sm" value={form.campusId} onChange={e => onChange({ campusId: e.target.value })}>
          <option value="">All campuses</option>
          {campuses.map(c => <option key={c.id} value={c.id}>{c.name} only</option>)}
        </select>
      </div>
      <div className="space-y-1">
        <Label htmlFor="declare-reason">Reason</Label>
        <Input id="declare-reason" required maxLength={100} placeholder="Cyclone" value={form.reason} onChange={e => onChange({ reason: e.target.value })} />
      </div>
      {form.kind === 'HOLIDAY' && (
        <div className="space-y-1">
          <Label htmlFor="declare-comp">Compensating working day (optional, can be added later)</Label>
          <Input id="declare-comp" type="date" value={form.compensationDate} onChange={e => onChange({ compensationDate: e.target.value })} />
        </div>
      )}
      <div className="flex items-start gap-2">
        <Checkbox id="declare-notify" checked={form.notify} onCheckedChange={v => onChange({ notify: v === true })} />
        <div>
          <Label htmlFor="declare-notify">{`Notify staff on WhatsApp${recipients === null ? '' : ` (${recipients} staff)`}`}</Label>
          <p className="text-xs text-muted-foreground">Messages cannot be recalled. Nobody is messaged about a date that has passed.</p>
        </div>
      </div>
    </div>
  );
}

export function DeclareDayDialog({ onClose }: { onClose(): void }) {
  const { toast } = useToast();
  const client = useQueryClient();
  const [form, setForm] = useState<DeclareForm>(emptyDeclareForm);
  const [error, setError] = useState<string | null>(null);
  const options = useQuery({
    queryKey: ['leave', 'declare-day', form.campusId], retry: false, staleTime: 0,
    queryFn: () => adminGet<Options>(`/leave/calendar/declare-day${form.campusId ? `?campusId=${form.campusId}` : ''}`),
  });
  const save = useMutation({
    mutationFn: () => adminPost<{ ok: true; notified: number }>('/leave/calendar/declare-day', declareBody(form)),
    onSuccess: r => {
      toast({ title: 'Saved in the calendar', description: r.notified > 0 ? `${r.notified} staff messages are being sent.` : 'Staff were not messaged.' });
      void client.invalidateQueries({ queryKey: ['leave'] });
      void client.invalidateQueries({ queryKey: ['attendance'] });
      onClose();
    },
    onError: e => setError(errorText(e)),
  });
  return (
    <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Declare a day</DialogTitle>
          <DialogDescription>It is saved as confirmed and counts for attendance and payroll at once.</DialogDescription>
        </DialogHeader>
        <form onSubmit={e => { e.preventDefault(); setError(null); save.mutate(); }} className="space-y-4">
          <DeclareDayFields form={form} campuses={options.data?.campuses ?? []} recipients={options.data?.recipients ?? null} onChange={patch => setForm(f => ({ ...f, ...patch }))} />
          {(error || options.isError) && <Alert variant="destructive" role="alert"><AlertDescription>{error ?? errorText(options.error)}</AlertDescription></Alert>}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={save.isPending}>Cancel</Button>
            <Button type="submit" disabled={!form.date || !form.reason.trim() || save.isPending}>{save.isPending ? 'Saving…' : 'Save'}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
