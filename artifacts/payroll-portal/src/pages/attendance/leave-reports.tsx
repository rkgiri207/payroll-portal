import { useEffect, useState } from 'react';
import { PageHeader } from '@/components/page-header';
import { useMutation } from '@tanstack/react-query';
import { Download, TriangleAlert } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useToast } from '@/hooks/use-toast';
import { adminDownload, todayIst } from './api';
import { formatRange } from './holiday-helpers';
import { useAcademicYears } from './leave-api';
import { useLeaveTypes } from './leave-policy-api';
import { queryString, useReport, type AttendanceRegister, type MonthlyReport, type OnLeaveReport, type Params, type RegisterReport } from './report-api';
import { CELL_CLASS, cellText, cellTitle, DAY_MODE_TEXT, defaultYearId, leaveRangeText, monthText, previousMonth, rangeProblem, rowsText, STATUS_WORDS, thisMonthRange, yearMonths } from './report-helpers';
import { AccessMessage } from './setup';
import { daysText } from './year-end-helpers';
import { errorText, useMe } from './use-attendance';

const num = (n: number) => daysText(n);

function Truncated({ show }: { show: boolean }) {
  if (!show) return null;
  return <Alert><TriangleAlert className="h-4 w-4" /><AlertDescription>Only the first rows are listed. Narrow the search to see the rest.</AlertDescription></Alert>;
}

function Loading() { return <Skeleton className="h-40 w-full" />; }

/** One "Download Excel" button for the filters that are showing. */
function DownloadButton({ path, params, fallback, disabled }: { path: string; params: Params; fallback: string; disabled?: boolean }) {
  const { toast } = useToast();
  const download = useMutation({
    mutationFn: () => adminDownload(`${path}${queryString(params)}`, fallback),
    onSuccess: name => toast({ title: 'Excel file ready', description: name }),
    onError: e => toast({ title: 'Could not create the file', description: errorText(e), variant: 'destructive' }),
  });
  return (
    <Button type="button" variant="outline" disabled={disabled || download.isPending} onClick={() => download.mutate()} data-testid="download-excel">
      <Download className="mr-2 h-4 w-4" />{download.isPending ? 'Preparing…' : 'Download Excel'}
    </Button>
  );
}

// ── Leave register ───────────────────────────────────────────────────────────

export function RegisterView({ report }: { report: RegisterReport }) {
  if (report.rows.length === 0) {
    return <p className="py-6 text-center text-sm text-muted-foreground" data-testid="report-empty">No leave balances in {report.year.label} match these filters.</p>;
  }
  return (
    <div className="space-y-3" data-testid="register-view">
      <Truncated show={report.truncated} />
      <div className="overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Employee</TableHead><TableHead>Leave type</TableHead>
              <TableHead className="text-center">Opening</TableHead><TableHead className="text-center">Credited</TableHead><TableHead className="text-center">Adjustments</TableHead>
              <TableHead className="text-center">Taken</TableHead><TableHead className="text-center">Without pay</TableHead><TableHead className="text-center">Encashed</TableHead>
              <TableHead className="text-center">Lapsed</TableHead><TableHead className="text-center">Carried on</TableHead><TableHead className="text-center">Closing</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {report.rows.map(r => (
              <TableRow key={`${r.employeeId}:${r.leaveTypeId}`} data-testid="register-row">
                <TableCell>
                  {r.employeeName} <span className="text-xs text-muted-foreground">({r.employeeCode})</span>
                  {!r.active && <Badge variant="outline" className="ml-2">Inactive</Badge>}
                  {r.campusName && <div className="text-xs text-muted-foreground">{r.campusName}</div>}
                </TableCell>
                <TableCell>{r.leaveType}</TableCell>
                {[r.opening, r.credited, r.adjustments, r.taken, r.lop, r.encashed, r.lapsed, r.carriedOut].map((v, i) => (
                  <TableCell key={i} className="text-center tabular-nums">{num(v)}</TableCell>
                ))}
                <TableCell className="text-center font-semibold tabular-nums">{num(r.closing)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
          <TableFooter>
            {report.totals.map(t => (
              <TableRow key={t.leaveType} data-testid="register-total">
                <TableCell className="font-semibold">Total, {t.employees} employee{t.employees === 1 ? '' : 's'}</TableCell>
                <TableCell className="font-semibold">{t.leaveType}</TableCell>
                {[t.opening, t.credited, t.adjustments, t.taken, t.lop, t.encashed, t.lapsed, t.carriedOut, t.closing].map((v, i) => (
                  <TableCell key={i} className="text-center font-semibold tabular-nums">{num(v)}</TableCell>
                ))}
              </TableRow>
            ))}
          </TableFooter>
        </Table>
      </div>
      <p className="text-xs text-muted-foreground">
        Days. Closing = opening + credited + adjustments − taken − encashed − lapsed − carried on to next year. Opening includes days carried in from last year.
        "Without pay" is the part of taken leave beyond the balance.
      </p>
    </div>
  );
}

function RegisterTab() {
  const years = useAcademicYears();
  const types = useLeaveTypes();
  const [yearId, setYearId] = useState<string>('');
  const [typeId, setTypeId] = useState('all');
  const [search, setSearch] = useState('');
  const [applied, setApplied] = useState<Params | null>(null);

  useEffect(() => {
    if (yearId === '' && years.data && years.data.length > 0) {
      const id = defaultYearId(years.data, todayIst());
      if (id !== null) { setYearId(String(id)); setApplied({ yearId: id }); }
    }
  }, [years.data, yearId]);

  const report = useReport<RegisterReport>('register', applied);
  const tracked = (types.data ?? []).filter(t => t.tracksBalance);
  const show = () => setApplied({ yearId: yearId || null, typeId: typeId === 'all' ? null : typeId, search: search.trim() || null });

  if (years.isLoading) return <Loading />;
  if (years.data && years.data.length === 0) return <p className="text-sm text-muted-foreground">Set up an academic year first (Holiday Calendar).</p>;
  const year = years.data?.find(y => String(y.id) === yearId);

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-lg">Leave register</CardTitle>
        <CardDescription>For each employee and leave type: what they started with, what was credited, what they took, and what is left. Every figure comes from the leave ledger.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <form className="flex flex-wrap items-end gap-3" onSubmit={e => { e.preventDefault(); show(); }}>
          <div className="w-44 space-y-1">
            <span className="text-xs font-medium text-muted-foreground">Academic year</span>
            <Select value={yearId} onValueChange={setYearId}>
              <SelectTrigger aria-label="Academic year"><SelectValue placeholder="Choose a year" /></SelectTrigger>
              <SelectContent>{years.data?.map(y => <SelectItem key={y.id} value={String(y.id)}>{y.label}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div className="w-48 space-y-1">
            <span className="text-xs font-medium text-muted-foreground">Leave type</span>
            <Select value={typeId} onValueChange={setTypeId}>
              <SelectTrigger aria-label="Leave type"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All leave types</SelectItem>
                {tracked.map(t => <SelectItem key={t.id} value={String(t.id)}>{t.name}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div className="min-w-48 flex-1 space-y-1">
            <span className="text-xs font-medium text-muted-foreground">Employee</span>
            <Input aria-label="Search by name or code" placeholder="Name or code" value={search} onChange={e => setSearch(e.target.value)} />
          </div>
          <Button type="submit" disabled={yearId === ''}>Show</Button>
          <DownloadButton path="/leave/reports/register/download" params={applied ?? {}} fallback="leave-register.xlsx" disabled={applied === null || !report.data || report.data.rows.length === 0} />
        </form>
        {year && <p className="text-xs text-muted-foreground">{year.label}: {formatRange(year.startDate, year.endDate)}</p>}
        {report.isLoading && <Loading />}
        {report.isError && <Alert variant="destructive"><AlertDescription>{errorText(report.error)}</AlertDescription></Alert>}
        {report.data && <RegisterView report={report.data} />}
      </CardContent>
    </Card>
  );
}

// ── Monthly summary ──────────────────────────────────────────────────────────

export function MonthlyView({ report }: { report: MonthlyReport }) {
  if (report.rows.length === 0) return <p className="py-6 text-center text-sm text-muted-foreground" data-testid="report-empty">Nobody matches these filters in {monthText(report.month)}.</p>;
  const sum = (pick: (r: MonthlyReport['rows'][number]) => number) => report.rows.reduce((s, r) => s + pick(r), 0);
  return (
    <div className="space-y-3" data-testid="monthly-view">
      <Truncated show={report.truncated} />
      <div className="overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Employee</TableHead><TableHead className="text-center">Days checked in</TableHead><TableHead className="text-center">Late days</TableHead>
              <TableHead className="text-center">Missing check-out</TableHead><TableHead className="text-center">Leave days</TableHead><TableHead className="text-center">Unpaid leave type</TableHead>
              <TableHead className="text-center">Permissions</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {report.rows.map(r => (
              <TableRow key={r.employeeId} data-testid="monthly-row">
                <TableCell>
                  {r.employeeName} <span className="text-xs text-muted-foreground">({r.employeeCode})</span>
                  {!r.active && <Badge variant="outline" className="ml-2">Inactive</Badge>}
                  {r.campusName && <div className="text-xs text-muted-foreground">{r.campusName}</div>}
                </TableCell>
                <TableCell className="text-center tabular-nums">{r.daysCheckedIn}</TableCell>
                <TableCell className="text-center tabular-nums">{r.lateDays}</TableCell>
                <TableCell className="text-center tabular-nums">{r.missingCheckOut}</TableCell>
                <TableCell className="text-center tabular-nums">{num(r.leaveDays)}</TableCell>
                <TableCell className="text-center tabular-nums">{num(r.unpaidLeaveDays)}</TableCell>
                <TableCell className="text-center tabular-nums">{r.permissions}</TableCell>
              </TableRow>
            ))}
          </TableBody>
          <TableFooter>
            <TableRow data-testid="monthly-total">
              <TableCell className="font-semibold">Total, {rowsText(report.rows.length)}</TableCell>
              <TableCell className="text-center font-semibold tabular-nums">{sum(r => r.daysCheckedIn)}</TableCell>
              <TableCell className="text-center font-semibold tabular-nums">{sum(r => r.lateDays)}</TableCell>
              <TableCell className="text-center font-semibold tabular-nums">{sum(r => r.missingCheckOut)}</TableCell>
              <TableCell className="text-center font-semibold tabular-nums">{num(sum(r => r.leaveDays))}</TableCell>
              <TableCell className="text-center font-semibold tabular-nums">{num(sum(r => r.unpaidLeaveDays))}</TableCell>
              <TableCell className="text-center font-semibold tabular-nums">{sum(r => r.permissions)}</TableCell>
            </TableRow>
          </TableFooter>
        </Table>
      </div>
      <p className="text-xs text-muted-foreground">
        Attendance counts valid check-ins only. A day with no check-in is not marked as an absence: approved leave is shown on its own.
        "Missing check-out" counts past days with a check-in but no check-out, which is something to review, not a penalty.
      </p>
    </div>
  );
}

function MonthlyTab() {
  const years = useAcademicYears();
  const [month, setMonth] = useState<string>(previousMonth(todayIst()));
  const [search, setSearch] = useState('');
  const [applied, setApplied] = useState<Params | null>({ month: previousMonth(todayIst()) });
  const report = useReport<MonthlyReport>('monthly', applied);

  // The dropdown lists the months of every academic year, newest year first, so no date is ever typed.
  const months = (years.data ?? []).flatMap(y => yearMonths(y.startDate, y.endDate));
  const options = Array.from(new Set([...months, month])).sort().reverse();

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-lg">Monthly leave and attendance summary</CardTitle>
        <CardDescription>For each employee in a month: days checked in, late days, check-outs to review, leave days and permissions.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <form className="flex flex-wrap items-end gap-3" onSubmit={e => { e.preventDefault(); setApplied({ month, search: search.trim() || null }); }}>
          <div className="w-48 space-y-1">
            <span className="text-xs font-medium text-muted-foreground">Month</span>
            <Select value={month} onValueChange={setMonth}>
              <SelectTrigger aria-label="Month"><SelectValue /></SelectTrigger>
              <SelectContent>{options.map(m => <SelectItem key={m} value={m}>{monthText(m)}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div className="min-w-48 flex-1 space-y-1">
            <span className="text-xs font-medium text-muted-foreground">Employee</span>
            <Input aria-label="Search by name or code" placeholder="Name or code" value={search} onChange={e => setSearch(e.target.value)} />
          </div>
          <Button type="submit">Show</Button>
          <DownloadButton path="/leave/reports/monthly/download" params={applied ?? {}} fallback="leave-attendance-summary.xlsx" disabled={applied === null || !report.data || report.data.rows.length === 0} />
        </form>
        {report.isLoading && <Loading />}
        {report.isError && <Alert variant="destructive"><AlertDescription>{errorText(report.error)}</AlertDescription></Alert>}
        {report.data && <MonthlyView report={report.data} />}
      </CardContent>
    </Card>
  );
}

// ── Who is on leave ──────────────────────────────────────────────────────────

export function OnLeaveView({ report }: { report: OnLeaveReport }) {
  if (report.rows.length === 0) return <p className="py-6 text-center text-sm text-muted-foreground" data-testid="report-empty">Nobody is on {report.includePending ? 'approved or pending ' : 'approved '}leave in this period.</p>;
  const total = report.rows.reduce((s, r) => s + r.daysInRange, 0);
  return (
    <div className="space-y-3" data-testid="onleave-view">
      <Truncated show={report.truncated} />
      <div className="overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Employee</TableHead><TableHead>Leave type</TableHead><TableHead>Dates</TableHead><TableHead>Day</TableHead>
              <TableHead className="text-center">Days in this period</TableHead><TableHead>Status</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {report.rows.map((r, i) => (
              <TableRow key={`${r.employeeId}:${r.startDate}:${r.leaveType}:${i}`} data-testid="onleave-report-row">
                <TableCell>
                  {r.employeeName} <span className="text-xs text-muted-foreground">({r.employeeCode})</span>
                  <div className="text-xs text-muted-foreground">{r.campusName}</div>
                </TableCell>
                <TableCell>{r.leaveType}</TableCell>
                <TableCell className="whitespace-nowrap">{leaveRangeText(r.startDate, r.endDate)}</TableCell>
                <TableCell>{DAY_MODE_TEXT[r.dayMode]}</TableCell>
                <TableCell className="text-center tabular-nums">{num(r.daysInRange)}{r.daysInRange !== r.totalDays && <span className="text-xs text-muted-foreground"> of {num(r.totalDays)}</span>}</TableCell>
                <TableCell><Badge variant={r.status === 'APPROVED' ? 'secondary' : 'outline'}>{r.status === 'APPROVED' ? 'Approved' : 'Pending'}</Badge></TableCell>
              </TableRow>
            ))}
          </TableBody>
          <TableFooter>
            <TableRow data-testid="onleave-total">
              <TableCell className="font-semibold" colSpan={4}>Total, {report.rows.length} leave{report.rows.length === 1 ? '' : 's'}</TableCell>
              <TableCell className="text-center font-semibold tabular-nums">{num(total)}</TableCell><TableCell />
            </TableRow>
          </TableFooter>
        </Table>
      </div>
    </div>
  );
}

function OnLeaveTab() {
  const initial = thisMonthRange(todayIst());
  const [from, setFrom] = useState(initial.from);
  const [to, setTo] = useState(initial.to);
  const [pending, setPending] = useState(false);
  const [search, setSearch] = useState('');
  const [applied, setApplied] = useState<Params | null>({ from: initial.from, to: initial.to });
  const problem = rangeProblem(from, to);
  const report = useReport<OnLeaveReport>('on-leave', applied);

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-lg">Who is on leave</CardTitle>
        <CardDescription>Everyone with leave between two dates. A leave that starts before or ends after the period is counted only for the days inside it.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <form className="flex flex-wrap items-end gap-3" onSubmit={e => { e.preventDefault(); if (!problem) setApplied({ from, to, pending, search: search.trim() || null }); }}>
          <div className="space-y-1">
            <span className="text-xs font-medium text-muted-foreground">From</span>
            <Input aria-label="From date" type="date" value={from} onChange={e => setFrom(e.target.value)} className="w-44" />
          </div>
          <div className="space-y-1">
            <span className="text-xs font-medium text-muted-foreground">To</span>
            <Input aria-label="To date" type="date" value={to} onChange={e => setTo(e.target.value)} className="w-44" />
          </div>
          <div className="min-w-40 flex-1 space-y-1">
            <span className="text-xs font-medium text-muted-foreground">Employee</span>
            <Input aria-label="Search by name or code" placeholder="Name or code" value={search} onChange={e => setSearch(e.target.value)} />
          </div>
          <label className="flex items-center gap-2 pb-2 text-sm">
            <Checkbox checked={pending} onCheckedChange={v => setPending(v === true)} />
            Include pending requests
          </label>
          <Button type="submit" disabled={problem !== null}>Show</Button>
          <DownloadButton path="/leave/reports/on-leave/download" params={applied ?? {}} fallback="leave-report.xlsx" disabled={applied === null || !report.data || report.data.rows.length === 0} />
        </form>
        {problem && <p className="text-sm text-destructive" data-testid="range-problem">{problem}</p>}
        {report.isLoading && <Loading />}
        {report.isError && <Alert variant="destructive"><AlertDescription>{errorText(report.error)}</AlertDescription></Alert>}
        {report.data && <OnLeaveView report={report.data} />}
      </CardContent>
    </Card>
  );
}

// ── Daily attendance register ────────────────────────────────────────────────

export function AttendanceRegisterView({ report }: { report: AttendanceRegister }) {
  if (report.rows.length === 0) return <p className="py-6 text-center text-sm text-muted-foreground" data-testid="report-empty">Nobody matches these filters in {monthText(report.month)}.</p>;
  const sum = (pick: (r: AttendanceRegister['rows'][number]) => number) => report.rows.reduce((s, r) => s + pick(r), 0);
  return (
    <div className="space-y-3" data-testid="attendance-register">
      <Truncated show={report.truncated} />
      <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs" data-testid="register-legend">
        {(['P', 'L', 'V', 'N', 'O'] as const).map(k => (
          <li key={k} className="flex items-center gap-1.5">
            <span className={`inline-flex h-5 w-5 items-center justify-center rounded font-semibold ${CELL_CLASS[k]}`}>{k === 'O' ? '\u00b7' : k}</span>{STATUS_WORDS[k]}
          </li>
        ))}
        <li className="flex items-center gap-1.5"><span className="inline-flex h-5 w-5 items-center justify-center rounded font-semibold">{'\u00bd'}</span>Half a day of approved leave</li>
      </ul>
      <div className="overflow-x-auto rounded-md border">
        <table className="w-max min-w-full border-collapse text-xs">
          <thead>
            <tr className="bg-muted/50">
              <th className="sticky left-0 z-10 min-w-48 bg-muted px-2 py-2 text-left font-medium">Employee</th>
              {report.days.map(d => (
                <th key={d.date} className={`w-8 min-w-8 px-0.5 py-1 text-center font-medium ${d.notice ? 'bg-muted' : ''}`} title={d.notice ? `${d.date.slice(8, 10)}: ${d.notice.name}` : undefined}>
                  <div>{d.day}</div><div className="text-[10px] font-normal text-muted-foreground">{['S', 'M', 'T', 'W', 'T', 'F', 'S'][d.weekday]}</div>
                </th>
              ))}
              {['Present', 'Late', 'Leave', 'No check-in', 'Missing out'].map(h => <th key={h} className="px-2 py-2 text-center font-medium">{h}</th>)}
            </tr>
          </thead>
          <tbody>
            {report.rows.map(r => (
              <tr key={r.employeeId} className="border-t" data-testid="register-employee-row">
                <td className="sticky left-0 z-10 bg-card px-2 py-1.5">
                  <div className="font-medium">{r.employeeName}{!r.active && <Badge variant="outline" className="ml-2">Inactive</Badge>}</div>
                  <div className="text-muted-foreground">{r.employeeCode}{r.campusName ? ` \u00b7 ${r.campusName}` : ''}</div>
                </td>
                {r.cells.map((c, i) => (
                  <td key={i} className="p-0.5 text-center" title={cellTitle(c, report.days[i])}>
                    <span
                      data-testid="register-cell" data-status={c.status ?? ''} aria-label={cellTitle(c, report.days[i])}
                      className={`inline-flex h-6 w-7 items-center justify-center rounded font-semibold ${c.status ? CELL_CLASS[c.status] : ''}`}
                    >{cellText(c)}</span>
                  </td>
                ))}
                <td className="px-2 text-center tabular-nums">{r.totals.present}</td>
                <td className="px-2 text-center tabular-nums">{r.totals.late}</td>
                <td className="px-2 text-center tabular-nums">{num(r.totals.leaveDays)}</td>
                <td className="px-2 text-center tabular-nums">{r.totals.noCheckIn}</td>
                <td className="px-2 text-center tabular-nums">{r.totals.missingCheckOut}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="border-t bg-muted/40 font-semibold" data-testid="register-total">
              <td className="sticky left-0 z-10 bg-muted px-2 py-1.5">Total, {rowsText(report.rows.length)}</td>
              {report.days.map(d => <td key={d.date} />)}
              <td className="px-2 text-center tabular-nums">{sum(r => r.totals.present)}</td>
              <td className="px-2 text-center tabular-nums">{sum(r => r.totals.late)}</td>
              <td className="px-2 text-center tabular-nums">{num(sum(r => r.totals.leaveDays))}</td>
              <td className="px-2 text-center tabular-nums">{sum(r => r.totals.noCheckIn)}</td>
              <td className="px-2 text-center tabular-nums">{sum(r => r.totals.missingCheckOut)}</td>
            </tr>
          </tfoot>
        </table>
      </div>
      <p className="text-xs text-muted-foreground">
        A day with no check-in (N) is not an absence: nobody is marked absent automatically, and a person decides what it means. Hover over a box for the check-in and check-out times.
        The Excel file has this grid and a second sheet listing every day with its times.
      </p>
    </div>
  );
}

function AttendanceRegisterTab() {
  const years = useAcademicYears();
  const [month, setMonth] = useState<string>(todayIst().slice(0, 7));
  const [search, setSearch] = useState('');
  const [applied, setApplied] = useState<Params | null>({ month: todayIst().slice(0, 7) });
  const report = useReport<AttendanceRegister>('attendance-register', applied);
  const current = todayIst().slice(0, 7);
  const options = Array.from(new Set([...(years.data ?? []).flatMap(y => yearMonths(y.startDate, y.endDate)), month])).filter(m => m <= current).sort().reverse();

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-lg">Daily attendance register</CardTitle>
        <CardDescription>Every employee against every day of a month: on time, late, on leave, no check-in. This is the sheet to print or keep at month end.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <form className="flex flex-wrap items-end gap-3" onSubmit={e => { e.preventDefault(); setApplied({ month, search: search.trim() || null }); }}>
          <div className="w-48 space-y-1">
            <span className="text-xs font-medium text-muted-foreground">Month</span>
            <Select value={month} onValueChange={setMonth}>
              <SelectTrigger aria-label="Month"><SelectValue /></SelectTrigger>
              <SelectContent>{options.map(m => <SelectItem key={m} value={m}>{monthText(m)}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div className="min-w-48 flex-1 space-y-1">
            <span className="text-xs font-medium text-muted-foreground">Employee</span>
            <Input aria-label="Search by name or code" placeholder="Name or code" value={search} onChange={e => setSearch(e.target.value)} />
          </div>
          <Button type="submit">Show</Button>
          <DownloadButton path="/leave/reports/attendance-register/download" params={applied ?? {}} fallback="attendance-register.xlsx" disabled={applied === null || !report.data || report.data.rows.length === 0} />
        </form>
        {report.isLoading && <Loading />}
        {report.isError && <Alert variant="destructive"><AlertDescription>{errorText(report.error)}</AlertDescription></Alert>}
        {report.data && <AttendanceRegisterView report={report.data} />}
      </CardContent>
    </Card>
  );
}

export default function LeaveReportsPage() {
  const me = useMe();
  // The reports start loading at once, side by side with the access check; an access problem replaces the page.
  if (me.isError) return <AccessMessage error={me.error} />;
  return (
    <div className="space-y-6">
      <PageHeader title="Leave and attendance reports" subtitle="See each report here and download it as an Excel file. Personal reasons for leave are never included." trail={[{ label: 'Leave' }, { label: 'Leave and attendance reports' }]} />
      <Tabs defaultValue="register">
        <TabsList>
          <TabsTrigger value="register">Leave register</TabsTrigger>
          <TabsTrigger value="monthly">Monthly summary</TabsTrigger>
          <TabsTrigger value="onleave">Who is on leave</TabsTrigger>
          <TabsTrigger value="attendance">Attendance register</TabsTrigger>
        </TabsList>
        <TabsContent value="register" className="mt-4"><RegisterTab /></TabsContent>
        <TabsContent value="monthly" className="mt-4"><MonthlyTab /></TabsContent>
        <TabsContent value="onleave" className="mt-4"><OnLeaveTab /></TabsContent>
        <TabsContent value="attendance" className="mt-4"><AttendanceRegisterTab /></TabsContent>
      </Tabs>
    </div>
  );
}
