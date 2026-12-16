import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  AlertTriangle, CalendarDays, Camera, CheckCircle2, ChevronLeft, ChevronRight, ClipboardList, Clock, MessageSquareWarning, Plane, RefreshCw, Timer, UserCheck, UserX, Users,
} from 'lucide-react';
import { Link } from 'wouter';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { cn } from '@/lib/utils';
import { adminGet, adminPost, ApiError, type Dashboard, type FeedEvent, type MonthView } from './api';
import {
  AlertProblems, ExceptionsList, FeedList, OnLeaveList, PendingList, PermissionsList, UnmarkedList,
} from './dashboard-lists';
import {
  attendanceSegments, attentionTotal, campusRate, checkInRate, istMinutes, noticeFor, permissionActive, rateTone, type Attention, type Tone,
} from './dashboard-stats';
import { Kpi, LeaveCalendarCard, MiniBar, MonthGlanceCard, OnLeaveTodayList, StatusBar, toneText, UpcomingLeavesList } from './dashboard-widgets';
import { stepDate } from './month-glance';
import { formatDay, formatTime, newEventIds } from './dashboard-helpers';
import { dayLabel } from './leave-calendar';
import { AccessMessage } from './setup';
import { keys, useMe } from './use-attendance';

type Tab = 'feed' | 'unmarked' | 'leave' | 'exceptions' | 'review' | 'alerts';

const NOTICE_STYLE: Record<Tone, string> = {
  good: 'border-emerald-500/40 bg-emerald-500/10',
  warn: 'border-amber-500/40 bg-amber-500/10',
  bad: 'border-red-500/40 bg-red-500/10',
  info: 'border-sky-500/40 bg-sky-500/10',
  neutral: 'border-border bg-muted/40',
};

const GLANCE_KEY = 'attendance.glanceOpen';
const readGlanceOpen = (): boolean => { try { return typeof window !== 'undefined' && window.localStorage.getItem(GLANCE_KEY) === '1'; } catch { return false; } };
const saveGlanceOpen = (open: boolean): void => { try { window.localStorage.setItem(GLANCE_KEY, open ? '1' : '0'); } catch { /* a private window cannot remember it: harmless */ } };

/** The dashboard body, given data. Separate from the page so it can be tested without a network. */
export function DashboardView(props: { data: Dashboard; fresh: Set<string>; tab: Tab; onTab(tab: Tab): void; onPickDate?(date: string): void; canCorrect?: boolean }) {
  const { data, fresh, tab, onTab, onPickDate, canCorrect = false } = props;
  const isToday = data.isToday;
  const when = isToday ? 'today' : 'that day';
  const s = data.summary;
  const leave = data.leave;
  const failed = data.alertProblems.filter(p => p.status === 'FAILED').length;
  const rate = checkInRate(s);
  const { segments, total } = attendanceSegments(s);
  const notice = noticeFor(leave.notice, s);
  const attention: Attention = { leave: leave.pendingLeave, permission: leave.pendingPermission, review: s.pendingReview, exceptions: s.openExceptions, failedAlerts: failed };
  const needs = attentionTotal(attention);
  const nowMinutes = istMinutes(data.serverTime);
  const awayNow = leave.permissionsToday.filter(p => permissionActive(p, nowMinutes)).length;
  const [month, setMonth] = useState(data.workDate.slice(0, 7));
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const [glanceMonth, setGlanceMonth] = useState(data.viewDate.slice(0, 7));
  const [glanceOpen, setGlanceOpen] = useState(readGlanceOpen);
  const glance = useQuery({
    queryKey: keys.month(glanceMonth),
    queryFn: () => adminGet<MonthView>(`/dashboard/month?month=${glanceMonth}`),
    enabled: glanceOpen,
    staleTime: glanceMonth === data.workDate.slice(0, 7) ? 30_000 : 10 * 60_000,
    retry: false,
  });

  return (
    <div className="space-y-6">
      {data.warnings.length > 0 && (
        <div className="space-y-2" data-testid="warnings">
          {data.warnings.map(w => (
            <Alert key={w}>
              <AlertTriangle className="h-4 w-4" />
              <AlertDescription>{w} <Link href="/attendance/setup" className="font-medium underline underline-offset-4">Open setup</Link></AlertDescription>
            </Alert>
          ))}
        </div>
      )}

      {!isToday && (
        <Alert data-testid="past-day-banner">
          <CalendarDays className="h-4 w-4" />
          <AlertDescription>
            You are looking at <strong>{dayLabel(data.viewDate)}</strong>, a past day. These are that day's numbers and they do not update.
            "Needs your attention" is as of now.{' '}
            {onPickDate && <button type="button" className="font-medium underline underline-offset-4" onClick={() => onPickDate(data.workDate)}>Back to today</button>}
          </AlertDescription>
        </Alert>
      )}

      {notice && (
        <div className={cn('flex items-start gap-3 rounded-xl border p-4', NOTICE_STYLE[notice.tone])} data-testid="day-notice" role="status">
          <CalendarDays className="mt-0.5 h-5 w-5 shrink-0 text-muted-foreground" />
          <div><p className="font-semibold">{notice.title}</p><p className="text-sm text-muted-foreground">{notice.body}</p></div>
        </div>
      )}

      <Card data-testid="hero">
        <CardContent className="grid gap-6 p-6 md:grid-cols-[auto_1fr] md:items-center md:gap-10">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Checked in</p>
            <p className={cn('text-6xl font-bold leading-none tabular-nums', toneText(rateTone(rate)))} data-testid="hero-rate">{rate === null ? '—' : `${rate}%`}</p>
            <p className="mt-2 text-sm text-muted-foreground">
              {rate === null ? (isToday ? 'Nobody is expected to check in today' : 'Nobody was expected to check in that day') : `${s.present} of ${s.expected} expected`}
            </p>
          </div>
          <StatusBar segments={segments} total={total} />
        </CardContent>
      </Card>

      <section aria-label="Today" className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        <Kpi label="Expected" value={s.expected} hint={isToday ? "should check in today" : "were expected"} icon={Users} />
        <Kpi label="Present" value={s.present} hint="checked in" icon={UserCheck} tone="good" colourWhenAboveZero={false} />
        <Kpi label="Late" value={s.late} hint="after the grace period" icon={Clock} tone="warn" />
        <Kpi label="Unmarked" value={s.unmarked} hint="no check-in yet" icon={UserX} tone="warn" onClick={() => onTab('unmarked')} />
        <Kpi label="On leave" value={s.onLeave} hint={isToday ? "approved for today" : "approved that day"} icon={Plane} tone="info" colourWhenAboveZero={false} onClick={() => onTab('leave')} />
        <Kpi label="On permission" value={leave.permissionsToday.length} hint={isToday && awayNow > 0 ? `${awayNow} away right now` : isToday ? 'approved for today' : 'approved that day'} icon={Timer} tone="info" colourWhenAboveZero={false} onClick={() => onTab('leave')} />
      </section>

      <section aria-label="Needs your attention" className="space-y-3">
        <div className="flex items-center gap-3">
          <h2 className="text-lg font-semibold">Needs your attention{!isToday && <span className="ml-2 text-sm font-normal text-muted-foreground">as of now</span>}</h2>
          {needs === 0
            ? <Badge className="gap-1 bg-emerald-600 hover:bg-emerald-600" data-testid="all-clear"><CheckCircle2 className="h-3.5 w-3.5" />All clear</Badge>
            : <Badge variant="secondary" data-testid="attention-count">{needs} to look at</Badge>}
        </div>
        <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
          <Kpi label="Leave to approve" value={leave.pendingLeave} hint="waiting for the Director" icon={ClipboardList} tone="warn" href="/leave/requests" />
          <Kpi label="Permissions to approve" value={leave.pendingPermission} hint="waiting for the Director" icon={ClipboardList} tone="warn" href="/leave/requests" />
          <Kpi label="Needs review" value={s.pendingReview} hint="selfies to check" icon={Camera} tone="warn" onClick={() => onTab('review')} />
          <Kpi label="Open exceptions" value={s.openExceptions} hint="location or link problems" icon={AlertTriangle} tone="bad" onClick={() => onTab('exceptions')} />
          <Kpi label="Failed alerts" value={failed} hint="WhatsApp not sent" icon={MessageSquareWarning} tone="bad" onClick={() => onTab('alerts')} />
        </div>
      </section>

      <Card data-testid="glance-card">
        <CardHeader className="flex-row items-center justify-between space-y-0 pb-2">
          <CardTitle className="text-lg">Month at a glance</CardTitle>
          <Button type="button" variant="outline" size="sm" aria-expanded={glanceOpen} data-testid="glance-toggle" onClick={() => { setGlanceOpen(o => { saveGlanceOpen(!o); return !o; }); }}>
            {glanceOpen ? 'Hide' : 'Show the month'}
          </Button>
        </CardHeader>
        {glanceOpen && (
          <CardContent>
            <MonthGlanceCard
              view={glance.data} loading={glance.isLoading} failed={glance.isError} month={glanceMonth} today={data.workDate}
              viewDate={data.viewDate} onMonth={setGlanceMonth} onPick={date => onPickDate?.(date)}
            />
          </CardContent>
        )}
      </Card>

      <div className="grid gap-6 lg:grid-cols-3">
        {data.campuses.length > 0 && (
          <Card className="lg:col-span-2" data-testid="campus-card">
            <CardHeader className="pb-2"><CardTitle className="text-lg">By campus</CardTitle></CardHeader>
            <CardContent>
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Campus</TableHead><TableHead className="text-center">Expected</TableHead><TableHead className="text-center">Present</TableHead>
                      <TableHead className="text-center">Late</TableHead><TableHead className="text-center">Unmarked</TableHead><TableHead className="text-center">On leave</TableHead>
                      <TableHead className="w-28">Checked in</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {data.campuses.map(c => {
                      const r = campusRate(c);
                      return (
                        <TableRow key={c.campusId} data-testid="campus-row">
                          <TableCell className="font-medium">{c.campusName}</TableCell>
                          <TableCell className="text-center tabular-nums">{c.expected}</TableCell>
                          <TableCell className="text-center tabular-nums">{c.present}</TableCell>
                          <TableCell className="text-center tabular-nums">{c.late}</TableCell>
                          <TableCell className="text-center tabular-nums">{c.unmarked}</TableCell>
                          <TableCell className="text-center tabular-nums">{c.onLeave}</TableCell>
                          <TableCell>
                            <div className="flex items-center gap-2"><MiniBar value={c.present} of={c.expected} tone={rateTone(r)} /><span className="w-9 text-xs tabular-nums text-muted-foreground">{r === null ? '—' : `${r}%`}</span></div>
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>
            </CardContent>
          </Card>
        )}

        <Card className={data.campuses.length === 0 ? 'lg:col-span-3' : undefined} data-testid="calendar-card">
          <CardHeader className="pb-2"><CardTitle className="text-lg">Leave calendar</CardTitle></CardHeader>
          <CardContent>
            <LeaveCalendarCard calendar={leave.calendar} today={data.workDate} month={month} onMonth={setMonth} selected={selectedDate} onSelect={setSelectedDate} />
          </CardContent>
        </Card>
      </div>

      <div className="grid gap-6 md:grid-cols-2">
        <Card data-testid="onleave-card">
          <CardHeader className="pb-2"><CardTitle className="text-lg">{isToday ? 'On leave today' : `On leave on ${dayLabel(data.viewDate)}`}</CardTitle></CardHeader>
          <CardContent><OnLeaveTodayList items={leave.onLeave} onMore={() => onTab('leave')} /></CardContent>
        </Card>
        <Card data-testid="upcoming-card">
          <CardHeader className="pb-2"><CardTitle className="text-lg">{selectedDate ? 'Leave on this date' : 'Upcoming leaves'}</CardTitle></CardHeader>
          <CardContent><UpcomingLeavesList calendar={leave.calendar} today={data.workDate} selected={selectedDate} onClear={() => setSelectedDate(null)} /></CardContent>
        </Card>
      </div>

      <Tabs value={tab} onValueChange={v => onTab(v as Tab)}>
        <TabsList className="h-auto w-full flex-wrap justify-start sm:w-auto">
          <TabsTrigger value="feed">Live feed</TabsTrigger>
          <TabsTrigger value="unmarked">Unmarked ({s.unmarked})</TabsTrigger>
          <TabsTrigger value="leave">On leave ({leave.onLeave.length})</TabsTrigger>
          <TabsTrigger value="exceptions">Exceptions ({s.openExceptions})</TabsTrigger>
          <TabsTrigger value="review">Needs review ({s.pendingReview})</TabsTrigger>
          <TabsTrigger value="alerts">
            Alert problems ({data.alertProblems.length}){failed > 0 && <Badge variant="destructive" className="ml-2">{failed} failed</Badge>}
          </TabsTrigger>
        </TabsList>
        <Card className="mt-4">
          <CardContent className="pt-6">
            <TabsContent value="feed" className="mt-0"><FeedList events={data.feed} fresh={fresh} /></TabsContent>
            <TabsContent value="unmarked" className="mt-0"><UnmarkedList date={isToday ? null : data.viewDate} canCorrect={canCorrect} /></TabsContent>
            <TabsContent value="leave" className="mt-0 space-y-6">
              <OnLeaveList items={leave.onLeave} />
              <div>
                <h3 className="mb-2 text-sm font-semibold">{isToday ? 'Permission today' : 'Permission that day'}</h3>
                <PermissionsList items={leave.permissionsToday} nowMinutes={nowMinutes} />
              </div>
            </TabsContent>
            <TabsContent value="exceptions" className="mt-0"><ExceptionsList canCorrect={canCorrect} /></TabsContent>
            <TabsContent value="review" className="mt-0"><PendingList /></TabsContent>
            <TabsContent value="alerts" className="mt-0">
              <p className="mb-3 text-sm text-muted-foreground">WhatsApp messages that failed to send, or are still being retried. They are never lost.</p>
              <AlertProblems items={data.alertProblems} canAct={canCorrect} />
            </TabsContent>
          </CardContent>
        </Card>
      </Tabs>
    </div>
  );
}

/** Pick the day to look at: back and forward a day, a date box, and a way back to today. Never a future day. */
export function DayPicker(props: { today: string | null; value: string; onChange(date: string): void }) {
  const { today, value, onChange } = props;
  const atToday = today !== null && value === today;
  return (
    <div className="flex items-center gap-1" data-testid="day-picker">
      <Button type="button" variant="outline" size="icon" className="h-8 w-8" aria-label="Previous day" disabled={!value} onClick={() => onChange(stepDate(value, -1))}><ChevronLeft className="h-4 w-4" /></Button>
      <input
        type="date" aria-label="Day to show" value={value} max={today ?? undefined}
        onChange={e => { if (e.target.value && (!today || e.target.value <= today)) onChange(e.target.value); }}
        className="h-8 rounded-md border bg-background px-2 text-sm text-foreground"
      />
      <Button type="button" variant="outline" size="icon" className="h-8 w-8" aria-label="Next day" disabled={!value || atToday} onClick={() => onChange(stepDate(value, 1))}><ChevronRight className="h-4 w-4" /></Button>
      <Button type="button" variant={atToday ? 'secondary' : 'outline'} size="sm" disabled={atToday || today === null} onClick={() => today && onChange(today)}>Today</Button>
    </div>
  );
}

/** How often the open dashboard refreshes today's numbers. Every refresh is about a dozen database queries, so not too often. */
export const POLL_MS = 15_000;

export default function AttendanceDashboardPage() {
  const me = useMe();
  const [tab, setTab] = useState<Tab>('feed');
  // null means today. A picked day is looked at, not watched: no live updates.
  const [date, setDate] = useState<string | null>(null);
  const dash = useQuery({
    queryKey: keys.dashboardDay(date),
    queryFn: () => adminGet<Dashboard>(date ? `/dashboard?date=${date}` : '/dashboard'),
    // Not held back by the access check: both start together, and an access problem shows below.
    refetchInterval: date === null ? POLL_MS : false,
    refetchIntervalInBackground: false,   // no polling while the tab is hidden
    retry: false,
  });

  // The background housekeeping (retries, missing check-outs, summaries) is its own call, so the numbers never wait for it.
  useEffect(() => {
    if (date !== null) return undefined;
    const tick = () => { if (typeof document === 'undefined' || !document.hidden) void adminPost('/dashboard/tick', {}).catch(() => undefined); };
    tick();
    const timer = setInterval(tick, 60_000);
    return () => clearInterval(timer);
  }, [date]);

  // Highlight new arrivals for a few seconds, and announce them for screen readers.
  const previous = useRef<FeedEvent[] | undefined>(undefined);
  const [fresh, setFresh] = useState<Set<string>>(new Set());
  const [announcement, setAnnouncement] = useState('');
  useEffect(() => {
    const data = dash.data;
    if (!data) return;
    const ids = newEventIds(previous.current, data.feed);
    previous.current = data.feed;
    if (ids.size === 0) return;
    setFresh(ids);
    const latest = data.feed.find(e => ids.has(e.id));
    if (latest) setAnnouncement(`${latest.employeeName} ${latest.eventType === 'IN' ? 'checked in' : 'checked out'}`);
    const timer = setTimeout(() => setFresh(new Set()), 8_000);
    return () => clearTimeout(timer);
  }, [dash.data]);

  if (me.isError) return <AccessMessage error={me.error} />;
  if (dash.isError && dash.error instanceof ApiError && (dash.error.status === 403 || dash.error.status === 404)) return <AccessMessage error={dash.error} />;

  return (
    <div className="space-y-6" data-testid="page-attendance-dashboard">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-3xl font-bold tracking-tight">{date === null ? 'Attendance today' : 'Attendance on a past day'}</h1>
          <p className="mt-1 text-muted-foreground">
            {dash.data ? formatDay(dash.data.viewDate) : 'Loading…'}{date === null ? ' · updates automatically every few seconds' : ''}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
          <DayPicker today={dash.data?.workDate ?? null} value={date ?? dash.data?.workDate ?? ''} onChange={d => setDate(dash.data && d === dash.data.workDate ? null : d)} />
          {dash.dataUpdatedAt > 0 && <span>Updated {formatTime(new Date(dash.dataUpdatedAt).toISOString())}</span>}
          <Button variant="outline" size="sm" onClick={() => void dash.refetch()} disabled={dash.isFetching}>
            <RefreshCw className={cn('mr-2 h-4 w-4', dash.isFetching && 'animate-spin')} />Refresh
          </Button>
        </div>
      </div>

      <p className="sr-only" aria-live="polite">{announcement}</p>

      {dash.isError && (
        <Alert variant="destructive" role="alert">
          <AlertTitle>Connection problem</AlertTitle>
          <AlertDescription>{dash.data ? 'Showing the last update. Trying again…' : 'Could not load the dashboard. Trying again…'}</AlertDescription>
        </Alert>
      )}

      {dash.isLoading ? (
        <div className="space-y-4"><Skeleton className="h-24 w-full" /><Skeleton className="h-64 w-full" /></div>
      ) : dash.data ? (
        <DashboardView data={dash.data} fresh={fresh} tab={tab} onTab={setTab} canCorrect={me.data?.role === 'DIRECTOR'} onPickDate={d => { setDate(dash.data && d === dash.data.workDate ? null : d); window.scrollTo({ top: 0, behavior: 'smooth' }); }} />
      ) : null}
      {dash.data && dash.data.alertMode !== 'individual' && (
        <AlertModeNote mode={dash.data.alertMode} />
      )}
    </div>
  );
}

function AlertModeNote({ mode }: { mode: string }) {
  return (
    <p className="text-xs text-muted-foreground">
      Director WhatsApp alerts are in &quot;{mode === 'digest' ? 'summary' : 'only problems'}&quot; mode. Everything still appears here.{' '}
      <Link href="/attendance/setup" className="underline underline-offset-4">Change in setup</Link>.
    </p>
  );
}
