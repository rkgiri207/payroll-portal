import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useToast } from '@/hooks/use-toast';
import { calcPost, errorText, type DraftLine } from './api';
import { earningAmounts, EARNING_SUGGESTIONS, monthLabel, rupees } from './helpers';

/** Give a bonus, an incentive, arrears or any other earning to one or more people for one month. It is paid on top of the net pay. */
export function AddEarningDialog({ month, year, people, onClose, onDone }: { month: number; year: number; people: DraftLine[]; onClose(): void; onDone(): void }) {
  const { toast } = useToast();
  const [label, setLabel] = useState('Bonus');
  const [same, setSame] = useState('');
  const [own, setOwn] = useState<Record<number, string>>({});
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: () => {
      const built = earningAmounts(people.map(p => p.employeeId), same, own);
      if (!built.ok) throw new Error(built.error);
      return calcPost<{ added: number; replaced: number; total: number }>('/extras', { month, year, label, note: note.trim() || null, amounts: built.amounts });
    },
    onSuccess: r => {
      toast({ title: `${label} added for ${r.added + r.replaced} ${r.added + r.replaced === 1 ? 'person' : 'people'}`, description: `₹${rupees(r.total)} in all${r.replaced ? `. ${r.replaced} existing ${label} ${r.replaced === 1 ? 'was' : 'were'} replaced.` : ''}` });
      onDone();
    },
    onError: e => setError(errorText(e)),
  });

  return (
    <Dialog open onOpenChange={o => { if (!o && !save.isPending) onClose(); }}>
      <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Add an earning for {people.length} {people.length === 1 ? 'person' : 'people'}</DialogTitle>
          <DialogDescription>
            For {monthLabel(month, year)} only. It is paid <b>on top of the net pay</b>: the payslip shows it as &quot;added after net pay&quot;, and the bank file pays net plus this. No PF, ESI or PT is taken from it.
            If a person already has an earning with the same name this month, it is replaced.
          </DialogDescription>
        </DialogHeader>
        <form className="space-y-4" onSubmit={e => { e.preventDefault(); setError(null); save.mutate(); }}>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="ae-label">Name of the earning</Label>
              <Input id="ae-label" list="ae-suggestions" value={label} onChange={e => setLabel(e.target.value)} maxLength={40} autoComplete="off" />
              <datalist id="ae-suggestions">{EARNING_SUGGESTIONS.map(s => <option key={s} value={s} />)}</datalist>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="ae-same">Same amount for everyone (₹)</Label>
              <Input id="ae-same" inputMode="decimal" value={same} onChange={e => setSame(e.target.value)} placeholder="for example 2000" />
            </div>
          </div>
          <div className="max-h-[36dvh] overflow-auto rounded-md border">
            <Table>
              <TableHeader><TableRow><TableHead>Person</TableHead><TableHead className="text-right">Net pay</TableHead><TableHead className="w-40">Amount (₹)</TableHead></TableRow></TableHeader>
              <TableBody>
                {people.map(p => (
                  <TableRow key={p.employeeId}>
                    <TableCell><div className="font-medium">{p.employeeName}</div><div className="text-xs text-muted-foreground">{p.employeeCode}</div></TableCell>
                    <TableCell className="text-right tabular-nums">{rupees(p.net)}</TableCell>
                    <TableCell>
                      <Input aria-label={`Amount for ${p.employeeName}`} inputMode="decimal" value={own[p.employeeId] ?? ''} placeholder={same || '0'}
                        onChange={e => setOwn(o => ({ ...o, [p.employeeId]: e.target.value }))} />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          <p className="-mt-2 text-xs text-muted-foreground">Leave a person&apos;s own box empty to use the same amount. Type a figure there to give that person something different.</p>
          <div className="space-y-1.5">
            <Label htmlFor="ae-note">Note (optional)</Label>
            <Input id="ae-note" value={note} onChange={e => setNote(e.target.value)} maxLength={200} />
          </div>
          {error && <Alert variant="destructive" role="alert"><AlertDescription>{error}</AlertDescription></Alert>}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={save.isPending}>Cancel</Button>
            <Button type="submit" disabled={save.isPending || !label.trim()} data-testid="save-earning">{save.isPending ? 'Saving…' : 'Add earning'}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
