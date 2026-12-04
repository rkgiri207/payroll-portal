import { useEffect, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useToast } from '@/hooks/use-toast';
import { ChangeReview } from '../attendance/shift-edit';
import { calcGet, calcPost, errorText, panelKeys, type IncrementPreview } from './api';
import { incrementBody, monthInput, monthWords, previousMonth, rupees, type IncrementForm } from './helpers';

/** A yearly increment for one or more people, from a chosen month, with arrears for the months already paid. Nothing is saved until the review is confirmed. */
export function IncrementDialog({ people, arrearsDefault, onClose, onDone }: {
  people: { employeeId: number; name: string }[]; arrearsDefault?: { month: number; year: number }; onClose(): void; onDone(): void;
}) {
  const { toast } = useToast();
  const def = useQuery({ queryKey: panelKeys.defaultMonth, retry: false, queryFn: () => calcGet<{ month: string }>('/increments/default-month') });
  const prev = arrearsDefault ?? previousMonth(new Date());
  const [form, setForm] = useState<IncrementForm>({ mode: 'PERCENT', value: '', month: '', round: '10', arrears: true, arrearsMonth: prev.month, arrearsYear: prev.year, note: '' });
  const [reviewed, setReviewed] = useState<{ key: string; value: IncrementPreview } | null>(null);
  const [acknowledged, setAcknowledged] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ids = people.map(p => p.employeeId);

  // Start from the beginning of the academic year (the default), unless the person has already chosen.
  useEffect(() => { if (def.data && !form.month) setForm(f => ({ ...f, month: def.data.month })); }, [def.data, form.month]);
  const set = <K extends keyof IncrementForm>(key: K, value: IncrementForm[K]) => { setForm(f => ({ ...f, [key]: value })); setAcknowledged(false); };

  const key = JSON.stringify(form);
  const current = reviewed && reviewed.key === key ? reviewed.value : null;
  const canSave = Boolean(current && current.blockers.length === 0 && (current.warnings.length === 0 || acknowledged));

  const review = useMutation({
    mutationFn: () => {
      const built = incrementBody(form, ids);
      if (!built.ok) throw new Error(built.error);
      return calcPost<IncrementPreview>('/increments/preview', built.body);
    },
    onSuccess: value => { setReviewed({ key, value }); setAcknowledged(false); setError(null); },
    onError: e => setError(errorText(e)),
  });
  const save = useMutation({
    mutationFn: () => {
      const built = incrementBody(form, ids);
      if (!built.ok) throw new Error(built.error);
      return calcPost<{ changed: number; arrearsAdded: number }>('/increments', { ...built.body, confirm: acknowledged });
    },
    onSuccess: r => {
      toast({ title: `Increment saved for ${r.changed} ${r.changed === 1 ? 'person' : 'people'}`, description: r.arrearsAdded ? `Arrears were added for ${r.arrearsAdded}. Generate the month again to use the new salary.` : 'Generate the month again to use the new salary.' });
      onDone();
    },
    onError: e => { setError(errorText(e)); setReviewed(null); },
  });

  return (
    <Dialog open onOpenChange={o => { if (!o && !save.isPending) onClose(); }}>
      <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Add an increment for {people.length} {people.length === 1 ? 'person' : 'people'}</DialogTitle>
          <DialogDescription>
            {people.slice(0, 6).map(p => p.name).join(', ')}{people.length > 6 ? ` and ${people.length - 6} more` : ''}. The whole monthly gross changes, so Basic, DA, HRA and Travel all grow together.
            Months before the start month keep the old salary.
          </DialogDescription>
        </DialogHeader>
        <form className="space-y-4" onSubmit={e => { e.preventDefault(); setError(null); review.mutate(); }}>
          <RadioGroup value={form.mode} onValueChange={v => set('mode', v as IncrementForm['mode'])} className="flex flex-wrap gap-6">
            <div className="flex items-center gap-2"><RadioGroupItem id="inc-pct" value="PERCENT" /><Label htmlFor="inc-pct" className="font-normal">A percentage</Label></div>
            <div className="flex items-center gap-2"><RadioGroupItem id="inc-amt" value="NEW_AMOUNT" /><Label htmlFor="inc-amt" className="font-normal">A new monthly salary</Label></div>
          </RadioGroup>
          <div className="grid gap-4 sm:grid-cols-3">
            <div className="space-y-1.5">
              <Label htmlFor="inc-value">{form.mode === 'PERCENT' ? 'Percentage (%)' : 'New monthly gross (₹)'}</Label>
              <Input id="inc-value" inputMode="decimal" value={form.value} onChange={e => set('value', e.target.value)} placeholder={form.mode === 'PERCENT' ? '8' : '25000'} autoFocus />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="inc-month">Starts from (month)</Label>
              <Input id="inc-month" type="month" value={form.month} onChange={e => set('month', e.target.value)} />
            </div>
            {form.mode === 'PERCENT' && (
              <div className="space-y-1.5">
                <Label htmlFor="inc-round">Round to the nearest</Label>
                <Select value={form.round} onValueChange={v => set('round', v)}>
                  <SelectTrigger id="inc-round"><SelectValue /></SelectTrigger>
                  <SelectContent><SelectItem value="1">₹1</SelectItem><SelectItem value="10">₹10</SelectItem><SelectItem value="100">₹100</SelectItem></SelectContent>
                </Select>
              </div>
            )}
          </div>
          <div className="space-y-2 rounded-md border p-3">
            <div className="flex items-center gap-3"><Switch id="inc-arrears" checked={form.arrears} onCheckedChange={v => set('arrears', v)} /><Label htmlFor="inc-arrears">Add the arrears for months already paid</Label></div>
            {form.arrears && (
              <p className="text-xs text-muted-foreground">
                The difference for each month from the start month up to the month before {monthWords(monthInput(form.arrearsMonth, form.arrearsYear))} is added to <b>{monthWords(monthInput(form.arrearsMonth, form.arrearsYear))}</b> as
                &quot;Increment arrears&quot;. That month needs an open draft with these people on it. You can change the amount afterwards.
              </p>
            )}
            {form.arrears && (
              <div className="max-w-52 space-y-1.5">
                <Label htmlFor="inc-arrears-month">Pay the arrears in</Label>
                <Input id="inc-arrears-month" type="month" value={monthInput(form.arrearsMonth, form.arrearsYear)}
                  onChange={e => { const [y, m] = e.target.value.split('-').map(Number); if (y && m) { set('arrearsMonth', m); set('arrearsYear', y); } }} />
              </div>
            )}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="inc-note">Note (optional)</Label>
            <Input id="inc-note" value={form.note} onChange={e => set('note', e.target.value)} maxLength={200} placeholder="for example Yearly increment 2026-27" />
          </div>

          {error && <Alert variant="destructive" role="alert"><AlertDescription>{error}</AlertDescription></Alert>}
          {current && (
            <>
              <ChangeReview preview={current} acknowledged={acknowledged} onAcknowledge={setAcknowledged} />
              {current.rows.length > 0 && (
                <div className="max-h-[30dvh] overflow-auto rounded-md border" data-testid="increment-rows">
                  <Table>
                    <TableHeader><TableRow><TableHead>Person</TableHead><TableHead className="text-right">Now</TableHead><TableHead className="text-right">New</TableHead><TableHead className="text-right">Change</TableHead>{form.arrears && <TableHead className="text-right">Arrears</TableHead>}</TableRow></TableHeader>
                    <TableBody>
                      {current.rows.map(r => (
                        <TableRow key={r.employeeId}>
                          <TableCell><div className="font-medium">{r.employeeName}</div><div className="text-xs text-muted-foreground">{r.employeeCode}</div></TableCell>
                          <TableCell className="text-right tabular-nums">{rupees(r.oldGross)}</TableCell>
                          <TableCell className="text-right font-medium tabular-nums">{rupees(r.newGross)}</TableCell>
                          <TableCell className="text-right tabular-nums">{r.change >= 0 ? '+' : ''}{rupees(r.change)}</TableCell>
                          {form.arrears && <TableCell className="text-right tabular-nums">{rupees(r.arrears)}</TableCell>}
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              )}
            </>
          )}
          <DialogFooter className="gap-2 sm:gap-0">
            <Button type="button" variant="outline" onClick={onClose} disabled={save.isPending}>Cancel</Button>
            {!current && <Button type="submit" disabled={review.isPending}>{review.isPending ? 'Checking…' : 'Review the increment'}</Button>}
            {current && (
              <>
                <Button type="submit" variant="outline" disabled={review.isPending}>Review again</Button>
                <Button type="button" disabled={!canSave || save.isPending} onClick={() => { setError(null); save.mutate(); }} data-testid="save-increment">{save.isPending ? 'Saving…' : 'Save increment'}</Button>
              </>
            )}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
