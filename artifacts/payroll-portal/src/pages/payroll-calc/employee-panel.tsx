import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { TrendingUp, Trash2, UserMinus } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useToast } from '@/hooks/use-toast';
import { calcGet, calcPatch, calcPost, calcPut, calcKeys, errorText, panelKeys, type DraftLine, type EmployeePanel } from './api';
import { AddEarningDialog } from './add-earning-dialog';
import { DEDUCTION_SUGGESTIONS, daysText, editFormOf, monthLabel, monthWords, patchFromForm, rupees, shortDate, type EditForm } from './helpers';
import { IncrementDialog } from './increment-dialog';

function Field({ label, children, hint }: { label: string; children: React.ReactNode; hint?: string }) {
  return <div className="space-y-1.5"><Label>{label}</Label>{children}{hint && <p className="text-xs text-muted-foreground">{hint}</p>}</div>;
}

// ── This month's inputs, and taking the person off the sheet ──────────────────
export function MonthTab({ line, monthText, canEdit, isDirector, onChanged, onClose }: { line: DraftLine; monthText: string; canEdit: boolean; isDirector: boolean; onChanged(): void; onClose(): void }) {
  const { toast } = useToast();
  const [form, setForm] = useState<EditForm>(editFormOf(line));
  const [error, setError] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);
  const [reason, setReason] = useState('');
  const [forward, setForward] = useState(false);
  const grossChanged = Number(form.monthlyGross) !== line.monthlyGross && form.monthlyGross.trim() !== '' && Number.isFinite(Number(form.monthlyGross));
  const set = <K extends keyof EditForm>(key: K, value: EditForm[K]) => setForm(f => ({ ...f, [key]: value }));

  const save = useMutation({
    mutationFn: async () => {
      const built = patchFromForm(form, line);
      if (!built.ok) throw new Error(built.error);
      return calcPatch<{ line: DraftLine; salaryChanged?: boolean }>(`/lines/${line.id}`, grossChanged && forward ? { ...built.patch, scope: 'FORWARD' } : built.patch);
    },
    onSuccess: r => { toast({ title: 'Saved', description: `${line.employeeName}: net pay is now ₹${rupees(r.line.net)}${grossChanged ? (r.salaryChanged ? '. The new salary also applies to later months.' : '. The salary record is unchanged, so this applies to this month only.') : ''}` }); onChanged(); onClose(); },
    onError: e => setError(errorText(e)),
  });
  const remove = useMutation({
    mutationFn: () => calcPost(`/lines/${line.id}/remove`, { reason }),
    onSuccess: () => { toast({ title: `${line.employeeName} is off this month's sheet`, description: 'You can add them back from the list under the sheet.' }); onChanged(); onClose(); },
    onError: e => setError(errorText(e)),
  });
  const field = (id: string, label: string, key: 'monthlyGross' | 'daysPayable' | 'workingDays' | 'lopDays' | 'otherDeductions', hint?: string) => (
    <Field label={label} hint={hint}><Input id={id} inputMode="decimal" value={form[key]} disabled={!canEdit || key === 'workingDays'} onChange={e => set(key, e.target.value)} /></Field>
  );

  return (
    <form className="space-y-4" onSubmit={e => { e.preventDefault(); setError(null); save.mutate(); }}>
      <div className="grid gap-4 sm:grid-cols-2">
        {field('m-gross', 'Monthly CTC (₹)', 'monthlyGross', 'Changing it here changes this month only, unless you choose otherwise below')}
        {field('m-days', 'Days payable', 'daysPayable', 'Out of the standard days')}
        {field('m-working', `Working days in ${monthText}`, 'workingDays', 'Confirmed for everyone when this payroll was generated. To change it, generate the month again. LOP per day = gross ÷ this')}
        {field('m-lop', 'LOP days', 'lopDays', `Absent ${daysText(line.absentDays)} + unpaid leave ${daysText(line.leaveLopDays)}${line.permissionLopDays ? ` + permissions ${daysText(line.permissionLopDays)}` : ''} + lates ${daysText(line.lateLopDays)} (${line.lateCount} lates)`)}
        {field('m-other', 'Other deductions (₹)', 'otherDeductions', 'The total taken off net pay. Named deductions (advance, fine and so on) are on the Deductions tab and are included here')}
      </div>
      <div className="flex flex-wrap gap-6">
        <div className="flex items-center gap-3"><Switch id="m-pf" checked={form.pfApplicable} disabled={!canEdit} onCheckedChange={v => set('pfApplicable', v)} /><Label htmlFor="m-pf">In EPFO (PF applies)</Label></div>
        <div className="flex items-center gap-3"><Switch id="m-esi" checked={form.esiApplicable} disabled={!canEdit} onCheckedChange={v => set('esiApplicable', v)} /><Label htmlFor="m-esi">ESI may apply</Label></div>
        <div className="flex items-center gap-3"><Switch id="m-pwd" checked={form.pwd} disabled={!canEdit} onCheckedChange={v => set('pwd', v)} /><Label htmlFor="m-pwd">Person with a disability</Label></div>
        <div className="flex items-center gap-3"><Switch id="m-esicont" checked={form.esiContinue} disabled={!canEdit} onCheckedChange={v => set('esiContinue', v)} /><Label htmlFor="m-esicont">ESI continuing</Label></div>
      </div>
      {line.absentDates.length > 0 && (
        <div className="rounded-md border border-amber-500/50 p-3 text-sm" data-testid="absent-dates">
          <p className="font-medium">Absent: {line.absentDates.map(shortDate).join(', ')}</p>
          <p className="mt-1 text-xs text-muted-foreground">Working days with no check-in and no full-day leave. If they did come, lower the LOP days above, add a reason, and save.</p>
        </div>
      )}
      <div className="grid gap-2 rounded-md bg-muted/40 p-3 text-sm sm:grid-cols-4" data-testid="breakdown">
        <div><span className="text-xs text-muted-foreground">Basic</span><div className="tabular-nums">{rupees(line.basic)}</div></div>
        <div><span className="text-xs text-muted-foreground">DA</span><div className="tabular-nums">{rupees(line.da)}</div></div>
        <div><span className="text-xs text-muted-foreground">HRA</span><div className="tabular-nums">{rupees(line.hra)}</div></div>
        <div><span className="text-xs text-muted-foreground">Travel allowance</span><div className="tabular-nums">{rupees(line.otherEarnings)}</div></div>
        <div><span className="text-xs text-muted-foreground">Gross (full month)</span><div className="tabular-nums">{rupees(line.gross)}</div></div>
        <div><span className="text-xs text-muted-foreground">Less absence (LOP)</span><div className="tabular-nums">{rupees(line.lop)}</div></div>
        <div><span className="text-xs text-muted-foreground">Earned gross</span><div className="font-medium tabular-nums">{rupees(Math.round((line.gross - line.lop) * 100) / 100)}</div></div>
        <div><span className="text-xs text-muted-foreground">Statutory wages (PF and ESI)</span><div className="tabular-nums">{rupees(line.statWages)}</div></div>
        <div><span className="text-xs text-muted-foreground">PF (employee)</span><div className="tabular-nums">{rupees(line.pfEmployee)}</div></div>
        <div><span className="text-xs text-muted-foreground">ESI (employee)</span><div className="tabular-nums">{rupees(line.esiEmployee)}</div></div>
        <div><span className="text-xs text-muted-foreground">PT</span><div className="tabular-nums">{rupees(line.pt)}</div></div>
        <div><span className="text-xs text-muted-foreground">Employer PF + ESI (inside the CTC)</span><div className="tabular-nums">{rupees(line.pfEmployer)} + {rupees(line.esiEmployer)}</div></div>
        <div className="sm:col-span-4"><span className="text-xs text-muted-foreground">Net pay</span><div className={`text-lg font-semibold tabular-nums ${line.net < 0 ? 'text-destructive' : ''}`}>₹{rupees(line.net)}</div></div>
      </div>
      {canEdit && grossChanged && (
        <div className="space-y-2 rounded-md border border-amber-500/50 p-3" data-testid="gross-scope">
          <p className="text-sm font-medium">The gross is different from the salary record. Where should it apply?</p>
          <label className="flex items-center gap-2 text-sm"><input type="radio" name="gross-scope" checked={!forward} onChange={() => setForward(false)} />Only this month</label>
          {isDirector
            ? <label className="flex items-center gap-2 text-sm"><input type="radio" name="gross-scope" checked={forward} onChange={() => setForward(true)} />This month and all later months (updates the salary record; earlier months keep the old salary)</label>
            : <p className="text-xs text-muted-foreground">Only the Director can change the salary for later months.</p>}
        </div>
      )}
      {canEdit && <Field label="Reason (optional, kept in the audit log)"><Input value={form.reason} onChange={e => set('reason', e.target.value)} maxLength={300} /></Field>}
      {error && <Alert variant="destructive" role="alert"><AlertDescription>{error}</AlertDescription></Alert>}
      {canEdit && <Button type="submit" disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Save and recalculate'}</Button>}

      {canEdit && isDirector && (
        <div className="space-y-2 border-t pt-4">
          {!removing ? (
            <Button type="button" variant="outline" size="sm" onClick={() => setRemoving(true)}><UserMinus className="mr-2 h-4 w-4" />Take off this month&apos;s sheet</Button>
          ) : (
            <div className="space-y-2" data-testid="remove-person">
              <Label htmlFor="remove-reason">Why is {line.employeeName} not paid this month?</Label>
              <Input id="remove-reason" value={reason} onChange={e => setReason(e.target.value)} placeholder="for example on unpaid leave all month" maxLength={200} />
              <p className="text-xs text-muted-foreground">They stay off this month even if you generate it again, and appear under the sheet with an Add back button. Their salary set-up is not touched.</p>
              <div className="flex gap-2">
                <Button type="button" variant="destructive" size="sm" disabled={!reason.trim() || remove.isPending} onClick={() => { setError(null); remove.mutate(); }}>{remove.isPending ? 'Removing…' : 'Take off the sheet'}</Button>
                <Button type="button" variant="ghost" size="sm" onClick={() => setRemoving(false)}>Cancel</Button>
              </div>
            </div>
          )}
        </div>
      )}
    </form>
  );
}

// ── The employee's own details ─────────────────────────────────────────────────
export function DetailsTab({ panel, canEdit, onChanged }: { panel: EmployeePanel; canEdit: boolean; onChanged(): void }) {
  const { toast } = useToast();
  const e = panel.employee;
  const initial = { employeeName: e.name, designation: e.designation ?? '', branch: e.branch ?? '', mobileNumber: e.mobile ?? '', email: e.email ?? '', joiningDate: e.joiningDate ?? '' };
  const [form, setForm] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const changed = (Object.keys(initial) as (keyof typeof initial)[]).filter(k => form[k] !== initial[k]);
  const save = useMutation({
    mutationFn: () => calcPatch(`/lines/${panel.lineId}/employee`, Object.fromEntries(changed.map(k => [k, form[k]]))),
    onSuccess: () => { toast({ title: 'Details saved', description: 'They are saved on the employee record, so Attendance and Leave show them too.' }); onChanged(); },
    onError: err => setError(errorText(err)),
  });
  const input = (key: keyof typeof initial, label: string, props: React.ComponentProps<typeof Input> = {}) => (
    <Field label={label}><Input value={form[key]} disabled={!canEdit} onChange={ev => setForm(f => ({ ...f, [key]: ev.target.value }))} {...props} /></Field>
  );

  return (
    <form className="space-y-4" onSubmit={ev => { ev.preventDefault(); setError(null); save.mutate(); }} data-testid="details-tab">
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Employee code" hint="The code never changes: old payslips and reports use it."><Input value={e.code} disabled readOnly /></Field>
        {input('employeeName', 'Full name')}
        {input('designation', 'Designation')}
        {input('branch', 'Branch')}
        {input('mobileNumber', 'Mobile number', { inputMode: 'tel' })}
        {input('email', 'Email', { inputMode: 'email' })}
        {input('joiningDate', 'Joining date', { type: 'date' })}
        <Field label="Status"><div><Badge variant={e.status === 'ACTIVE' ? 'default' : 'secondary'}>{e.status === 'ACTIVE' ? 'Active' : 'Inactive'}</Badge></div></Field>
        {panel.shift && <Field label="Shift"><Input value={panel.shift} disabled readOnly /></Field>}
        {panel.bank && (
          <Field label="Bank account" hint="Shown masked. Change it in the Bank details tab."><Input value={panel.bank.accountLast4 ? `XXXX${panel.bank.accountLast4}  ${panel.bank.ifsc ?? ''}` : 'Not set'} disabled readOnly /></Field>
        )}
      </div>
      {canEdit && <p className="text-xs text-muted-foreground">These are saved on the shared employee record. A payslip that has already been made keeps what it had. Changing the joining date does not recalculate this sheet.</p>}
      {error && <Alert variant="destructive" role="alert"><AlertDescription>{error}</AlertDescription></Alert>}
      {canEdit && <Button type="submit" disabled={changed.length === 0 || save.isPending}>{save.isPending ? 'Saving…' : 'Save details'}</Button>}
    </form>
  );
}

// ── Salary, history, last working day, increments ─────────────────────────────
export function SalaryTab({ panel, isDirector, onChanged }: { panel: EmployeePanel; isDirector: boolean; onChanged(): void }) {
  const { toast } = useToast();
  const [day, setDay] = useState(panel.salary.lastWorkingDay ?? '');
  const [error, setError] = useState<string | null>(null);
  const [incrementing, setIncrementing] = useState(false);
  useEffect(() => { setDay(panel.salary.lastWorkingDay ?? ''); }, [panel.salary.lastWorkingDay]);
  const stop = useMutation({
    mutationFn: (date: string | null) => calcPut(`/salary/${panel.employee.id}/last-working-day`, { date }),
    onSuccess: (_r, date) => { toast({ title: date ? 'Stop paying set' : 'Paying resumed', description: date ? `Paid up to ${date}. Generate the month again to see it.` : undefined }); onChanged(); },
    onError: e => setError(errorText(e)),
  });
  const s = panel.salary;

  return (
    <div className="space-y-5" data-testid="salary-tab">
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label={`Monthly gross for ${monthLabel(panel.month, panel.year)}`}><div className="text-lg font-semibold tabular-nums">{s.monthlyGross === null ? '—' : `₹${rupees(s.monthlyGross)}`}</div></Field>
        <Field label="PF"><div>{s.pfApplicable === null ? '—' : s.pfApplicable ? 'Applies' : 'Does not apply'}</div></Field>
        <Field label="ESI"><div>{s.esiApplicable === null ? '—' : s.esiApplicable ? 'Applies' : 'Does not apply'}</div></Field>
      </div>

      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-semibold">Salary history</h3>
          {isDirector && <Button type="button" size="sm" variant="outline" onClick={() => setIncrementing(true)} data-testid="add-increment"><TrendingUp className="mr-2 h-4 w-4" />Add increment</Button>}
        </div>
        <ul className="space-y-1 text-sm">
          {s.history.map(h => (
            <li key={h.id} className="flex items-center justify-between rounded-md border px-3 py-2">
              <span>{h.base ? 'Starting salary' : `From ${monthWords(h.effectiveMonth)}`}{h.note ? <span className="ml-2 text-xs text-muted-foreground">{h.note}</span> : null}</span>
              <span className="font-medium tabular-nums">₹{rupees(h.monthlyGross)}</span>
            </li>
          ))}
          {s.history.length === 0 && <li className="text-muted-foreground">No history yet.</li>}
        </ul>
        <p className="text-xs text-muted-foreground">Each month uses the salary that applied in it, so an increment never changes an earlier month.</p>
      </div>

      <div className="space-y-2 border-t pt-4">
        <h3 className="text-sm font-semibold">Leaving</h3>
        <p className="text-xs text-muted-foreground">Someone who leaves is paid up to their last working day, and left off the payroll after that. Their history stays.</p>
        <div className="flex flex-wrap items-end gap-2">
          <div className="space-y-1.5"><Label htmlFor="lwd">Last working day</Label><Input id="lwd" type="date" value={day} disabled={!isDirector} onChange={e => setDay(e.target.value)} className="w-48" /></div>
          {isDirector && <Button type="button" variant="outline" size="sm" disabled={!day || stop.isPending} onClick={() => { setError(null); stop.mutate(day); }}><UserMinus className="mr-2 h-4 w-4" />Stop paying after this day</Button>}
          {isDirector && s.lastWorkingDay && <Button type="button" variant="ghost" size="sm" disabled={stop.isPending} onClick={() => { setError(null); stop.mutate(null); }}>Keep paying</Button>}
        </div>
        {error && <p className="text-xs text-destructive">{error}</p>}
      </div>
      {incrementing && <IncrementDialog people={[{ employeeId: panel.employee.id, name: panel.employee.name }]} arrearsDefault={{ month: panel.month, year: panel.year }}
        onClose={() => setIncrementing(false)} onDone={() => { setIncrementing(false); onChanged(); }} />}
    </div>
  );
}

// ── This month's named deductions ─────────────────────────────────────────────
export function DeductionsTab({ panel, line, isDirector, canEdit, onChanged }: { panel: EmployeePanel; line: DraftLine; isDirector: boolean; canEdit: boolean; onChanged(): void }) {
  const { toast } = useToast();
  const client = useQueryClient();
  const [label, setLabel] = useState('');
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [amounts, setAmounts] = useState<Record<number, string>>({});
  const [error, setError] = useState<string | null>(null);
  const refresh = () => { void client.invalidateQueries({ queryKey: panelKeys.panel(panel.lineId) }); onChanged(); };
  const add = useMutation({
    mutationFn: () => {
      const n = Number(amount);
      if (!label.trim()) throw new Error('Give the deduction a name, for example Salary advance');
      if (!Number.isFinite(n) || n <= 0) throw new Error('The amount must be more than 0');
      return calcPost<{ replaced: boolean }>('/deductions', { lineId: panel.lineId, label, amount: n, note: note.trim() || null });
    },
    onSuccess: r => { toast({ title: r.replaced ? `${label} was changed` : `${label} added` }); setLabel(''); setAmount(''); setNote(''); setError(null); refresh(); },
    onError: e => setError(errorText(e)),
  });
  const change = useMutation({
    mutationFn: (v: { id: number; amount: number }) => calcPut(`/deductions/${v.id}`, { amount: v.amount }),
    onSuccess: () => { toast({ title: 'Deduction changed' }); setError(null); refresh(); }, onError: e => setError(errorText(e)),
  });
  const remove = useMutation({
    mutationFn: (id: number) => fetch(`/api/payroll-calc/deductions/${id}`, { method: 'DELETE', credentials: 'include' }).then(async r => { if (!r.ok) throw new Error(((await r.json().catch(() => null)) as { error?: string } | null)?.error ?? 'Could not remove it'); }),
    onSuccess: () => { toast({ title: 'Deduction removed' }); setError(null); refresh(); }, onError: e => setError(errorText(e)),
  });
  const named = panel.deductions.reduce((a, d) => a + d.amount, 0);
  const notNamed = Math.round((line.otherDeductions - named) * 100) / 100;
  const editable = isDirector && canEdit;

  return (
    <div className="space-y-4" data-testid="deductions-tab">
      <p className="text-sm text-muted-foreground">Salary advance, fine, loan recovery and so on for {monthLabel(panel.month, panel.year)}. They add up into this person&apos;s &quot;Other deductions&quot;, which lowers the net pay. When the month is finalised, the wage slip lists each one by name.</p>
      {panel.deductions.length === 0 ? <p className="text-sm">No named deductions this month.</p> : (
        <ul className="space-y-2">
          {panel.deductions.map(d => (
            <li key={d.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-2 text-sm">
              <span><span className="font-medium">{d.label}</span>{d.note && <span className="block text-xs text-muted-foreground">{d.note}</span>}</span>
              <span className="flex items-center gap-2">
                {editable ? (
                  <>
                    <Input aria-label={`Amount of ${d.label}`} className="h-8 w-28" inputMode="decimal" value={amounts[d.id] ?? String(d.amount)} onChange={ev => setAmounts(a => ({ ...a, [d.id]: ev.target.value }))} />
                    <Button type="button" size="sm" variant="outline" disabled={change.isPending || Number(amounts[d.id] ?? d.amount) === d.amount}
                      onClick={() => { setError(null); const n = Number(amounts[d.id]); if (!Number.isFinite(n) || n <= 0) { setError('The amount must be more than 0'); return; } change.mutate({ id: d.id, amount: n }); }}>Save</Button>
                    <Button type="button" size="icon" variant="ghost" aria-label={`Remove ${d.label}`} disabled={remove.isPending} onClick={() => { setError(null); remove.mutate(d.id); }}><Trash2 className="h-4 w-4" /></Button>
                  </>
                ) : <span className="font-medium tabular-nums">₹{rupees(d.amount)}</span>}
              </span>
            </li>
          ))}
        </ul>
      )}
      <p className="text-sm" data-testid="deductions-total">
        Other deductions in all: <span className="font-semibold">₹{rupees(line.otherDeductions)}</span>
        {notNamed > 0 && <span className="text-muted-foreground"> (₹{rupees(notNamed)} of it has no name, typed in on the This month tab)</span>}
      </p>
      {error && <p className="text-xs text-destructive">{error}</p>}
      {editable && (
        <form className="space-y-3 rounded-md border p-3" onSubmit={e => { e.preventDefault(); setError(null); add.mutate(); }}>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Name of the deduction">
              <Input id="ded-label" list="ded-suggestions" value={label} onChange={e => setLabel(e.target.value)} maxLength={40} autoComplete="off" placeholder="for example Salary advance" />
              <datalist id="ded-suggestions">{DEDUCTION_SUGGESTIONS.map(s => <option key={s} value={s} />)}</datalist>
            </Field>
            <Field label="Amount (₹)"><Input id="ded-amount" inputMode="decimal" value={amount} onChange={e => setAmount(e.target.value)} /></Field>
          </div>
          <Field label="Note (optional)"><Input id="ded-note" value={note} onChange={e => setNote(e.target.value)} maxLength={200} /></Field>
          <Button type="submit" size="sm" disabled={add.isPending} data-testid="add-deduction">{add.isPending ? 'Adding…' : 'Add deduction'}</Button>
          <p className="text-xs text-muted-foreground">A deduction with the same name this month is replaced.</p>
        </form>
      )}
    </div>
  );
}

// ── This month's extra earnings ───────────────────────────────────────────────
export function EarningsTab({ panel, line, isDirector, canEdit, onChanged }: { panel: EmployeePanel; line: DraftLine; isDirector: boolean; canEdit: boolean; onChanged(): void }) {
  const { toast } = useToast();
  const client = useQueryClient();
  const [adding, setAdding] = useState(false);
  const [amounts, setAmounts] = useState<Record<number, string>>({});
  const [error, setError] = useState<string | null>(null);
  const refresh = () => { void client.invalidateQueries({ queryKey: panelKeys.panel(panel.lineId) }); onChanged(); };
  const change = useMutation({
    mutationFn: (v: { id: number; amount: number }) => calcPut(`/extras/${v.id}`, { amount: v.amount }),
    onSuccess: () => { toast({ title: 'Earning changed' }); refresh(); }, onError: e => setError(errorText(e)),
  });
  const remove = useMutation({
    mutationFn: (id: number) => fetch(`/api/payroll-calc/extras/${id}`, { method: 'DELETE', credentials: 'include' }).then(async r => { if (!r.ok) throw new Error(((await r.json().catch(() => null)) as { error?: string } | null)?.error ?? 'Could not remove it'); }),
    onSuccess: () => { toast({ title: 'Earning removed' }); refresh(); }, onError: e => setError(errorText(e)),
  });
  const total = panel.extras.reduce((a, e) => a + e.amount, 0);

  return (
    <div className="space-y-4" data-testid="earnings-tab">
      <p className="text-sm text-muted-foreground">Bonus, incentive, arrears and so on for {monthLabel(panel.month, panel.year)}. They are paid on top of the net pay and shown on the payslip as &quot;added after net pay&quot;.</p>
      {panel.extras.length === 0 ? <p className="text-sm">No extra earnings this month.</p> : (
        <ul className="space-y-2">
          {panel.extras.map(e => (
            <li key={e.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-2 text-sm">
              <span><span className="font-medium">{e.label}</span>{e.note && <span className="block text-xs text-muted-foreground">{e.note}</span>}</span>
              <span className="flex items-center gap-2">
                {isDirector && canEdit ? (
                  <>
                    <Input aria-label={`Amount of ${e.label}`} className="h-8 w-28" inputMode="decimal" value={amounts[e.id] ?? String(e.amount)} onChange={ev => setAmounts(a => ({ ...a, [e.id]: ev.target.value }))} />
                    <Button type="button" size="sm" variant="outline" disabled={change.isPending || Number(amounts[e.id] ?? e.amount) === e.amount}
                      onClick={() => { setError(null); const n = Number(amounts[e.id]); if (!Number.isFinite(n) || n <= 0) { setError('The amount must be more than 0'); return; } change.mutate({ id: e.id, amount: n }); }}>Save</Button>
                    <Button type="button" size="icon" variant="ghost" aria-label={`Remove ${e.label}`} disabled={remove.isPending} onClick={() => { setError(null); remove.mutate(e.id); }}><Trash2 className="h-4 w-4" /></Button>
                  </>
                ) : <span className="font-medium tabular-nums">₹{rupees(e.amount)}</span>}
              </span>
            </li>
          ))}
        </ul>
      )}
      {panel.extras.length > 0 && (
        <p className="text-sm">Net pay ₹{rupees(line.net)} + earnings ₹{rupees(total)} = <span className="font-semibold">₹{rupees(Math.round((line.net + total) * 100) / 100)} to pay</span></p>
      )}
      {error && <p className="text-xs text-destructive">{error}</p>}
      {isDirector && canEdit && <Button type="button" variant="outline" size="sm" onClick={() => setAdding(true)} data-testid="add-earning-person">Add an earning</Button>}
      {adding && <AddEarningDialog month={panel.month} year={panel.year} people={[line]} onClose={() => setAdding(false)} onDone={() => { setAdding(false); refresh(); }} />}
    </div>
  );
}

/** The pencil on the payroll sheet: everything about one person, in one place. */
export function EmployeePanelDialog({ line, role, onClose, onChanged }: { line: DraftLine; role: 'DIRECTOR' | 'ADMIN'; onClose(): void; onChanged(): void }) {
  const client = useQueryClient();
  const panel = useQuery({ queryKey: panelKeys.panel(line.id), retry: false, queryFn: () => calcGet<EmployeePanel>(`/lines/${line.id}/employee`) });
  const isDirector = role === 'DIRECTOR';
  const open = panel.data?.draftStatus === 'DRAFT';
  const changed = () => { void client.invalidateQueries({ queryKey: panelKeys.panel(line.id) }); void client.invalidateQueries({ queryKey: calcKeys.salary }); onChanged(); };

  return (
    <Dialog open onOpenChange={o => { if (!o) onClose(); }}>
      <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{line.employeeName}</DialogTitle>
          <DialogDescription>{line.employeeCode}{line.branch ? ` · ${line.branch}` : ''}. {open === false ? 'This sheet is finalised, so nothing can be changed.' : 'Change an input and every amount is worked out again.'}</DialogDescription>
        </DialogHeader>
        {panel.isLoading && <Skeleton className="h-64 w-full" />}
        {panel.isError && <Alert variant="destructive"><AlertDescription>{errorText(panel.error)}</AlertDescription></Alert>}
        {panel.data && (
          <Tabs defaultValue="month">
            <TabsList className="flex-wrap">
              <TabsTrigger value="month">This month</TabsTrigger>
              <TabsTrigger value="details">Details</TabsTrigger>
              <TabsTrigger value="salary">Salary</TabsTrigger>
              <TabsTrigger value="earnings">Extra earnings{panel.data.extras.length > 0 ? ` (${panel.data.extras.length})` : ''}</TabsTrigger>
              <TabsTrigger value="deductions">Deductions{panel.data.deductions.length > 0 ? ` (${panel.data.deductions.length})` : ''}</TabsTrigger>
            </TabsList>
            <TabsContent value="month" className="pt-4"><MonthTab line={line} monthText={monthLabel(panel.data.month, panel.data.year)} canEdit={open} isDirector={isDirector} onChanged={changed} onClose={onClose} /></TabsContent>
            <TabsContent value="details" className="pt-4"><DetailsTab panel={panel.data} canEdit={open && isDirector} onChanged={changed} /></TabsContent>
            <TabsContent value="salary" className="pt-4"><SalaryTab panel={panel.data} isDirector={isDirector} onChanged={changed} /></TabsContent>
            <TabsContent value="earnings" className="pt-4"><EarningsTab panel={panel.data} line={line} isDirector={isDirector} canEdit={open} onChanged={changed} /></TabsContent>
            <TabsContent value="deductions" className="pt-4"><DeductionsTab panel={panel.data} line={line} isDirector={isDirector} canEdit={open} onChanged={changed} /></TabsContent>
          </Tabs>
        )}
        <DialogFooter><Button variant="outline" onClick={onClose}>Close</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
