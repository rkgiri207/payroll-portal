import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Download, Plus } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useToast } from '@/hooks/use-toast';
import { cn } from '@/lib/utils';
import { adminDownload, adminGet, todayIst, type DayHistory, type EmployeeMonth } from './api';
import { dayLabel, monthGrid, monthLabel } from './leave-calendar';
import { dayActions, ENTRY_TEXT, historyMonths, LOCATION_WORDS, SOURCE_WORDS, statCards, type DayAction } from './history-helpers';
import { CancelEventDialog, CorrectTimeDialog, ManualEntryDialog } from './manual-entry-dialog';
import { CELL_CLASS, cellText, cellTitle, STATUS_WORDS } from './report-helpers';
import { daysText } from './year-end-helpers';
import { errorText } from './use-attendance';

const TONE_TEXT = { good: 'text-emerald-600 dark:text-emerald-400', warn: 'text-amber-600 dark:text-amber-400', bad: 'text-red-600 dark:text-red-400', info: 'text-sky-600 dark:text-sky-400' } as const;

const LEAVE_DAY_WORDS: Record<string, string> = { FULL: 'Full day', FIRST_HALF: 'First half', SECOND_HALF: 'Second half' };
const range = (a: string, b: string) => (a === b ? dayLabel(a) : `${dayLabel(a)} to ${dayLabel(b)}`);

type DialogState = { kind: 'add'; date: string; type: 'IN' | 'OUT' } | { kind: 'cancel'; eventId: string; label: string } | { kind: 'correct'; eventId: string; type: 'IN' | 'OUT'; date: string; time: string; lateMinutes: number | null } | null;

/** The month, given data. Separate from the page so it can be tested without a network. */
export function HistoryView(props: { history: EmployeeMonth; today: string; isDirector: boolean; onAction?(action: DayAction, day: DayHistory): void; showLeave?: boolean }) {
  const { history: h, today, isDirector, onAction, showLeave = true } = props;
  const dayByDate = new Map(h.days.map(d => [d.date, d]));
  const shown = h.days.filter(d => d.status !== null && d.status !== 'O');
  return (
    <div className="space-y-6" data-testid="employee-history">
      <section aria-label="This month" className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6" data-testid="history-stats">
        {statCards(h.stats).map(c => (
          <div key={c.key} className="rounded-xl border bg-card p-3 shadow-sm" data-testid={`stat-${c.key}`}>
            <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{c.label}</p>
            <p className={cn('mt-1 text-2xl font-bold tabular-nums', c.tone && TONE_TEXT[c.tone])}>{c.value}</p>
            {c.hint && <p className="mt-0.5 text-xs text-muted-foreground">{c.hint}</p>}
          </div>
        ))}
      </section>

      <div className="grid gap-4 lg:grid-cols-[20rem_1fr]">
        <div className="space-y-2" data-testid="history-calendar">
          <p className="text-sm font-semibold">{monthLabel(h.month)}</p>
          <div className="grid grid-cols-7 gap-1 text-center text-[11px] font-semibold uppercase text-muted-foreground" aria-hidden="true">
            {['S', 'M', 'T', 'W', 'T', 'F', 'S'].map((d, i) => <span key={i}>{d}</span>)}
          </div>
          <div className="grid grid-cols-7 gap-1" role="grid" aria-label={monthLabel(h.month)}>
            {monthGrid(h.month).flat().map((date, i) => {
              if (date === null) return <span key={`b${i}`} />;
              const d = dayByDate.get(date)!;
              const cell = { status: d.status, inTime: d.inTime, outTime: d.outTime, lateMinutes: d.lateMinutes, halfLeave: d.halfLeave };
              const label = cellTitle(cell, { date, day: Number(date.slice(8, 10)), weekday: d.weekday, notice: d.notice, future: d.future });
              return (
                <div key={date} title={label} aria-label={label} data-testid="history-day" data-status={d.status ?? ''}
                  className={cn('flex h-11 flex-col items-center justify-center rounded-md border border-transparent text-xs tabular-nums', d.status ? CELL_CLASS[d.status] : 'text-muted-foreground/60', date === today && 'ring-2 ring-primary')}>
                  <span className="leading-none">{Number(date.slice(8, 10))}</span>
                  <span className="mt-0.5 text-[10px] font-bold leading-none">{cellText(cell) || ' '}</span>
                </div>
              );
            })}
          </div>
          <ul className="flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
            {(['P', 'L', 'V', 'N', 'O'] as const).map(k => <li key={k}><span className="font-semibold">{k === 'O' ? '·' : k}</span> {STATUS_WORDS[k]}</li>)}
          </ul>
        </div>

        <div className="overflow-x-auto" data-testid="history-days">
          {shown.length === 0 ? <p className="py-6 text-center text-sm text-muted-foreground">Nothing recorded in {monthLabel(h.month)} yet.</p> : (
            <Table>
              <TableHeader>
                <TableRow><TableHead>Date</TableHead><TableHead>Status</TableHead><TableHead>In</TableHead><TableHead>Out</TableHead><TableHead>Location</TableHead><TableHead>Entered</TableHead>{isDirector && <TableHead className="w-44" />}</TableRow>
              </TableHeader>
              <TableBody>
                {shown.map(d => {
                  const actions = dayActions(d, today, isDirector);
                  return (
                    <TableRow key={d.date} data-testid="history-row">
                      <TableCell className="whitespace-nowrap">{dayLabel(d.date)}</TableCell>
                      <TableCell>
                        <span className={cn('rounded px-1.5 py-0.5 text-xs font-semibold', d.status ? CELL_CLASS[d.status] : '')}>{d.status ? STATUS_WORDS[d.status] : ''}</span>
                        {d.status === 'L' && d.lateMinutes ? <span className="ml-1 text-xs text-muted-foreground">by {d.lateMinutes} min</span> : null}
                        {d.halfLeave && <span className="ml-1 text-xs text-muted-foreground">(half-day leave)</span>}
                      </TableCell>
                      <TableCell className="tabular-nums">{d.inTime ?? ''}</TableCell>
                      <TableCell className="tabular-nums">{d.outTime ?? (d.inTime && !d.future ? <span className="text-xs text-amber-600 dark:text-amber-400">no check-out</span> : '')}</TableCell>
                      <TableCell className="text-xs">
                        {d.location ? <>{LOCATION_WORDS[d.location.result] ?? d.location.result}{d.location.distanceM !== null ? ` (${Math.round(d.location.distanceM)} m)` : ''}</> : ''}
                      </TableCell>
                      <TableCell className="text-xs">
                        {d.source === 'MANUAL' ? <><Badge variant="outline">By the Director</Badge>{d.manualReason && <span className="mt-0.5 block text-muted-foreground">{d.manualReason}</span>}</> : d.source ? SOURCE_WORDS[d.source] : ''}
                      </TableCell>
                      {isDirector && (
                        <TableCell><div className="flex flex-wrap justify-end gap-1">
                          {actions.includes('ADD_IN') && <Button size="sm" variant="outline" data-testid="act-add-in" onClick={() => onAction?.('ADD_IN', d)}>Add missed check-in</Button>}
                          {actions.includes('ADD_OUT') && <Button size="sm" variant="outline" data-testid="act-add-out" onClick={() => onAction?.('ADD_OUT', d)}>Add missed check-out</Button>}
                          {actions.includes('CORRECT_IN') && <Button size="sm" variant="outline" data-testid="act-correct-in" onClick={() => onAction?.('CORRECT_IN', d)}>Correct check-in time</Button>}
                          {actions.includes('CORRECT_OUT') && <Button size="sm" variant="outline" data-testid="act-correct-out" onClick={() => onAction?.('CORRECT_OUT', d)}>Correct check-out time</Button>}
                          {actions.includes('CANCEL_OUT') && <Button size="sm" variant="ghost" data-testid="act-cancel-out" onClick={() => onAction?.('CANCEL_OUT', d)}>Delete check-out entry</Button>}
                          {actions.includes('CANCEL_IN') && <Button size="sm" variant="ghost" data-testid="act-cancel-in" onClick={() => onAction?.('CANCEL_IN', d)}>Delete check-in entry</Button>}
                        </div></TableCell>
                      )}
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </div>
      </div>
      {showLeave && <LeaveSections h={h} />}
    </div>
  );
}

/** Leave history, balance ledger and permissions: the leave side of the month data. */
export function LeaveSections({ h }: { h: EmployeeMonth }) {
  return (
    <>
      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-base">Leave history</CardTitle><CardDescription>The latest 50 leave requests.</CardDescription></CardHeader>
        <CardContent data-testid="history-leave">
          {h.leave.length === 0 ? <p className="text-sm text-muted-foreground">No leave requests.</p> : (
            <div className="overflow-x-auto"><Table>
              <TableHeader><TableRow><TableHead>Leave type</TableHead><TableHead>Dates</TableHead><TableHead>Day</TableHead><TableHead className="text-center">Days</TableHead><TableHead className="text-center">Without pay</TableHead><TableHead>Status</TableHead></TableRow></TableHeader>
              <TableBody>
                {h.leave.map(l => (
                  <TableRow key={l.id} data-testid="history-leave-row">
                    <TableCell>{l.leaveType}</TableCell><TableCell className="whitespace-nowrap">{range(l.startDate, l.endDate)}</TableCell>
                    <TableCell>{LEAVE_DAY_WORDS[l.dayMode] ?? l.dayMode}</TableCell>
                    <TableCell className="text-center tabular-nums">{daysText(l.totalDays)}</TableCell><TableCell className="text-center tabular-nums">{daysText(l.lopDays)}</TableCell>
                    <TableCell><Badge variant={l.status === 'APPROVED' ? 'success' : l.status === 'PENDING' ? 'warning' : l.status === 'REJECTED' ? 'destructive' : 'outline'}>{l.status.charAt(0) + l.status.slice(1).toLowerCase()}</Badge></TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table></div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">Leave balance</CardTitle>
          <CardDescription>{h.academicYear ? `Academic year ${h.academicYear.label}: every credit, deduction and adjustment, with the balance after it.` : 'No academic year covers this month.'}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3" data-testid="history-ledger">
          {h.balances.length > 0 && (
            <ul className="flex flex-wrap gap-2" data-testid="history-balances">
              {h.balances.map(b => <li key={b.leaveType}><Badge variant="secondary">{b.leaveType}: {daysText(b.balance)} days</Badge></li>)}
            </ul>
          )}
          {h.ledger.length === 0 ? <p className="text-sm text-muted-foreground">No balance entries.</p> : (
            <div className="overflow-x-auto"><Table>
              <TableHeader><TableRow><TableHead>Date</TableHead><TableHead>Leave type</TableHead><TableHead>Entry</TableHead><TableHead className="text-center">Amount</TableHead><TableHead className="text-center">Balance</TableHead><TableHead>Note</TableHead></TableRow></TableHeader>
              <TableBody>
                {h.ledger.map((l, i) => (
                  <TableRow key={i} data-testid="history-ledger-row">
                    <TableCell className="whitespace-nowrap">{dayLabel(l.date)}</TableCell><TableCell>{l.leaveType}</TableCell><TableCell>{ENTRY_TEXT[l.entryType] ?? l.entryType}</TableCell>
                    <TableCell className="text-center tabular-nums">{l.amount > 0 ? '+' : ''}{daysText(l.amount)}</TableCell><TableCell className="text-center font-semibold tabular-nums">{daysText(l.balance)}</TableCell>
                    <TableCell className="text-xs text-muted-foreground">{l.reason ?? ''}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table></div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-base">Permission history</CardTitle><CardDescription>The latest 50 permission requests.</CardDescription></CardHeader>
        <CardContent data-testid="history-permissions">
          {h.permissions.length === 0 ? <p className="text-sm text-muted-foreground">No permission requests.</p> : (
            <Table>
              <TableHeader><TableRow><TableHead>Date</TableHead><TableHead>Time</TableHead><TableHead>Status</TableHead></TableRow></TableHeader>
              <TableBody>
                {h.permissions.map(p => (
                  <TableRow key={p.id} data-testid="history-permission-row">
                    <TableCell>{dayLabel(p.date)}</TableCell><TableCell className="tabular-nums">{p.startTime} to {p.endTime}</TableCell>
                    <TableCell><Badge variant={p.status === 'APPROVED' ? 'success' : p.status === 'PENDING' ? 'warning' : p.status === 'REJECTED' ? 'destructive' : 'outline'}>{p.status.charAt(0) + p.status.slice(1).toLowerCase()}</Badge></TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </>
  );
}

/** The leave tab of the profile: balances, requests, ledger and permissions for the current academic year. */
export function EmployeeLeave({ employeeId }: { employeeId: number }) {
  const month = todayIst().slice(0, 7);
  const q = useQuery({
    queryKey: ['attendance', 'history', employeeId, month] as const,
    queryFn: () => adminGet<EmployeeMonth>(`/employees/${employeeId}/history?month=${month}`),
    staleTime: 15_000, retry: false,
  });
  if (q.isLoading) return <p className="py-8 text-center text-sm text-muted-foreground">Loading leave…</p>;
  if (q.isError) return <Alert variant="destructive"><AlertDescription>{errorText(q.error)}</AlertDescription></Alert>;
  if (!q.data) return null;
  const h = q.data;
  const taken = h.leave.filter(l => l.status === 'APPROVED').reduce((n, l) => n + l.totalDays, 0);
  const waiting = h.leave.filter(l => l.status === 'PENDING').length;
  return (
    <div className="space-y-6" data-testid="employee-leave">
      <section className="grid grid-cols-2 gap-3 lg:grid-cols-4" data-testid="leave-summary">
        {h.balances.map(b => (
          <Card key={b.leaveType}><CardContent className="p-4"><p className="text-xs text-muted-foreground">{b.leaveType}</p><p className="mt-1 text-2xl font-semibold tabular-nums">{daysText(b.balance)}</p><p className="text-xs text-muted-foreground">days left</p></CardContent></Card>
        ))}
        <Card><CardContent className="p-4"><p className="text-xs text-muted-foreground">Taken (approved)</p><p className="mt-1 text-2xl font-semibold tabular-nums">{daysText(taken)}</p><p className="text-xs text-muted-foreground">days</p></CardContent></Card>
        <Card><CardContent className="p-4"><p className="text-xs text-muted-foreground">Waiting for a decision</p><p className={cn('mt-1 text-2xl font-semibold tabular-nums', waiting > 0 && 'text-warning')}>{waiting}</p><p className="text-xs text-muted-foreground">{waiting === 1 ? 'request' : 'requests'}</p></CardContent></Card>
      </section>
      <LeaveSections h={h} />
    </div>
  );
}

/** The employee's month: pick a month, see the numbers, the calendar and the history, and download it. */
export function EmployeeHistory({ employeeId, employeeName, isDirector, showLeave = true }: { employeeId: number; employeeName: string; isDirector: boolean; showLeave?: boolean }) {
  const today = todayIst();
  const { toast } = useToast();
  const [month, setMonth] = useState(today.slice(0, 7));
  const [dialog, setDialog] = useState<DialogState>(null);
  const q = useQuery({
    queryKey: ['attendance', 'history', employeeId, month] as const,
    queryFn: () => adminGet<EmployeeMonth>(`/employees/${employeeId}/history?month=${month}`),
    staleTime: month === today.slice(0, 7) ? 15_000 : 10 * 60_000,
    retry: false,
  });
  const download = useMutation({
    mutationFn: () => adminDownload(`/employees/${employeeId}/history/download?month=${month}`, 'attendance.xlsx'),
    onSuccess: name => toast({ title: 'Excel file ready', description: name }),
    onError: e => toast({ title: 'Could not create the file', description: errorText(e), variant: 'destructive' }),
  });

  const act = (action: DayAction, day: DayHistory) => {
    if (action === 'ADD_IN') setDialog({ kind: 'add', date: day.date, type: 'IN' });
    else if (action === 'ADD_OUT') setDialog({ kind: 'add', date: day.date, type: 'OUT' });
    else if (action === 'CORRECT_IN' && day.inEventId) setDialog({ kind: 'correct', eventId: day.inEventId, type: 'IN', date: dayLabel(day.date), time: day.inTime ?? '', lateMinutes: day.status === 'L' ? day.lateMinutes ?? null : null });
    else if (action === 'CORRECT_OUT' && day.outEventId) setDialog({ kind: 'correct', eventId: day.outEventId, type: 'OUT', date: dayLabel(day.date), time: day.outTime ?? '', lateMinutes: null });
    else if (action === 'CANCEL_OUT' && day.outEventId) setDialog({ kind: 'cancel', eventId: day.outEventId, label: `Check-out at ${day.outTime} on ${dayLabel(day.date)}` });
    else if (action === 'CANCEL_IN' && day.inEventId) setDialog({ kind: 'cancel', eventId: day.inEventId, label: `Check-in at ${day.inTime} on ${dayLabel(day.date)}` });
  };

  return (
    <Card data-testid="employee-history-card">
      <CardHeader className="flex-row flex-wrap items-start justify-between gap-3 space-y-0">
        <div>
          <CardTitle className="text-lg">Attendance history</CardTitle>
          <CardDescription>A month at a time: the numbers, the calendar, every day with its times, leave, balance and permissions. Photographs are never shown here.</CardDescription>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Select value={month} onValueChange={setMonth}>
            <SelectTrigger className="w-44" aria-label="Month"><SelectValue /></SelectTrigger>
            <SelectContent>{historyMonths(today).map(m => <SelectItem key={m} value={m}>{monthLabel(m)}</SelectItem>)}</SelectContent>
          </Select>
          {isDirector && <Button variant="outline" size="sm" onClick={() => setDialog({ kind: 'add', date: today, type: 'IN' })} data-testid="add-attendance"><Plus className="mr-1 h-4 w-4" />Add attendance</Button>}
          <Button variant="outline" size="sm" disabled={download.isPending || !q.data} onClick={() => download.mutate()} data-testid="history-download"><Download className="mr-1 h-4 w-4" />{download.isPending ? 'Preparing…' : 'Download Excel'}</Button>
        </div>
      </CardHeader>
      <CardContent>
        {q.isLoading && <p className="py-8 text-center text-sm text-muted-foreground">Loading the month…</p>}
        {q.isError && <Alert variant="destructive"><AlertDescription>{errorText(q.error)}</AlertDescription></Alert>}
        {q.data && <HistoryView history={q.data} today={today} isDirector={isDirector} onAction={act} showLeave={showLeave} />}
      </CardContent>
      {dialog?.kind === 'add' && (
        <ManualEntryDialog key={`${dialog.date}-${dialog.type}`} employeeId={employeeId} employeeName={employeeName} date={dialog.date} type={dialog.type} open onClose={() => setDialog(null)} />
      )}
      {dialog?.kind === 'correct' && <CorrectTimeDialog key={dialog.eventId} eventId={dialog.eventId} type={dialog.type} employeeName={employeeName} date={dialog.date} time={dialog.time} lateMinutes={dialog.lateMinutes} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'cancel' && <CancelEventDialog eventId={dialog.eventId} label={dialog.label} open onClose={() => setDialog(null)} />}
    </Card>
  );
}
