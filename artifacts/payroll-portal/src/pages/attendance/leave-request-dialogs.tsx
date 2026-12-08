import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Textarea } from '@/components/ui/textarea';
import { useToast } from '@/hooks/use-toast';
import { adminGet, adminPost, ApiError, type EmployeeRow } from './api';
import { useLeaveTypes } from './leave-policy-api';
import { requestKeys, useRequestDetail, type DayMode, type FullDates, type LeaveRequest, type Preview } from './leave-requests-api';
import { cancelNeedsReason, DAY_MODE_LABELS, missingForCheck, requestDates } from './request-helpers';
import { errorText, useRefresh } from './use-attendance';

export type DecisionMode = 'approve' | 'reject' | 'cancel';

/** The button says how many days will become paid. */
export const convertLabel = (days: number): string => `Convert ${days} ${days === 1 ? 'day' : 'days'} to paid leave`;

/** Shows the figures before and after, then turns days without pay into paid days. */
export function RecalculateDialog({ request, onClose }: { request: LeaveRequest; onClose(): void }) {
  const { toast } = useToast();
  const refresh = useRefresh();
  const plan = request.recalculation;
  const run = useMutation({
    mutationFn: () => adminPost<{ paidDays: number; lopDays: number }>(`/leave/requests/${request.id}/recalculate`, {}),
    onSuccess: r => { refresh(requestKeys.all); toast({ title: 'Changed to paid leave', description: `${request.employeeName}: ${r.paidDays} paid, ${r.lopDays} without pay` }); onClose(); },
  });
  if (!plan?.possible) return null;
  return (
    <Dialog open onOpenChange={o => { if (!o) onClose(); }}>
      <DialogContent data-testid="recalculate-dialog">
        <DialogHeader>
          <DialogTitle>{`${convertLabel(plan.extraDays)}?`}</DialogTitle>
          <DialogDescription>{`${request.employeeName} · ${request.leaveTypeName} · ${requestDates(request)}`}</DialogDescription>
        </DialogHeader>
        <table className="w-full text-sm">
          <thead><tr className="text-left text-muted-foreground"><th className="py-1 font-medium" /><th className="font-medium">Now</th><th className="font-medium">After</th></tr></thead>
          <tbody>
            <tr className="border-t"><td className="py-1">Paid days</td><td>{request.paidDays}</td><td className="font-semibold">{plan.paidDays}</td></tr>
            <tr className="border-t"><td className="py-1">Days without pay</td><td>{request.lopDays}</td><td className="font-semibold">{plan.lopDays}</td></tr>
            <tr className="border-t"><td className="py-1">{`${request.leaveTypeName} balance`}</td><td>{plan.balance}</td><td className="font-semibold">{plan.balanceAfter}</td></tr>
          </tbody>
        </table>
        <p className="text-xs text-muted-foreground">The leave type and dates stay the same, and the employee is told on WhatsApp. Only days credited by the month of the leave are used. If you have already made that month&apos;s payroll sheet, generate it again.</p>
        {run.isError && <Alert variant="destructive" role="alert"><AlertDescription>{errorText(run.error)}</AlertDescription></Alert>}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>Keep as it is</Button>
          <Button type="button" disabled={run.isPending} onClick={() => run.mutate()}>{run.isPending ? 'Saving…' : convertLabel(plan.extraDays)}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function DecisionDialog({ request, mode, onClose }: { request: LeaveRequest; mode: DecisionMode; onClose(): void }) {
  const { toast } = useToast();
  const refresh = useRefresh();
  const detail = useRequestDetail(mode === 'approve' ? request.id : null);
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const reasonRequired = mode === 'reject' || (mode === 'cancel' && cancelNeedsReason(request));

  const run = useMutation({
    mutationFn: () => adminPost<{ message: string }>(`/leave/requests/${request.id}/${mode}`, mode === 'approve' ? {} : { reason }),
    onSuccess: r => {
      refresh(requestKeys.all);
      toast({ title: mode === 'approve' ? 'Leave approved' : mode === 'reject' ? 'Leave not approved' : 'Leave cancelled', description: r.message });
      onClose();
    },
    onError: e => setError(errorText(e)),
  });

  const approval = detail.data?.ifApproved ?? null;
  const blocked = mode === 'approve' && approval !== null && !approval.ok;

  return (
    <Dialog open onOpenChange={o => { if (!o) onClose(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {mode === 'approve' ? 'Approve' : mode === 'reject' ? 'Do not approve' : 'Cancel'} {request.leaveTypeName} for {request.employeeName}?
          </DialogTitle>
          <DialogDescription>
            {requestDates(request)} · {request.campusName} · {request.academicYearLabel}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3 text-sm">
          <p><span className="text-muted-foreground">Reason given:</span> {request.reason}</p>

          {mode === 'approve' && (detail.isLoading ? <Skeleton className="h-16 w-full" /> : approval && (approval.ok ? (
            <div className="rounded-md border p-3">
              <p className="font-medium">If you approve now</p>
              <p>{request.totalDays} day{request.totalDays === 1 ? '' : 's'}: <strong>{approval.paidDays} paid</strong>
                {approval.lopDays > 0 && <>, <strong className="text-destructive">{approval.lopDays} without pay (loss of pay)</strong></>}.</p>
              {approval.paidFrom && <p>{`Available paid leave is used first, so it will be saved as ${approval.paidFrom.name}.`}</p>}
              <p className="text-xs text-muted-foreground">
                {approval.paidFrom ? `${approval.paidFrom.name} balance` : 'Balance'} now {approval.balance} day{approval.balance === 1 ? '' : 's'}; it will be {Math.max(approval.balance - approval.paidDays, 0)} after approval.
                The split is fixed at the moment you approve.
                {approval.usable !== undefined && approval.usable < approval.balance ? ` Only ${Math.max(approval.usable, 0)} of these days were credited by the month of this leave.` : ''}
              </p>
            </div>
          ) : (
            <Alert variant="destructive"><AlertDescription>{approval.message} You can reject the request instead.</AlertDescription></Alert>
          )))}

          {mode === 'cancel' && request.status === 'APPROVED' && (
            <Alert><AlertDescription>This leave is already approved. Cancelling gives the {request.paidDays} paid day{request.paidDays === 1 ? '' : 's'} back to the balance and frees the campus place.</AlertDescription></Alert>
          )}

          {mode !== 'approve' && (
            <div className="space-y-1.5">
              <Label htmlFor="decision-reason">{mode === 'reject' ? 'Reason (the employee will see this)' : reasonRequired ? 'Reason for cancelling' : 'Reason (optional)'}</Label>
              <Textarea id="decision-reason" rows={3} maxLength={500} value={reason} onChange={e => setReason(e.target.value)} />
            </div>
          )}
          {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Back</Button>
          <Button
            variant={mode === 'approve' ? 'default' : 'destructive'}
            disabled={run.isPending || blocked || (mode === 'approve' && detail.isLoading) || (reasonRequired && reason.trim() === '')}
            onClick={() => { setError(null); run.mutate(); }}
          >
            {run.isPending ? 'Saving…' : mode === 'approve' ? 'Approve' : mode === 'reject' ? 'Do not approve' : 'Cancel the leave'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** The warning for dates that are already full. Only the Director gets the tick box. */
export function OverLimitBox({ info, isDirector, allow, why, onAllow, onWhy }: {
  info: FullDates; isDirector: boolean; allow: boolean; why: string; onAllow(v: boolean): void; onWhy(v: string): void;
}) {
  if (info.full.length === 0) return null;
  return (
    <div className="space-y-2 rounded-md border border-amber-500/60 bg-amber-500/10 p-3 text-sm" data-testid="over-limit">
      {info.full.map(day => (
        <div key={`${day.date}:${day.campusName}`}>
          <p className="font-medium text-amber-600 dark:text-amber-400">{`${requestDates({ startDate: day.date, endDate: day.date, dayMode: 'FULL' })} already has ${day.people.length} ${day.people.length === 1 ? 'person' : 'people'} on leave at ${day.campusName} (limit ${info.cap})`}</p>
          <p className="text-muted-foreground">{day.people.map(x => `${x.name} (${x.status === 'APPROVED' ? 'approved' : 'pending'})`).join(', ')}</p>
        </div>
      ))}
      {isDirector ? (
        <>
          <label className="flex items-center gap-2 font-medium">
            <input type="checkbox" className="h-4 w-4" checked={allow} onChange={e => onAllow(e.target.checked)} />
            Allow over the limit
          </label>
          {allow && (
            <div className="space-y-1.5">
              <Label htmlFor="entry-over-why">Why is this allowed?</Label>
              <Input id="entry-over-why" maxLength={500} value={why} onChange={e => onWhy(e.target.value)} />
            </div>
          )}
        </>
      ) : <p className="text-muted-foreground">Only the Director can allow leave over the limit.</p>}
    </div>
  );
}

/** Enter leave for an employee, for example a past date. It still waits for the Director's decision. */
export function EntryDialog({ isDirector, onClose }: { isDirector: boolean; onClose(): void }) {
  const { toast } = useToast();
  const refresh = useRefresh();
  const types = useLeaveTypes();
  const activeTypes = (types.data ?? []).filter(t => t.isActive);
  const [search, setSearch] = useState('');
  const [employee, setEmployee] = useState<EmployeeRow | null>(null);
  const [form, setForm] = useState({ leaveTypeId: '', startDate: '', endDate: '', dayMode: 'FULL' as DayMode, reason: '' });
  const [preview, setPreview] = useState<Preview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [key, setKey] = useState(() => crypto.randomUUID());   // one key per attempt, so a double click saves once
  const [allow, setAllow] = useState(false);
  const [why, setWhy] = useState('');

  const matches = useQuery({
    queryKey: ['leave', 'entry-employees', search],
    queryFn: async () => (await adminGet<{ employees: EmployeeRow[] }>(`/employees?status=ACTIVE&limit=6&search=${encodeURIComponent(search.trim())}`)).employees,
    enabled: employee === null && search.trim().length >= 2,
    retry: false,
  });

  const body = () => ({
    employeeId: employee?.id, leaveTypeId: Number(form.leaveTypeId), startDate: form.startDate,
    endDate: form.endDate || form.startDate, dayMode: form.dayMode,
  });
  const ready = employee !== null && form.leaveTypeId !== '' && form.startDate !== '';
  const missing = missingForCheck(employee !== null, form.leaveTypeId !== '', form.startDate !== '');
  const changed = (patch: Partial<typeof form>) => { setForm(f => ({ ...f, ...patch })); setPreview(null); setError(null); setAllow(false); };

  // Looked up as soon as the days are chosen, so the warning shows before anything is saved.
  const full = useQuery({
    queryKey: ['leave', 'entry-full', employee?.id, form.leaveTypeId, form.startDate, form.endDate, form.dayMode],
    queryFn: () => adminPost<FullDates>('/leave/requests/full-dates', body()),
    enabled: ready,
    retry: false,
  });
  const over = isDirector && allow && (full.data?.full.length ?? 0) > 0;

  const check = useMutation({
    mutationFn: () => adminPost<Preview>('/leave/requests/preview', body()),
    onSuccess: r => { setPreview(r); setError(null); },
    onError: e => { setPreview(null); setError(errorText(e)); },
  });
  const save = useMutation({
    mutationFn: () => adminPost('/leave/requests', { ...body(), reason: form.reason, idempotencyKey: key, ...(over ? { overLimit: true, overLimitReason: why } : {}) }),
    onSuccess: () => {
      refresh(requestKeys.all);
      toast({ title: 'Leave entered', description: `${employee?.employeeName}: waiting for the Director's decision.` });
      onClose();
    },
    onError: e => {
      setError(errorText(e));
      // A declined request keeps its key, so the next attempt needs a new one.
      if (e instanceof ApiError && e.status === 409) { setKey(crypto.randomUUID()); refresh(requestKeys.all); void full.refetch(); }
    },
  });

  return (
    <Dialog open onOpenChange={o => { if (!o) onClose(); }}>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Enter leave for an employee</DialogTitle>
          <DialogDescription>Use this for leave the employee could not request themselves, such as a past date. The Director still has to approve it.</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="entry-employee">Employee</Label>
            {employee ? (
              <div className="flex items-center justify-between rounded-md border px-3 py-2 text-sm">
                <span>{employee.employeeName} <span className="text-muted-foreground">({employee.employeeCode})</span></span>
                <Button size="sm" variant="ghost" onClick={() => { setEmployee(null); setPreview(null); setAllow(false); }}>Change</Button>
              </div>
            ) : (
              <>
                <Input id="entry-employee" placeholder="Type a name or code" value={search} onChange={e => setSearch(e.target.value)} />
                {(matches.data ?? []).length > 0 && (
                  <ul className="rounded-md border">
                    {matches.data!.map(e => (
                      <li key={e.id}>
                        <button type="button" className="w-full px-3 py-2 text-left text-sm hover:bg-muted" onClick={() => { setEmployee(e); setSearch(''); setPreview(null); }}>
                          {e.employeeName} <span className="text-muted-foreground">({e.employeeCode})</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                {matches.data && matches.data.length === 0 && <p className="text-xs text-muted-foreground">No active employee matches.</p>}
              </>
            )}
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="entry-type">Leave type</Label>
            <Select value={form.leaveTypeId} onValueChange={v => changed({ leaveTypeId: v })}>
              <SelectTrigger id="entry-type"><SelectValue placeholder="Choose a leave type" /></SelectTrigger>
              <SelectContent>{activeTypes.map(t => <SelectItem key={t.id} value={String(t.id)}>{t.name}</SelectItem>)}</SelectContent>
            </Select>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="entry-start">First day</Label>
              <Input id="entry-start" type="date" value={form.startDate} onChange={e => changed({ startDate: e.target.value })} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="entry-end">Last day (empty = one day)</Label>
              <Input id="entry-end" type="date" min={form.startDate} value={form.endDate} onChange={e => changed({ endDate: e.target.value })} />
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="entry-mode">Day</Label>
            <Select value={form.dayMode} onValueChange={v => changed({ dayMode: v as DayMode })}>
              <SelectTrigger id="entry-mode"><SelectValue /></SelectTrigger>
              <SelectContent>{(Object.keys(DAY_MODE_LABELS) as DayMode[]).map(m => <SelectItem key={m} value={m}>{DAY_MODE_LABELS[m]}</SelectItem>)}</SelectContent>
            </Select>
            {form.dayMode !== 'FULL' && <p className="text-xs text-muted-foreground">A half-day is for a single date.</p>}
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="entry-reason">Reason</Label>
            <Textarea id="entry-reason" rows={2} maxLength={500} value={form.reason} onChange={e => { setForm(f => ({ ...f, reason: e.target.value })); setError(null); }} />
          </div>

          {preview && (
            <Alert>
              <AlertDescription>
                <strong>{preview.plan.totalDays} day{preview.plan.totalDays === 1 ? '' : 's'}</strong> of {preview.leaveType} in {preview.yearLabel}:{' '}
                {preview.plan.paidDays} paid{preview.plan.lopDays > 0 ? `, ${preview.plan.lopDays} without pay` : ''}.
                {' '}Holidays and weekly offs are not counted. Balance available: {preview.availableBalance}.
              </AlertDescription>
            </Alert>
          )}
          {ready && full.data && <OverLimitBox info={full.data} isDirector={isDirector} allow={allow} why={why} onAllow={setAllow} onWhy={setWhy} />}
          {error && <Alert variant="destructive"><AlertDescription className="whitespace-pre-line">{error}</AlertDescription></Alert>}
        </div>
        {!ready && <p className="text-sm text-muted-foreground" data-testid="check-hint">To check the days, choose {missing}.</p>}
        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button variant="secondary" disabled={!ready || check.isPending} onClick={() => check.mutate()}>{check.isPending ? 'Checking…' : 'Check the days'}</Button>
          <Button disabled={!ready || form.reason.trim() === '' || (over && why.trim() === '') || save.isPending} onClick={() => { setError(null); save.mutate(); }}>{save.isPending ? 'Saving…' : 'Enter leave'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

