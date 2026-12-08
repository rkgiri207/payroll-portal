import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { CheckCircle2, CircleAlert, Lock, TriangleAlert } from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useToast } from '@/hooks/use-toast';
import { cn } from '@/lib/utils';
import { adminPost } from './api';
import type { AcademicYear } from './leave-api';
import { errorText, useMe, useRefresh } from './use-attendance';
import { yearEndKeys, useYearEnd, type CloseResult, type YearEndPreview } from './year-end-api';
import { daysText, filterLines, NO_LINE_FILTER, outcomeText, phraseMatches, STEPS, type LineFilter, type Step } from './year-end-helpers';
import { AccessMessage } from './setup';

const MAX_ROWS = 200;

function Stat({ label, value, hint, tone }: { label: string; value: string; hint?: string; tone?: string }) {
  return (
    <div className="rounded-xl border bg-card p-4 shadow-sm" data-testid={`ye-stat-${label.toLowerCase().replace(/\s+/g, '-')}`}>
      <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{label}</p>
      <p className={cn('mt-1 text-3xl font-bold tabular-nums', tone)}>{value}</p>
      {hint && <p className="mt-1 text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}

function Stepper({ step, onStep }: { step: Step; onStep(s: Step): void }) {
  return (
    <ol className="flex flex-wrap gap-2" data-testid="ye-steps">
      {STEPS.map(s => (
        <li key={s.key}>
          <button
            type="button" onClick={() => onStep(s.key)} aria-current={step === s.key ? 'step' : undefined}
            className={cn('rounded-full border px-4 py-1.5 text-sm font-medium transition-colors',
              step === s.key ? 'border-primary bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-accent')}
          >{s.label}</button>
        </li>
      ))}
    </ol>
  );
}

function ClosedCard({ data }: { data: YearEndPreview }) {
  const c = data.closed!;
  return (
    <Alert data-testid="ye-closed">
      <Lock className="h-4 w-4" />
      <AlertTitle>{data.year?.label} is closed</AlertTitle>
      <AlertDescription>
        Closed on {c.closedAt}. {c.employees} employee{c.employees === 1 ? '' : 's'}, {c.entries} ledger entr{c.entries === 1 ? 'y' : 'ies'}:
        {' '}{daysText(c.carried)} days carried forward to {data.nextYear?.label ?? 'the next year'}, {daysText(c.lapsed)} lapsed, {daysText(c.encashed)} encashed
        (recorded only, no payroll effect). A year can only be closed once.
      </AlertDescription>
    </Alert>
  );
}

export function CheckStep({ data, onNext }: { data: YearEndPreview; onNext(): void }) {
  const ready = data.blockers.length === 0;
  return (
    <div className="space-y-4" data-testid="ye-check">
      {ready ? (
        <Alert data-testid="ye-ready">
          <CheckCircle2 className="h-4 w-4" />
          <AlertTitle>Ready to close {data.year?.label}</AlertTitle>
          <AlertDescription>The year has ended, there is a next year, and no leave request is waiting for a decision.</AlertDescription>
        </Alert>
      ) : (
        <div className="space-y-2" data-testid="ye-blockers">
          {data.blockers.map(b => (
            <Alert key={b.code} variant="destructive"><CircleAlert className="h-4 w-4" /><AlertTitle>Not yet</AlertTitle><AlertDescription>{b.message}</AlertDescription></Alert>
          ))}
          <p className="text-sm text-muted-foreground">You can still review what closing would do. Nothing is changed until the last step.</p>
        </div>
      )}
      {(data.totals.negativeBalances > 0 || data.totals.inactiveEmployees > 0) && (
        <Alert data-testid="ye-warnings">
          <TriangleAlert className="h-4 w-4" />
          <AlertTitle>Worth a look</AlertTitle>
          <AlertDescription>
            {data.totals.negativeBalances > 0 && <span className="block">{data.totals.negativeBalances} balance{data.totals.negativeBalances === 1 ? ' is' : 's are'} below zero. Closing leaves {data.totals.negativeBalances === 1 ? 'it' : 'them'} exactly as {data.totals.negativeBalances === 1 ? 'it is' : 'they are'}.</span>}
            {data.totals.inactiveEmployees > 0 && <span className="block">{data.totals.inactiveEmployees} inactive employee{data.totals.inactiveEmployees === 1 ? ' has' : 's have'} a balance. {data.totals.inactiveEmployees === 1 ? 'It follows' : 'They follow'} the same rules as everyone else.</span>}
          </AlertDescription>
        </Alert>
      )}
      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-base">How the days are handled</CardTitle></CardHeader>
        <CardContent className="space-y-1.5 text-sm text-muted-foreground">
          <p>For every leave type that keeps a balance, each employee's unused days at the end of {data.year?.label} are handled in this order:</p>
          <ol className="list-decimal space-y-1 pl-5">
            <li><strong className="text-foreground">Encashed</strong>: only for employees where encashment is allowed (in the policy, or their own setting on the Allocations tab), up to the limit. Recorded only; payroll is not touched.</li>
            <li><strong className="text-foreground">Carried forward</strong> to {data.nextYear?.label ?? 'the next year'}: as the policy says (none, up to a limit, or all), or the employee's own setting.</li>
            <li><strong className="text-foreground">Lapsed</strong>: whatever is left.</li>
          </ol>
          <p>To change an outcome, change the policy or the employee's allocation first, then come back. This page always shows the current result.</p>
        </CardContent>
      </Card>
      <Button onClick={onNext}>Review what will happen</Button>
    </div>
  );
}

export function ReviewStep({ data, onBack, onNext }: { data: YearEndPreview; onBack(): void; onNext(): void }) {
  const [filter, setFilter] = useState<LineFilter>(NO_LINE_FILTER);
  const shown = filterLines(data.lines, filter);
  const t = data.totals;
  return (
    <div className="space-y-5" data-testid="ye-review">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Employees" value={String(t.employees)} hint="with something to post" />
        <Stat label="Carried forward" value={daysText(t.carry)} hint={`days into ${data.nextYear?.label ?? 'next year'}`} tone="text-emerald-600 dark:text-emerald-400" />
        <Stat label="Lapsed" value={daysText(t.lapse)} hint="days" tone={t.lapse > 0 ? 'text-amber-600 dark:text-amber-400' : undefined} />
        <Stat label="Encashed" value={daysText(t.encash)} hint="days, recorded only" tone={t.encash > 0 ? 'text-sky-600 dark:text-sky-400' : undefined} />
      </div>

      {data.byType.length > 0 && (
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-base">By leave type</CardTitle></CardHeader>
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Leave type</TableHead><TableHead className="text-center">Employees</TableHead><TableHead className="text-center">Unused days</TableHead>
                  <TableHead className="text-center">Encash</TableHead><TableHead className="text-center">Carry forward</TableHead><TableHead className="text-center">Lapse</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.byType.map(r => (
                  <TableRow key={r.leaveType} data-testid="ye-type-row">
                    <TableCell className="font-medium">{r.leaveType}</TableCell>
                    <TableCell className="text-center tabular-nums">{r.employees}</TableCell>
                    <TableCell className="text-center tabular-nums">{daysText(r.balance)}</TableCell>
                    <TableCell className="text-center tabular-nums">{daysText(r.encash)}</TableCell>
                    <TableCell className="text-center tabular-nums">{daysText(r.carry)}</TableCell>
                    <TableCell className="text-center tabular-nums">{daysText(r.lapse)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">Each employee</CardTitle>
          <CardDescription data-testid="ye-count">{shown.length === data.lines.length ? `${data.lines.length} balances.` : `Showing ${shown.length} of ${data.lines.length} balances.`}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-wrap items-end gap-3">
            <Input aria-label="Search by name or code" placeholder="Search by name or code" className="max-w-64" value={filter.search} onChange={e => setFilter(f => ({ ...f, search: e.target.value }))} />
            <Select value={filter.leaveType} onValueChange={v => setFilter(f => ({ ...f, leaveType: v }))}>
              <SelectTrigger className="w-48" aria-label="Filter by leave type"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All leave types</SelectItem>
                {data.byType.map(r => <SelectItem key={r.leaveType} value={r.leaveType}>{r.leaveType}</SelectItem>)}
              </SelectContent>
            </Select>
            <label className="flex items-center gap-2 text-sm">
              <Checkbox checked={filter.attentionOnly} onCheckedChange={v => setFilter(f => ({ ...f, attentionOnly: v === true }))} />
              Only below zero or inactive
            </label>
          </div>
          {data.lines.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted-foreground" data-testid="ye-empty">No employee has a balance in this year, so closing has nothing to post.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow><TableHead>Employee</TableHead><TableHead>Leave type</TableHead><TableHead className="text-center">Unused</TableHead><TableHead>What will happen</TableHead></TableRow>
              </TableHeader>
              <TableBody>
                {shown.slice(0, MAX_ROWS).map(l => (
                  <TableRow key={`${l.employeeId}:${l.leaveTypeId}`} data-testid="ye-line">
                    <TableCell>
                      {l.employeeName} <span className="text-xs text-muted-foreground">({l.employeeCode})</span>
                      {!l.active && <Badge variant="outline" className="ml-2">Inactive</Badge>}
                    </TableCell>
                    <TableCell>{l.leaveType}</TableCell>
                    <TableCell className={cn('text-center tabular-nums', l.negative && 'text-red-600 dark:text-red-400')}>{daysText(l.balance)}</TableCell>
                    <TableCell className={cn('text-sm', l.negative && 'text-red-600 dark:text-red-400')}>{outcomeText(l)}</TableCell>
                  </TableRow>
                ))}
                {shown.length === 0 && <TableRow><TableCell colSpan={4} className="py-6 text-center text-muted-foreground">Nothing matches these filters.</TableCell></TableRow>}
              </TableBody>
            </Table>
          )}
          {shown.length > MAX_ROWS && <p className="text-xs text-muted-foreground">Showing the first {MAX_ROWS}. Use the search or filters to find the rest. The totals above cover everyone.</p>}
        </CardContent>
      </Card>

      <div className="flex gap-2"><Button variant="outline" onClick={onBack}>Back</Button><Button onClick={onNext}>Continue to confirm</Button></div>
    </div>
  );
}

export function ConfirmStep({ data, yearId, onBack }: { data: YearEndPreview; yearId: number; onBack(): void }) {
  const me = useMe();
  const { toast } = useToast();
  const refresh = useRefresh();
  const [typed, setTyped] = useState('');
  const [error, setError] = useState<string | null>(null);
  const isDirector = me.data?.role === 'DIRECTOR';
  const matches = phraseMatches(typed, data.confirmPhrase);
  const t = data.totals;

  const close = useMutation({
    mutationFn: () => adminPost<CloseResult>(`/leave/year-end/${yearId}/close`, { confirm: typed }),
    onSuccess: r => {
      refresh(yearEndKeys.all);
      toast({ title: `${data.year?.label} closed`, description: `${daysText(r.carried)} days carried forward, ${daysText(r.lapsed)} lapsed, ${daysText(r.encashed)} encashed.` });
    },
    onError: e => setError(errorText(e)),
  });

  return (
    <div className="space-y-4" data-testid="ye-confirm">
      <Alert variant="destructive">
        <TriangleAlert className="h-4 w-4" />
        <AlertTitle>This cannot be undone from this screen</AlertTitle>
        <AlertDescription>
          Closing {data.year?.label} posts {t.entries} ledger entr{t.entries === 1 ? 'y' : 'ies'} for {t.employees} employee{t.employees === 1 ? '' : 's'}:
          {' '}{daysText(t.carry)} days carried forward to {data.nextYear?.label}, {daysText(t.lapse)} lapsed, {daysText(t.encash)} encashed.
          The ledger is permanent. A mistake can only be put right with new adjustment entries.
        </AlertDescription>
      </Alert>

      {!isDirector && <Alert data-testid="ye-not-director"><Lock className="h-4 w-4" /><AlertDescription>Only the Director can close an academic year. You can review everything here.</AlertDescription></Alert>}
      {data.blockers.length > 0 && <Alert variant="destructive" data-testid="ye-confirm-blocked"><CircleAlert className="h-4 w-4" /><AlertDescription>{data.blockers[0].message}</AlertDescription></Alert>}

      <div className="max-w-md space-y-2">
        <label htmlFor="ye-phrase" className="text-sm font-medium">To confirm, type <code className="rounded bg-muted px-1.5 py-0.5">{data.confirmPhrase}</code></label>
        <Input id="ye-phrase" value={typed} onChange={e => { setTyped(e.target.value); setError(null); }} autoComplete="off" disabled={!isDirector || !data.canClose} />
      </div>
      {error && <Alert variant="destructive"><AlertDescription className="whitespace-pre-line">{error}</AlertDescription></Alert>}
      <div className="flex gap-2">
        <Button variant="outline" onClick={onBack}>Back</Button>
        <Button variant="destructive" disabled={!isDirector || !data.canClose || !matches || close.isPending} onClick={() => { setError(null); close.mutate(); }} data-testid="ye-close-button">
          {close.isPending ? 'Closing…' : `Close ${data.year?.label}`}
        </Button>
      </div>
    </div>
  );
}

/** The year-end close wizard: check, review, confirm. Preview is free; closing is the Director's, once per year. */
export function YearEndView({ data, yearId }: { data: YearEndPreview; yearId: number }) {
  const [step, setStep] = useState<Step>('check');
  if (data.closed) return <div className="space-y-4"><ClosedCard data={data} /></div>;
  return (
    <div className="space-y-5">
      <Stepper step={step} onStep={setStep} />
      {step === 'check' && <CheckStep data={data} onNext={() => setStep('review')} />}
      {step === 'review' && <ReviewStep data={data} onBack={() => setStep('check')} onNext={() => setStep('confirm')} />}
      {step === 'confirm' && <ConfirmStep data={data} yearId={yearId} onBack={() => setStep('review')} />}
    </div>
  );
}

export function YearEndTab({ year }: { year: AcademicYear }) {
  const q = useYearEnd(year.id);
  if (q.isLoading) return <Skeleton className="h-48 w-full" />;
  if (q.isError) return <AccessMessage error={q.error} />;
  if (!q.data) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-lg">Close {year.label}</CardTitle>
        <CardDescription>At the end of the academic year, unused leave is encashed, carried forward or lapsed. You review everything before anything is posted.</CardDescription>
      </CardHeader>
      <CardContent><YearEndView key={year.id} data={q.data} yearId={year.id} /></CardContent>
    </Card>
  );
}
