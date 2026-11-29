import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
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
            {save.isPending ? 'Saving…' : type === 'IN' ? 'Add check-in' : 'Add check-out'}
          </Button>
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
    onSuccess: () => { refresh(['attendance'] as const); toast({ title: 'Record cancelled', description: label }); onClose(); },
    onError: e => setError(errorText(e)),
  });
  return (
    <Dialog open={open} onOpenChange={o => { if (!o) onClose(); }}>
      <DialogContent className="max-w-md" data-testid="cancel-event-dialog">
        <DialogHeader>
          <DialogTitle>Cancel this record?</DialogTitle>
          <DialogDescription>{label}. It stays in the history, marked as cancelled, and no longer counts. You can then add the right one.</DialogDescription>
        </DialogHeader>
        <div className="space-y-1.5">
          <Label htmlFor="ce-reason">Reason (required)</Label>
          <Textarea id="ce-reason" rows={3} maxLength={300} value={reason} onChange={e => setReason(e.target.value)} />
        </div>
        {error && <Alert variant="destructive"><AlertDescription className="whitespace-pre-line">{error}</AlertDescription></Alert>}
        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={onClose}>Keep it</Button>
          <Button variant="destructive" onClick={() => { setError(null); cancel.mutate(); }} disabled={cancel.isPending || reason.trim().length < 5}>
            {cancel.isPending ? 'Cancelling…' : 'Cancel the record'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

