import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { useToast } from '@/hooks/use-toast';
import { adminPost, todayIst } from './api';
import { CORRECTION_DAYS, stepDays } from './history-helpers';
import { errorText, useRefresh } from './use-attendance';

/** Add a missed check-in or check-out. The reason is required and is kept with the record. */
export function ManualEntryDialog(props: {
  employeeId: number; employeeName: string; date: string; type: 'IN' | 'OUT'; open: boolean; onClose(): void;
}) {
  const { employeeId, employeeName, open, onClose } = props;
  const { toast } = useToast();
  const refresh = useRefresh();
  const [date, setDate] = useState(props.date);
  const [type, setType] = useState<'IN' | 'OUT'>(props.type);
  const [time, setTime] = useState(props.type === 'IN' ? '09:00' : '16:00');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const today = todayIst();

  const save = useMutation({
    mutationFn: () => adminPost<{ eventId: string; punctuality: string; lateMinutes: number | null; resolvedExceptions: number }>(
      `/employees/${employeeId}/attendance`, { date, type, time, reason },
    ),
    onSuccess: r => {
      refresh(['attendance'] as const);
      toast({
        title: type === 'IN' ? 'Check-in added' : 'Check-out added',
        description: `${employeeName}, ${date} ${time}${r.punctuality === 'LATE' ? `. Late by ${r.lateMinutes} minutes.` : ''}${r.resolvedExceptions > 0 ? ' The missing check-out flag is resolved.' : ''}`,
      });
      onClose();
    },
    onError: e => setError(errorText(e)),
  });

  return (
    <Dialog open={open} onOpenChange={o => { if (!o) onClose(); }}>
      <DialogContent className="max-w-md" data-testid="manual-entry-dialog">
        <DialogHeader>
          <DialogTitle>Add attendance for {employeeName}</DialogTitle>
          <DialogDescription>
            For a check-in or check-out that was missed, for example a phone or location problem. It is marked as entered by you, with your reason, and can be seen in the history.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="me-type">What</Label>
              <select id="me-type" value={type} onChange={e => setType(e.target.value as 'IN' | 'OUT')} className="h-9 w-full rounded-md border bg-background px-2 text-sm">
                <option value="IN">Check-in</option><option value="OUT">Check-out</option>
              </select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="me-time">Time (India time)</Label>
              <Input id="me-time" type="time" value={time} onChange={e => setTime(e.target.value)} />
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="me-date">Date</Label>
            <Input id="me-date" type="date" value={date} min={stepDays(today, -CORRECTION_DAYS)} max={today} onChange={e => setDate(e.target.value)} />
            <p className="text-xs text-muted-foreground">Up to {CORRECTION_DAYS} days back. Never a day or time that has not come yet.</p>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="me-reason">Reason (required)</Label>
            <Textarea id="me-reason" rows={3} maxLength={300} value={reason} onChange={e => setReason(e.target.value)} placeholder="For example: phone was broken, checked from the gate register" />
          </div>
          {error && <Alert variant="destructive"><AlertDescription className="whitespace-pre-line">{error}</AlertDescription></Alert>}
        </div>
        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={() => { setError(null); save.mutate(); }} disabled={save.isPending || reason.trim().length < 5 || !date || !time}>
            {save.isPending ? 'Saving…' : type === 'IN' ? 'Add missed check-in' : 'Add missed check-out'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export interface Correction { punctuality: string; lateMinutes: number | null }

/** What saving the new time would do, in words. */
export function correctionSummary(next: Correction, wasLate: boolean): string {
  if (next.punctuality === 'LATE') return `After saving: late by ${next.lateMinutes} min.`;
  if (next.punctuality === 'ON_TIME') return wasLate ? 'After saving: on time. The late mark is removed.' : 'After saving: on time.';
  if (next.punctuality === 'NO_SHIFT') return 'After saving: no shift is set for this day, so lateness is not judged.';
  return 'After saving: no late mark applies.';
}

/** Correct the time of a check-in or check-out in one step. The old record is kept as cancelled. */
export function CorrectTimeDialog(props: {
  eventId: string; type: 'IN' | 'OUT'; employeeName: string; date: string; time: string; lateMinutes: number | null; onClose(): void;
}) {
  const { eventId, type, onClose } = props;
  const word = type === 'IN' ? 'check-in' : 'check-out';
  const { toast } = useToast();
  const refresh = useRefresh();
  const [time, setTime] = useState(props.time);
  const [reason, setReason] = useState('');
  const changed = time !== '' && time !== props.time;
  const preview = useQuery({
    queryKey: ['attendance', 'correction', eventId, time] as const,
    queryFn: () => adminPost<Correction>(`/events/${eventId}/correct`, { time, preview: true }),
    enabled: changed, retry: false, staleTime: 0,
  });
  const save = useMutation({
    mutationFn: () => adminPost<Correction>(`/events/${eventId}/correct`, { time, reason }),
    onSuccess: () => { refresh(['attendance'] as const); toast({ title: 'Time corrected', description: `${props.employeeName}, ${props.date}: ${word} ${time}` }); onClose(); },
  });
  const problem = save.error ?? (changed ? preview.error : null);
  return (
    <Dialog open onOpenChange={o => { if (!o) onClose(); }}>
      <DialogContent className="max-w-md" data-testid="correct-time-dialog">
        <DialogHeader>
          <DialogTitle>Correct {word} time</DialogTitle>
          <DialogDescription>
            {props.employeeName} · {props.date} · recorded {props.time}{props.lateMinutes ? ` (late by ${props.lateMinutes} min)` : ''}. The old entry is kept as cancelled.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="ct-time">Actual time (India time)</Label>
            <Input id="ct-time" type="time" value={time} onChange={e => { setTime(e.target.value); save.reset(); }} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="ct-reason">Reason (kept on record)</Label>
            <Textarea id="ct-reason" rows={3} maxLength={300} value={reason} onChange={e => setReason(e.target.value)} placeholder="For example: was in class, sent the message late" />
          </div>
          {changed && type === 'IN' && preview.data && <Alert><AlertDescription>{correctionSummary(preview.data, Boolean(props.lateMinutes))}</AlertDescription></Alert>}
          {problem && <Alert variant="destructive" role="alert"><AlertDescription>{errorText(problem)}</AlertDescription></Alert>}
        </div>
        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={onClose}>Close without changing</Button>
          <Button onClick={() => save.mutate()} disabled={save.isPending || !changed || reason.trim().length < 5}>{save.isPending ? 'Saving…' : 'Save corrected time'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Cancel a wrong record. It is kept, marked not valid; the reason is required. */
export function CancelEventDialog(props: { eventId: string; label: string; open: boolean; onClose(): void }) {
  const { eventId, label, open, onClose } = props;
  const { toast } = useToast();
  const refresh = useRefresh();
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const cancel = useMutation({
    mutationFn: () => adminPost(`/events/${eventId}/cancel`, { reason }),
    onSuccess: () => { refresh(['attendance'] as const); toast({ title: 'Entry deleted', description: label }); onClose(); },
    onError: e => setError(errorText(e)),
  });
  return (
    <Dialog open={open} onOpenChange={o => { if (!o) onClose(); }}>
      <DialogContent className="max-w-md" data-testid="cancel-event-dialog">
        <DialogHeader>
          <DialogTitle>Delete this entry?</DialogTitle>
          <DialogDescription>{label}. It no longer counts, and is kept on record as cancelled. To change only the time, use "Correct time" instead.</DialogDescription>
        </DialogHeader>
        <div className="space-y-1.5">
          <Label htmlFor="ce-reason">Reason (required)</Label>
          <Textarea id="ce-reason" rows={3} maxLength={300} value={reason} onChange={e => setReason(e.target.value)} />
        </div>
        {error && <Alert variant="destructive"><AlertDescription className="whitespace-pre-line">{error}</AlertDescription></Alert>}
        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={onClose}>Keep it</Button>
          <Button variant="destructive" onClick={() => { setError(null); cancel.mutate(); }} disabled={cancel.isPending || reason.trim().length < 5}>
            {cancel.isPending ? 'Deleting…' : 'Delete entry'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

