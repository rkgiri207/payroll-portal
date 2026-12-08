import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useToast } from '@/hooks/use-toast';
import { adminPost } from './api';
import { formatDay } from './holiday-helpers';
import { errorText } from './use-attendance';

export interface RejoinCandidate {
  employeeId: number; employeeCode: string; employeeName: string; joinedOn: string | null; endedOn: string; monthlyGross: number | null;
}
export interface RejoinInfo { today: string; open: boolean; candidates: RejoinCandidate[] }

/** Each ticked person with their own date, or the common one where it was not changed. */
export const rejoinItems = (picked: ReadonlySet<number>, own: Record<number, string>, common: string) =>
  [...picked].map(employeeId => ({ employeeId, date: own[employeeId] || common }));

export function RejoinList({ candidates, picked, own, common, onPick, onPickAll, onDate }: {
  candidates: RejoinCandidate[]; picked: ReadonlySet<number>; own: Record<number, string>; common: string;
  onPick(id: number, on: boolean): void; onPickAll(on: boolean): void; onDate(id: number, date: string): void;
}) {
  return (
    <div className="max-h-[45vh] overflow-auto" data-testid="rejoin-list">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead className="w-10"><Checkbox aria-label="Choose all" checked={candidates.length > 0 && picked.size === candidates.length} onCheckedChange={v => onPickAll(v === true)} /></TableHead>
            <TableHead>Employee</TableHead><TableHead>Last salary (monthly)</TableHead><TableHead>Service ended</TableHead><TableHead>Rejoining date</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {candidates.map(c => (
            <TableRow key={c.employeeId}>
              <TableCell><Checkbox aria-label={`Choose ${c.employeeName}`} checked={picked.has(c.employeeId)} onCheckedChange={v => onPick(c.employeeId, v === true)} /></TableCell>
              <TableCell><div className="font-medium">{c.employeeName}</div><div className="text-xs text-muted-foreground">{c.employeeCode}</div></TableCell>
              <TableCell className="tabular-nums">{c.monthlyGross === null ? 'Not set' : `₹${c.monthlyGross.toLocaleString('en-IN')}`}</TableCell>
              <TableCell className="whitespace-nowrap">{formatDay(c.endedOn)}</TableCell>
              <TableCell>
                <Input type="date" className="w-40" aria-label={`Rejoining date of ${c.employeeName}`} disabled={!picked.has(c.employeeId)}
                  value={own[c.employeeId] ?? common} onChange={e => onDate(c.employeeId, e.target.value)} />
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

export function RejoinDialog({ info, onClose, onDone }: { info: RejoinInfo; onClose(): void; onDone(): void }) {
  const { toast } = useToast();
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [own, setOwn] = useState<Record<number, string>>({});
  const [common, setCommon] = useState('');
  const save = useMutation({
    mutationFn: () => adminPost<{ rejoined: number }>('/rejoin', { items: rejoinItems(picked, own, common) }),
    onSuccess: r => { toast({ title: `${r.rejoined} rejoined` }); onDone(); },
  });
  const ready = picked.size > 0 && rejoinItems(picked, own, common).every(i => i.date);
  return (
    <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>Rejoin staff</DialogTitle>
          <DialogDescription>
            Tick who is coming back. The date you enter becomes their joining date, and leave starts afresh. Their number, campus, shift, bank details and last salary are kept.
          </DialogDescription>
        </DialogHeader>
        {!info.open && <Alert><AlertDescription>Staff can be rejoined from 1 June.</AlertDescription></Alert>}
        <div className="flex flex-wrap items-center gap-2">
          <Label htmlFor="rejoin-common">Rejoining date for everyone ticked</Label>
          <Input id="rejoin-common" type="date" className="w-40" value={common} onChange={e => { setCommon(e.target.value); setOwn({}); }} />
        </div>
        <RejoinList candidates={info.candidates} picked={picked} own={own} common={common}
          onPick={(id, on) => setPicked(p => { const next = new Set(p); if (on) next.add(id); else next.delete(id); return next; })}
          onPickAll={on => setPicked(new Set(on ? info.candidates.map(c => c.employeeId) : []))}
          onDate={(id, date) => setOwn(o => ({ ...o, [id]: date }))} />
        {save.isError && <Alert variant="destructive" role="alert"><AlertDescription>{errorText(save.error)}</AlertDescription></Alert>}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
          <Button type="button" disabled={!info.open || !ready || save.isPending} onClick={() => save.mutate()}>
            {save.isPending ? 'Saving…' : `Rejoin ${picked.size} staff`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
