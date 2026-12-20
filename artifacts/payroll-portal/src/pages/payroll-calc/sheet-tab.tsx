import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, Download, FileSpreadsheet, Gift, Lock, Pencil, Play, TriangleAlert, Undo2 } from 'lucide-react';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useToast } from '@/hooks/use-toast';
import { Link } from 'wouter';
import { bankKeys, calcDownload, calcGet, calcKeys, calcPatch, calcPost, errorText, type CbxCheck, type DraftLine, type DraftListItem, type DraftView, type FinaliseCheck } from './api';
import { SheetProgress } from './sheet-progress';
import { WarningsSection } from './warnings-section';
import { AddEarningDialog } from './add-earning-dialog';
import { EmployeePanelDialog } from './employee-panel';
import { WorkingDaysDialog } from './working-days-dialog';
import { daysText, editedText, extrasSummary, extrasTotal, monthLabel, payableOf, previousMonth, rupees, shortDate, yearChoices } from './helpers';
import { Checkbox } from '@/components/ui/checkbox';

const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

export function SheetTable({ view, canEdit, onEdit, selectable = false, selected, onToggle }: {
  view: DraftView; canEdit: boolean; onEdit(line: DraftLine): void; selectable?: boolean; selected?: Set<number>; onToggle?(employeeId: number, on: boolean): void;
}) {
  const t = view.totals;
  const deductions = Math.round((t.lop + t.pfEmployee + t.esiEmployee + t.pt + t.otherDeductions) * 100) / 100;
  return (
    <div className="overflow-x-auto" data-testid="payroll-sheet">
      <Table>
        <TableHeader>
          <TableRow>
            {selectable && <TableHead className="w-10"><span className="sr-only">Choose</span></TableHead>}
            <TableHead className="sticky left-0 z-10 bg-background">Employee</TableHead>
            <TableHead className="text-right" title="The agreed monthly cost to the school, before absence">Monthly CTC</TableHead>
            <TableHead className="text-right" title="The full-month gross worked from the CTC">Gross</TableHead>
            <TableHead className="text-center">Days paid</TableHead>
            <TableHead className="text-center">Working days</TableHead>
            <TableHead className="text-center">Absent</TableHead>
            <TableHead className="text-center">LOP days</TableHead>
            <TableHead className="text-right">LOP ₹</TableHead>
            <TableHead className="text-right">PF (emp)</TableHead>
            <TableHead className="text-right" title="Inside the CTC, not taken from the employee">PF (er)</TableHead>
            <TableHead className="text-right">ESI (emp)</TableHead>
            <TableHead className="text-right" title="Inside the CTC, not taken from the employee">ESI (er)</TableHead>
            <TableHead className="text-right">PT</TableHead>
            <TableHead className="text-right">Other</TableHead>
            <TableHead className="text-right">Net pay</TableHead>
            <TableHead className="text-right">Extra earnings</TableHead>
            <TableHead className="text-right">To pay</TableHead>
            {canEdit && <TableHead className="w-12" />}
          </TableRow>
        </TableHeader>
        <TableBody>
          {view.lines.map(l => (
            <TableRow key={l.id}>
              {selectable && (
                <TableCell><Checkbox checked={selected?.has(l.employeeId) ?? false} onCheckedChange={v => onToggle?.(l.employeeId, v === true)} aria-label={`Choose ${l.employeeName}`} /></TableCell>
              )}
              <TableCell className="sticky left-0 z-10 bg-background">
                <div className="font-medium">{l.employeeName}</div>
                <div className="text-xs text-muted-foreground">
                  {l.employeeCode}{l.branch ? ` · ${l.branch}` : ''}
                  {l.warnings.length > 0 && <span title={l.warnings.join('. ')} className="ml-1 inline-flex align-middle text-amber-600"><TriangleAlert className="h-3.5 w-3.5" aria-label="Has a note" /></span>}
                  {l.editedFields.length > 0 && <Badge variant="outline" className="ml-1" title={`Corrected: ${editedText(l.editedFields)}`}>Edited</Badge>}
                </div>
              </TableCell>
              <TableCell className="text-right tabular-nums">{rupees(l.monthlyGross)}</TableCell>
              <TableCell className="text-right tabular-nums">{rupees(l.gross)}</TableCell>
              <TableCell className="text-center tabular-nums">{daysText(l.daysPayable)}</TableCell>
              <TableCell className="text-center tabular-nums">{l.workingDays}</TableCell>
              <TableCell className="text-center tabular-nums" title={l.absentDates.map(shortDate).join(', ')}>{l.absentDays > 0 ? daysText(l.absentDays) : '—'}</TableCell>
              <TableCell className="text-center tabular-nums" title={`Absent ${daysText(l.absentDays)} + unpaid leave ${daysText(l.leaveLopDays)}${l.permissionLopDays ? ` + permissions ${daysText(l.permissionLopDays)}` : ''} + lates ${daysText(l.lateLopDays)} (${l.lateCount} lates)`}>{daysText(l.lopDays)}</TableCell>
              <TableCell className="text-right tabular-nums">{rupees(l.lop)}</TableCell>
              <TableCell className="text-right tabular-nums">{rupees(l.pfEmployee)}</TableCell>
              <TableCell className="text-right tabular-nums">{rupees(l.pfEmployer)}</TableCell>
              <TableCell className="text-right tabular-nums">{rupees(l.esiEmployee)}</TableCell>
              <TableCell className="text-right tabular-nums">{rupees(l.esiEmployer)}</TableCell>
              <TableCell className="text-right tabular-nums">{rupees(l.pt)}</TableCell>
              <TableCell className="text-right tabular-nums">{rupees(l.otherDeductions)}</TableCell>
              <TableCell className={`text-right font-semibold tabular-nums ${l.net < 0 ? 'text-destructive' : ''}`}>{rupees(l.net)}</TableCell>
              <TableCell className="text-right tabular-nums" title={extrasSummary(l.extras)}>{(l.extras ?? []).length > 0 ? rupees(extrasTotal(l.extras)) : '—'}</TableCell>
              <TableCell className="text-right font-semibold tabular-nums">{rupees(payableOf(l))}</TableCell>
              {canEdit && (
                <TableCell><Button variant="ghost" size="icon" aria-label={`Edit ${l.employeeName}`} onClick={() => onEdit(l)}><Pencil className="h-4 w-4" /></Button></TableCell>
              )}
            </TableRow>
          ))}
        </TableBody>
        <TableFooter>
          <TableRow>
            {selectable && <TableCell />}
            <TableCell className="sticky left-0 bg-muted font-semibold">Total ({t.people} people)</TableCell>
            <TableCell className="text-right tabular-nums">{rupees(t.monthlyGross)}</TableCell>
            <TableCell className="text-right tabular-nums">{rupees(t.gross)}</TableCell>
            <TableCell /><TableCell /><TableCell /><TableCell />
            <TableCell className="text-right tabular-nums">{rupees(t.lop)}</TableCell>
            <TableCell className="text-right tabular-nums">{rupees(t.pfEmployee)}</TableCell>
            <TableCell className="text-right tabular-nums">{rupees(t.pfEmployer)}</TableCell>
            <TableCell className="text-right tabular-nums">{rupees(t.esiEmployee)}</TableCell>
            <TableCell className="text-right tabular-nums">{rupees(t.esiEmployer)}</TableCell>
            <TableCell className="text-right tabular-nums">{rupees(t.pt)}</TableCell>
            <TableCell className="text-right tabular-nums">{rupees(t.otherDeductions)}</TableCell>
            <TableCell className="text-right font-semibold tabular-nums" title={`Total deductions ${rupees(deductions)}`}>{rupees(t.net)}</TableCell>
            <TableCell className="text-right tabular-nums">{rupees(t.extras ?? 0)}</TableCell>
            <TableCell className="text-right font-semibold tabular-nums">{rupees(t.payable ?? t.net)}</TableCell>
            {canEdit && <TableCell />}
          </TableRow>
        </TableFooter>
      </Table>
    </div>
  );
}

/** What the checks found: who and how much, what would stop the finalising, and what to know first. */
export function FinaliseSummary({ check: c }: { check: FinaliseCheck }) {
  return (
    <div className="space-y-3 text-sm" data-testid="finalise-summary">
      <p><span className="font-semibold">{c.people}</span> {c.people === 1 ? 'person' : 'people'}, total net pay <span className="font-semibold tabular-nums">₹{rupees(Number(c.totalNet))}</span>.</p>
      {c.problems.map(p => <Alert key={p} variant="destructive"><TriangleAlert className="h-4 w-4" /><AlertDescription>{p}</AlertDescription></Alert>)}
      {c.notes.map(n => <Alert key={n}><AlertDescription>{n}</AlertDescription></Alert>)}
      {!c.canFinalise && <p className="font-medium text-destructive">It cannot be finalised until this is fixed.</p>}
    </div>
  );
}

/** The reminder shown before finalising. The button stays off until the box is ticked. */
export function FinaliseReview({ checked, onChange }: { checked: boolean; onChange(on: boolean): void }) {
  return (
    <div className="space-y-3 text-sm" data-testid="finalise-review">
      <div className="rounded-md border border-amber-500/50 bg-amber-500/10 p-3">
        <p className="flex items-center gap-2 font-semibold text-amber-600"><TriangleAlert className="h-4 w-4" />Please review before finalising</p>
        <p className="mt-1">Kindly verify all leave, loss of pay (LOP), permissions, and any additions or modifications for this month. Changes cannot be made after the payroll is finalised.</p>
      </div>
      <div className="flex items-center gap-2">
        <Checkbox id="finalise-reviewed" checked={checked} onCheckedChange={v => onChange(v === true)} />
        <Label htmlFor="finalise-reviewed">I have checked these details.</Label>
      </div>
    </div>
  );
}

/** Confirm turning this draft into the month's payroll run. The checks are shown first, and nothing happens until the Director confirms. */
export function FinaliseDialog({ draftId, label, onClose, onDone }: { draftId: number; label: string; onClose(): void; onDone(runId: number): void }) {
  const { toast } = useToast();
  const check = useQuery({ queryKey: ['payroll-calc', 'finalise-check', draftId], retry: false, staleTime: 0, queryFn: () => calcGet<FinaliseCheck>(`/drafts/${draftId}/finalise/check`) });
  const [error, setError] = useState<string | null>(null);
  const [reviewed, setReviewed] = useState(false);
  const finalise = useMutation({
    mutationFn: () => calcPost<{ runId: number; people: number; totalNet: string }>(`/drafts/${draftId}/finalise`, { confirm: true }),
    onSuccess: r => { toast({ title: `${label} payroll finalised`, description: `${r.people} people. The payroll run is ready for payslips.` }); onDone(r.runId); },
    onError: e => setError(errorText(e)),
  });
  const c = check.data;

  return (
    <Dialog open onOpenChange={o => { if (!o && !finalise.isPending) onClose(); }}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Finalise {label} payroll?</DialogTitle>
          <DialogDescription>
            This creates the {label} payroll run from this sheet, in Payroll History, so payslips can be made and sent as usual. The sheet can no longer be edited, and the month
            cannot be calculated again. No payslip is made or sent by this step, and nothing is paid.
          </DialogDescription>
        </DialogHeader>
        {check.isLoading && <Skeleton className="h-20 w-full" />}
        {check.isError && <Alert variant="destructive"><AlertDescription>{errorText(check.error)}</AlertDescription></Alert>}
        {c && <FinaliseSummary check={c} />}
        {c?.canFinalise && <FinaliseReview checked={reviewed} onChange={setReviewed} />}
        {error && <Alert variant="destructive" role="alert"><AlertDescription>{error}</AlertDescription></Alert>}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose} disabled={finalise.isPending}>Cancel</Button>
          <Button type="button" onClick={() => { setError(null); finalise.mutate(); }} disabled={!c?.canFinalise || !reviewed || finalise.isPending} data-testid="confirm-finalise">
            {finalise.isPending ? 'Finalising…' : 'Finalise payroll'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** The bank transfer file for this sheet: who is in it, who is not and why, and the download. Director only. */
export function CbxCard({ draftId, isDraft }: { draftId: number; isDraft: boolean }) {
  const { toast } = useToast();
  const check = useQuery({
    queryKey: bankKeys.cbx(draftId), retry: false,
    queryFn: () => calcGet<{ status: string; check: CbxCheck }>(`/drafts/${draftId}/cbx/check`),
  });
  const download = useMutation({
    mutationFn: () => calcDownload(`/drafts/${draftId}/cbx`, 'CBX.txt'),
    onSuccess: name => toast({ title: 'Bank file ready', description: `${name}. Check it before you upload it to the bank.` }),
    onError: e => toast({ title: 'Could not create the file', description: errorText(e), variant: 'destructive' }),
  });
  const c = check.data?.check;

  return (
    <Card data-testid="cbx-card">
      <CardHeader>
        <CardTitle className="text-base">Bank file (CBX)</CardTitle>
        <CardDescription>The salary transfer file for the bank, in the same layout you upload today. Nothing is paid by the app: you upload the file yourself.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        {check.isLoading && <Skeleton className="h-16 w-full" />}
        {check.isError && <Alert variant="destructive"><AlertDescription>{errorText(check.error)}</AlertDescription></Alert>}
        {c && (
          <>
            <p><span className="font-semibold">{c.count}</span> {c.count === 1 ? 'person is' : 'people are'} in the file, paying <span className="font-semibold tabular-nums">₹{rupees(c.total)}</span> in all.</p>
            {c.missingBank.length > 0 && (
              <Alert><TriangleAlert className="h-4 w-4" /><AlertDescription>
                <span className="font-medium">No bank details, so left out ({c.missingBank.length}):</span> {c.missingBank.map(m => `${m.employeeName} (${m.employeeCode})`).join(', ')}. Add them in the Bank details tab.
              </AlertDescription></Alert>
            )}
            {c.notPayable.length > 0 && (
              <Alert><TriangleAlert className="h-4 w-4" /><AlertDescription>
                <span className="font-medium">Nothing to pay, so left out ({c.notPayable.length}):</span> {c.notPayable.map(m => `${m.employeeName} (${m.reason})`).join(', ')}.
              </AlertDescription></Alert>
            )}
            {isDraft && <p className="text-xs text-muted-foreground">This sheet is still a draft. If you correct a line afterwards, download the file again.</p>}
            <Button onClick={() => download.mutate()} disabled={c.count === 0 || download.isPending} data-testid="download-cbx">
              <Download className="mr-2 h-4 w-4" />{download.isPending ? 'Preparing…' : 'Download CBX file'}
            </Button>
          </>
        )}
      </CardContent>
    </Card>
  );
}

export function SheetTab({ role }: { role: 'DIRECTOR' | 'ADMIN' }) {
  const { toast } = useToast();
  const client = useQueryClient();
  const today = new Date();
  const start = previousMonth(today);
  const [month, setMonth] = useState(start.month);
  const [year, setYear] = useState(start.year);
  const [editing, setEditing] = useState<DraftLine | null>(null);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [earning, setEarning] = useState(false);
  const [confirmReplace, setConfirmReplace] = useState(false);
  const [askDays, setAskDays] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [finalising, setFinalising] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const drafts = useQuery({ queryKey: calcKeys.drafts, queryFn: async () => (await calcGet<{ drafts: DraftListItem[] }>('/drafts')).drafts, retry: false });
  const current = useMemo(
    () => drafts.data?.find(d => d.payMonth === month && d.payYear === year && d.status === 'DRAFT')
      ?? drafts.data?.find(d => d.payMonth === month && d.payYear === year && d.status === 'FINALISED'),
    [drafts.data, month, year],
  );
  const view = useQuery({
    queryKey: calcKeys.draft(current?.id ?? 0), enabled: Boolean(current),
    queryFn: () => calcGet<DraftView>(`/drafts/${current!.id}`), retry: false,
  });
  useEffect(() => { setError(null); }, [month, year]);

  const generate = useMutation({
    mutationFn: (workingDays: number) => calcPost<DraftView>('/drafts', { month, year, workingDays }),
    onSuccess: result => {
      setAskDays(false);
      client.setQueryData(calcKeys.draft(result.draft.id), result);
      void client.invalidateQueries({ queryKey: calcKeys.drafts });
      toast({ title: `${monthLabel(month, year)} payroll calculated`, description: `${result.totals.people} people, net pay ₹${rupees(result.totals.net)}` });
    },
    onError: e => { setAskDays(false); setError(errorText(e)); },
  });
  const discard = useMutation({
    mutationFn: () => calcPost(`/drafts/${current!.id}/discard`, {}),
    onSuccess: () => { void client.invalidateQueries({ queryKey: calcKeys.drafts }); toast({ title: 'Draft discarded' }); },
    onError: e => setError(errorText(e)),
  });

  const excel = useMutation({
    mutationFn: () => calcDownload(`/drafts/${current!.id}/excel`, 'Payroll.xlsx'),
    onSuccess: name => toast({ title: 'Excel file ready', description: name }),
    onError: e => toast({ title: 'Could not create the file', description: errorText(e), variant: 'destructive' }),
  });
  const isOpen = view.data?.draft.status === 'DRAFT';
  const isDirector = role === 'DIRECTOR';
  // After any change to a person, an earning or the sheet: read the sheet, the bank-file check and the list again.
  const refreshSheet = () => {
    if (!current) return;
    void client.invalidateQueries({ queryKey: calcKeys.draft(current.id) });
    void client.invalidateQueries({ queryKey: calcKeys.drafts });
    void client.invalidateQueries({ queryKey: bankKeys.cbx(current.id) });
  };
  const addBack = useMutation({
    mutationFn: (employeeId: number) => calcPost(`/drafts/${current!.id}/add-back`, { employeeId }),
    onSuccess: () => { toast({ title: 'Added back to the sheet' }); refreshSheet(); },
    onError: e => setError(errorText(e)),
  });
  const toggle = (employeeId: number, on: boolean) => setSelected(prev => { const next = new Set(prev); if (on) next.add(employeeId); else next.delete(employeeId); return next; });
  const chosen = (view.data?.lines ?? []).filter(l => selected.has(l.employeeId));

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle className="text-lg">Generate payroll</CardTitle>
          <CardDescription>
            Calculates every person&apos;s pay from the salary set-up, approved unpaid leave, lates and the rules. Nothing is paid or sent, and no payslips are made, until a later step.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-wrap items-end gap-3">
          <div className="space-y-1.5">
            <Label htmlFor="pc-month">Month</Label>
            <Select value={String(month)} onValueChange={v => setMonth(Number(v))}>
              <SelectTrigger id="pc-month" className="w-40"><SelectValue /></SelectTrigger>
              <SelectContent>{MONTH_NAMES.map((n, i) => <SelectItem key={n} value={String(i + 1)}>{n}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="pc-year">Year</Label>
            <Select value={String(year)} onValueChange={v => setYear(Number(v))}>
              <SelectTrigger id="pc-year" className="w-28"><SelectValue /></SelectTrigger>
              <SelectContent>{yearChoices(today).map(y => <SelectItem key={y} value={String(y)}>{y}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          {isDirector && (
            <Button onClick={() => { setError(null); if (isOpen) setConfirmReplace(true); else setAskDays(true); }}
              disabled={generate.isPending || view.data?.draft.status === 'FINALISED'} data-testid="generate-payroll">
              <Play className="mr-2 h-4 w-4" />{generate.isPending ? 'Calculating…' : isOpen ? 'Generate again' : 'Generate payroll'}
            </Button>
          )}
          {isDirector && isOpen && (
            <Button variant="outline" onClick={() => setConfirmDiscard(true)} disabled={discard.isPending}><Undo2 className="mr-2 h-4 w-4" />Discard draft</Button>
          )}
          {view.data && view.data.lines.length > 0 && (
            <Button variant="outline" onClick={() => excel.mutate()} disabled={excel.isPending} data-testid="download-excel">
              <FileSpreadsheet className="mr-2 h-4 w-4" />{excel.isPending ? 'Preparing…' : 'Download Excel'}
            </Button>
          )}
          {isDirector && isOpen && chosen.length > 0 && (
            <>
              <Button variant="ghost" onClick={() => setSelected(new Set())}>Clear ({chosen.length})</Button>
              <Button variant="secondary" onClick={() => setEarning(true)} data-testid="add-earning"><Gift className="mr-2 h-4 w-4" />Add earning ({chosen.length})</Button>
            </>
          )}
          {isDirector && isOpen && view.data && view.data.lines.length > 0 && (
            <Button variant="secondary" onClick={() => setFinalising(true)} data-testid="finalise-payroll"><Lock className="mr-2 h-4 w-4" />Finalise payroll</Button>
          )}
        </CardContent>
        {!isDirector && <CardContent className="pt-0 text-sm text-muted-foreground">Only the Director can generate a payroll. You can correct the lines of an open draft.</CardContent>}
      </Card>

      {error && <Alert variant="destructive" role="alert"><AlertDescription>{error}</AlertDescription></Alert>}

      {current && view.isLoading && <Skeleton className="h-64 w-full" />}
      {current && view.isError && <Alert variant="destructive"><AlertDescription>{errorText(view.error)}</AlertDescription></Alert>}
      {!current && !drafts.isLoading && (
        <p className="py-6 text-center text-sm text-muted-foreground">No payroll has been calculated for {monthLabel(month, year)} yet.</p>
      )}

      {view.data && (
        <>
          <SheetProgress view={view.data} />
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4" data-testid="payroll-summary">
            {[
              ['People paid', String(view.data.totals.people)],
              ['Total gross', `₹${rupees(view.data.totals.gross)}`],
              ['Total deductions', `₹${rupees(Math.round((view.data.totals.lop + view.data.totals.pfEmployee + view.data.totals.esiEmployee + view.data.totals.pt + view.data.totals.otherDeductions) * 100) / 100)}`],
              ['Net pay', `₹${rupees(view.data.totals.net)}`],
              ...((view.data.totals.extras ?? 0) > 0 ? [['Extra earnings (after net)', `₹${rupees(view.data.totals.extras ?? 0)}`], ['Total to pay', `₹${rupees(view.data.totals.payable ?? view.data.totals.net)}`]] : []),
            ].map(([label, value]) => (
              <Card key={label}><CardContent className="p-4"><p className="text-xs text-muted-foreground">{label}</p><p className="text-xl font-semibold tabular-nums">{value}</p></CardContent></Card>
            ))}
          </div>

          {isOpen && view.data.lines.some(l => l.absentDays > 0) && (
            <Card data-testid="absent-review">
              <CardHeader>
                <CardTitle className="text-base">Check absent days</CardTitle>
                <CardDescription>Working days with no check-in and no full-day leave. They count as LOP. If someone did come, open them, lower the LOP days and save.</CardDescription>
              </CardHeader>
              <CardContent>
                <ul className="space-y-2 text-sm">
                  {view.data.lines.filter(l => l.absentDays > 0).map(l => (
                    <li key={l.id} className="flex flex-wrap items-center justify-between gap-2 border-b pb-2 last:border-0">
                      <span><span className="font-medium">{l.employeeName}</span> <span className="text-muted-foreground">· {daysText(l.absentDays)} {l.absentDays === 1 ? 'day' : 'days'}: {l.absentDates.slice(0, 6).map(shortDate).join(', ')}{l.absentDates.length > 6 ? `, and ${l.absentDates.length - 6} more` : ''}</span></span>
                      <Button size="sm" variant="outline" onClick={() => setEditing(l)}>Review</Button>
                    </li>
                  ))}
                </ul>
              </CardContent>
            </Card>
          )}

          <Card>
            <CardHeader className="flex-row items-start justify-between gap-3 space-y-0">
              <div>
                <CardTitle className="text-lg">Payroll sheet, {monthLabel(view.data.draft.payMonth, view.data.draft.payYear)}</CardTitle>
                <CardDescription>
                  {isOpen ? 'A draft. Check it, correct anything with the pencil, then finalise it to create the payroll run for payslips.' : 'Finalised. It can no longer be changed.'}
                  {' '}Calculated {view.data.draft.createdAt}.
                  {!isOpen && view.data.draft.finalisedRunId !== null && (
                    <> <Link href={`/payroll/runs/${view.data.draft.finalisedRunId}`} className="font-medium underline" data-testid="open-run">Open the payroll run</Link> to make and send payslips.</>
                  )}
                </CardDescription>
              </div>
              <Badge variant={isOpen ? 'secondary' : 'default'}>{isOpen ? 'Draft' : 'Finalised'}</Badge>
            </CardHeader>
            <CardContent>
              {view.data.lines.length === 0
                ? <p className="py-6 text-center text-sm text-muted-foreground">Nobody has a salary set-up yet. Add salaries in the Salary set-up tab, then generate again.</p>
                : <SheetTable view={view.data} canEdit={isOpen} onEdit={setEditing} selectable={isDirector && isOpen} selected={selected} onToggle={toggle} />}
            </CardContent>
          </Card>

          <WarningsSection key={view.data.draft.id} lines={view.data.lines} onOpen={isOpen ? setEditing : undefined} />

          {isDirector && <CbxCard draftId={view.data.draft.id} isDraft={isOpen} />}

          <Card>
            <CardHeader><CardTitle className="text-base">What the system did</CardTitle><CardDescription>Each step of the calculation, in order.</CardDescription></CardHeader>
            <CardContent>
              <ol className="space-y-2 text-sm" data-testid="chain-log">
                {view.data.draft.chainLog.map(s => (
                  <li key={s.step} className="flex gap-2"><CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-green-600" /><span><span className="font-medium">{s.step}. {s.title}.</span> {s.detail}</span></li>
                ))}
              </ol>
            </CardContent>
          </Card>

          {view.data.draft.skipped.length > 0 && (
            <Card>
              <CardHeader><CardTitle className="text-base">Not on this sheet</CardTitle><CardDescription>These people were left out, and why.</CardDescription></CardHeader>
              <CardContent>
                <ul className="space-y-1 text-sm">
                  {view.data.draft.skipped.map(s => (
                    <li key={s.employeeCode} className="flex flex-wrap items-center gap-2">
                      <span>{s.employeeName} <span className="text-muted-foreground">({s.employeeCode}): {s.reason}</span></span>
                      {isDirector && isOpen && s.removed && s.employeeId !== undefined && (
                        <Button size="sm" variant="outline" disabled={addBack.isPending} onClick={() => { setError(null); addBack.mutate(s.employeeId!); }} data-testid="add-back">Add back</Button>
                      )}
                    </li>
                  ))}
                </ul>
              </CardContent>
            </Card>
          )}
        </>
      )}

      {finalising && current && (
        <FinaliseDialog draftId={current.id} label={monthLabel(month, year)} onClose={() => setFinalising(false)}
          onDone={() => {
            setFinalising(false);
            void client.invalidateQueries({ queryKey: calcKeys.drafts });
            void client.invalidateQueries({ queryKey: calcKeys.draft(current.id) });
          }} />
      )}
      {askDays && <WorkingDaysDialog month={month} year={year} replacing={isOpen} pending={generate.isPending} onConfirm={days => generate.mutate(days)} onClose={() => setAskDays(false)} />}
      {editing && <EmployeePanelDialog key={editing.id} line={editing} role={role} onClose={() => setEditing(null)} onChanged={refreshSheet} />}
      {earning && view.data && chosen.length > 0 && (
        <AddEarningDialog month={view.data.draft.payMonth} year={view.data.draft.payYear} people={chosen} onClose={() => setEarning(false)}
          onDone={() => { setEarning(false); setSelected(new Set()); refreshSheet(); }} />
      )}

      <AlertDialog open={confirmReplace} onOpenChange={setConfirmReplace}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Generate {monthLabel(month, year)} again?</AlertDialogTitle>
            <AlertDialogDescription>The current draft, including every correction made to it, is replaced by a fresh calculation. This cannot be undone.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep the draft</AlertDialogCancel>
            <AlertDialogAction onClick={() => setAskDays(true)}>Replace it</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={confirmDiscard} onOpenChange={setConfirmDiscard}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Discard this draft?</AlertDialogTitle>
            <AlertDialogDescription>The draft for {monthLabel(month, year)} and its corrections are removed from the list. Nothing else changes.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep it</AlertDialogCancel>
            <AlertDialogAction onClick={() => discard.mutate()}>Discard</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
