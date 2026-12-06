import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { calcGet, errorText } from './api';
import { monthLabel } from './helpers';

/** The whole number of working days typed, or null if it is not a number from 1 to 31. */
export function parseWorkingDays(text: string): number | null {
  const n = Number(text.trim());
  return text.trim() !== '' && Number.isInteger(n) && n >= 1 && n <= 31 ? n : null;
}

/** Step 1 of generating a payroll: confirm the month's working days, which every absence is measured against. */
export function WorkingDaysDialog({ month, year, replacing, pending, onConfirm, onClose }: {
  month: number; year: number; replacing: boolean; pending: boolean; onConfirm(workingDays: number): void; onClose(): void;
}) {
  const calendar = useQuery({ queryKey: ['payroll-calc', 'working-days', month, year], retry: false, staleTime: 0, queryFn: () => calcGet<{ calendar: number }>(`/working-days?month=${month}&year=${year}`) });
  const [text, setText] = useState('');
  useEffect(() => { if (calendar.data) setText(String(calendar.data.calendar)); }, [calendar.data]);
  const value = parseWorkingDays(text);
  const same = calendar.data !== undefined && value === calendar.data.calendar;

  return (
    <Dialog open onOpenChange={o => { if (!o && !pending) onClose(); }}>
      <DialogContent className="sm:max-w-md" data-testid="working-days-dialog">
        <DialogHeader>
          <DialogTitle>Working days for {monthLabel(month, year)}</DialogTitle>
          <DialogDescription>
            The academic calendar says the month has the number below. Is that right for payroll? Absence is measured against it: pay per day is the gross ÷ these days.
            {replacing ? ' Your corrections to the current draft will be replaced.' : ''}
          </DialogDescription>
        </DialogHeader>
        {calendar.isLoading && <Skeleton className="h-16 w-full" />}
        {calendar.isError && <Alert variant="destructive"><AlertDescription>{errorText(calendar.error)}</AlertDescription></Alert>}
        {calendar.data && (
          <div className="space-y-1.5">
            <Label htmlFor="wd-days">Working days</Label>
            <Input id="wd-days" inputMode="numeric" value={text} onChange={e => setText(e.target.value)} className="w-28" />
            {calendar.data.calendar === 0 && <p className="text-xs text-destructive">The calendar has no working days for this month. Type the number, or check the school calendar first.</p>}
            {value === null && <p className="text-xs text-destructive">Type a whole number from 1 to 31.</p>}
          </div>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose} disabled={pending}>Cancel</Button>
          <Button type="button" disabled={value === null || pending} onClick={() => value !== null && onConfirm(value)} data-testid="confirm-working-days">
            {pending ? 'Calculating…' : same ? `Yes, use ${value}` : value === null ? 'Use this number' : `Use ${value} instead`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
