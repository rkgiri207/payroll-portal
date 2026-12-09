import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { PageHeader } from '@/components/page-header';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Textarea } from '@/components/ui/textarea';
import { useToast } from '@/hooks/use-toast';
import { adminGet, adminPost, todayIst, type EmployeeRow } from './api';
import { byPerson, dayLabel, daysWord, entryText, markButtonText, type BulkPlan } from './bulk-helpers';
import { AccessMessage } from './setup';
import { errorText, useCampuses, useMe, useRefresh } from './use-attendance';

type ScopeKind = 'EMPLOYEE' | 'CAMPUS' | 'ALL';
type Mode = 'SHIFT' | 'IN_ONLY';

const radio = 'flex min-h-11 cursor-pointer items-center gap-3 rounded-md border px-3 text-sm';

/** The plan, day by day for one person, or one line a person for a group. */
export function PlanView({ plan, single }: { plan: BulkPlan; single: boolean }) {
  if (single) {
    return (
      <Table data-testid="plan-days">
        <TableHeader><TableRow><TableHead>Date</TableHead><TableHead>What happens</TableHead></TableRow></TableHeader>
        <TableBody>
          {plan.entries.map(e => (
            <TableRow key={`${e.employeeId}:${e.date}`}>
              <TableCell className="font-medium">{dayLabel(e.date)}</TableCell>
              <TableCell><Badge variant={e.action === 'MARK' ? 'success' : 'outline'}>{entryText(e)}</Badge></TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    );
  }
  return (
    <Table data-testid="plan-people">
      <TableHeader><TableRow><TableHead>Employee</TableHead><TableHead>Days marked</TableHead><TableHead>Skipped</TableHead></TableRow></TableHeader>
      <TableBody>
        {byPerson(plan.entries).map(p => (
          <TableRow key={p.employeeId}>
            <TableCell className="font-medium">{p.name} <span className="font-normal text-muted-foreground">({p.code})</span></TableCell>
            <TableCell>{p.marked}</TableCell>
            <TableCell className="text-muted-foreground">{p.skipped === 0 ? '0' : `${p.skipped}: ${p.reasons.join('; ')}`}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

export default function BulkPresentPage() {
  const me = useMe();
  const campuses = useCampuses();
  const { toast } = useToast();
  const refresh = useRefresh();
  const today = todayIst();
  const [kind, setKind] = useState<ScopeKind>('EMPLOYEE');
  const [employee, setEmployee] = useState<EmployeeRow | null>(null);
  const [search, setSearch] = useState('');
  const [campusId, setCampusId] = useState('');
  const [from, setFrom] = useState(`${today.slice(0, 8)}01`);
  const [to, setTo] = useState(today);
  const [mode, setMode] = useState<Mode>('SHIFT');
  const [reason, setReason] = useState('');
  const [plan, setPlan] = useState<BulkPlan | null>(null);
  const [sure, setSure] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const matches = useQuery({
    queryKey: ['attendance', 'bulk-employees', search],
    queryFn: async () => (await adminGet<{ employees: EmployeeRow[] }>(`/employees?status=ACTIVE&limit=6&search=${encodeURIComponent(search.trim())}`)).employees,
    enabled: kind === 'EMPLOYEE' && employee === null && search.trim().length >= 2,
    retry: false,
  });

  const scope = () => kind === 'EMPLOYEE' ? { kind, employeeId: employee?.id } : kind === 'CAMPUS' ? { kind, campusId: Number(campusId) } : { kind };
  const ready = from !== '' && to !== '' && (kind === 'ALL' || (kind === 'EMPLOYEE' ? employee !== null : campusId !== ''));
  const changed = () => { setPlan(null); setSure(false); setError(null); setDone(null); };

  const check = useMutation({
    mutationFn: () => adminPost<BulkPlan & { ok: true }>('/bulk-present/preview', { scope: scope(), from, to, mode, reason }),
    onSuccess: r => { setPlan(r); setSure(false); setError(null); },
    onError: e => { setPlan(null); setError(errorText(e)); },
  });
  const save = useMutation({
    mutationFn: () => adminPost<{ marked: number; skipped: number; people: number }>('/bulk-present', { scope: scope(), from, to, mode, reason }),
    onSuccess: r => {
      refresh(['attendance'] as const);
      const text = `${daysWord(r.marked)} marked present for ${r.people} ${r.people === 1 ? 'person' : 'people'}. ${r.skipped} skipped.`;
      toast({ title: 'Attendance marked', description: text });
      setDone(text); setPlan(null); setSure(false); setReason('');
    },
    onError: e => setError(errorText(e)),
  });

  if (me.isLoading) return <Skeleton className="h-64 w-full" />;
  if (me.isError) return <AccessMessage error={me.error} />;
  if (me.data?.role !== 'DIRECTOR') return <Alert><AlertDescription>Only the Director can mark attendance for several days.</AlertDescription></Alert>;

  return (
    <div className="space-y-4">
      <PageHeader title="Mark all days present" subtitle="For days attendance could not be recorded, such as a phone problem. Only the Director can use this." trail={[{ label: 'Attendance' }, { label: 'Mark all days present' }]} />
      {done && <Alert data-testid="bulk-done"><AlertDescription>{done}</AlertDescription></Alert>}
      <Card>
        <CardContent className="space-y-4 pt-4">
          <div className="space-y-2">
            <Label>Who</Label>
            {([['EMPLOYEE', 'One employee'], ['CAMPUS', 'Everyone at one campus'], ['ALL', 'All active employees']] as const).map(([k, text]) => (
              <label key={k} className={`${radio} ${kind === k ? 'border-primary bg-primary/10' : ''}`}>
                <input type="radio" name="who" checked={kind === k} onChange={() => { setKind(k); changed(); }} />{text}
              </label>
            ))}
          </div>

          {kind === 'EMPLOYEE' && (
            <div className="space-y-1.5">
              <Label htmlFor="bulk-employee">Employee</Label>
              {employee ? (
                <div className="flex items-center justify-between rounded-md border px-3 py-2 text-sm">
                  <span>{employee.employeeName} <span className="text-muted-foreground">({employee.employeeCode})</span></span>
                  <Button size="sm" variant="ghost" onClick={() => { setEmployee(null); changed(); }}>Change</Button>
                </div>
              ) : (
                <>
                  <Input id="bulk-employee" placeholder="Type a name or code" value={search} onChange={e => setSearch(e.target.value)} />
                  {(matches.data ?? []).length > 0 && (
                    <ul className="rounded-md border">
                      {matches.data!.map(e => (
                        <li key={e.id}><button type="button" className="w-full px-3 py-2 text-left text-sm hover:bg-muted" onClick={() => { setEmployee(e); setSearch(''); changed(); }}>{e.employeeName} <span className="text-muted-foreground">({e.employeeCode})</span></button></li>
                      ))}
                    </ul>
                  )}
                </>
              )}
            </div>
          )}
          {kind === 'CAMPUS' && (
            <div className="space-y-1.5">
              <Label htmlFor="bulk-campus">Campus</Label>
              <select id="bulk-campus" value={campusId} onChange={e => { setCampusId(e.target.value); changed(); }} className="h-10 w-full rounded-md border bg-background px-2 text-sm">
                <option value="">Choose a campus…</option>
                {(campuses.data ?? []).filter(c => c.isActive).map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </div>
          )}

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5"><Label htmlFor="bulk-from">From</Label><Input id="bulk-from" type="date" max={today} value={from} onChange={e => { setFrom(e.target.value); changed(); }} /></div>
            <div className="space-y-1.5"><Label htmlFor="bulk-to">To</Label><Input id="bulk-to" type="date" min={from} max={today} value={to} onChange={e => { setTo(e.target.value); changed(); }} /></div>
          </div>

          <div className="space-y-2">
            <Label>Times</Label>
            <label className={`${radio} ${mode === 'SHIFT' ? 'border-primary bg-primary/10' : ''}`}><input type="radio" name="times" checked={mode === 'SHIFT'} onChange={() => { setMode('SHIFT'); changed(); }} />Shift times (in at login time, out at logout time)</label>
            <label className={`${radio} ${mode === 'IN_ONLY' ? 'border-primary bg-primary/10' : ''}`}><input type="radio" name="times" checked={mode === 'IN_ONLY'} onChange={() => { setMode('IN_ONLY'); changed(); }} />In only, no out time</label>
            {mode === 'IN_ONLY' && <p className="text-xs text-muted-foreground">Days with no check-out may be flagged as a missing check-out.</p>}
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="bulk-reason">Why?</Label>
            <Textarea id="bulk-reason" rows={2} maxLength={300} value={reason} onChange={e => { setReason(e.target.value); setError(null); }} />
          </div>

          {error && <Alert variant="destructive" role="alert"><AlertDescription>{error}</AlertDescription></Alert>}
          <div className="flex justify-end">
            <Button disabled={!ready || reason.trim().length < 5 || check.isPending} onClick={() => { setDone(null); check.mutate(); }}>{check.isPending ? 'Checking…' : 'See what will change'}</Button>
          </div>
        </CardContent>
      </Card>

      {plan && (
        <Card data-testid="bulk-plan">
          <CardContent className="space-y-3 pt-4">
            <h2 className="text-base font-semibold">Check before saving</h2>
            <PlanView plan={plan} single={kind === 'EMPLOYEE'} />
            <p className="text-sm"><strong>{daysWord(plan.marked)} will be marked present.</strong> <span className="text-muted-foreground">{plan.skipped} skipped.</span></p>
            <p className="text-xs text-muted-foreground">Each day is kept as a record entered by the Director, with your reason, and can be cancelled day by day from the employee&apos;s history. No WhatsApp message is sent.</p>
            {plan.marked > 0 && (
              <label className="flex items-center gap-3 rounded-md border border-amber-500/60 px-3 py-2 text-sm">
                <input type="checkbox" checked={sure} onChange={e => setSure(e.target.checked)} />
                I understand this cannot be undone in one step.
              </label>
            )}
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setPlan(null)}>Back</Button>
              <Button disabled={plan.marked === 0 || !sure || save.isPending} onClick={() => { setError(null); save.mutate(); }}>{save.isPending ? 'Saving…' : markButtonText(plan.marked)}</Button>
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
