import type { ComponentType } from 'react';
import { Link } from 'wouter';
import { cn } from '@/lib/utils';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Button } from '@/components/ui/button';
import type { LeaveCalendar, MonthView, OnLeaveItem } from './api';
import { canGoForward, dayCell, monthTotals } from './month-glance';
import { dayLabel, distinctPeople, monthGrid, monthLabel, peopleByDate, rangeText, shiftMonth, upcomingLeaves, windowMonths } from './leave-calendar';
import { percentOf, type Segment, type SegmentKey, type Tone } from './dashboard-stats';

/** The building blocks of the dashboard: cards, the one-line status bar, and the small charts. */

const TONE: Record<Tone, { bar: string; icon: string; value: string }> = {
  good: { bar: 'bg-emerald-500', icon: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400', value: 'text-emerald-600 dark:text-emerald-400' },
  warn: { bar: 'bg-amber-500', icon: 'bg-amber-500/10 text-amber-600 dark:text-amber-400', value: 'text-amber-600 dark:text-amber-400' },
  bad: { bar: 'bg-red-500', icon: 'bg-red-500/10 text-red-600 dark:text-red-400', value: 'text-red-600 dark:text-red-400' },
  info: { bar: 'bg-sky-500', icon: 'bg-sky-500/10 text-sky-600 dark:text-sky-400', value: 'text-sky-600 dark:text-sky-400' },
  neutral: { bar: 'bg-slate-400', icon: 'bg-muted text-muted-foreground', value: 'text-foreground' },
};

export const SEGMENT_STYLE: Record<SegmentKey, { bar: string; dot: string }> = {
  onTime: { bar: 'bg-emerald-500', dot: 'bg-emerald-500' },
  late: { bar: 'bg-amber-500', dot: 'bg-amber-500' },
  unmarked: { bar: 'bg-slate-300 dark:bg-slate-600', dot: 'bg-slate-400' },
  onLeave: { bar: 'bg-sky-500', dot: 'bg-sky-500' },
};

type Icon = ComponentType<{ className?: string }>;

const slug = (label: string) => label.toLowerCase().replace(/\s+/g, '-');

/**
 * One headline number. The coloured edge and icon give the tone; the number turns the same colour only
 * when it is something to look at (above zero), so a calm dashboard stays calm.
 */
export function Kpi(props: {
  label: string; value: number; hint?: string; icon: Icon; tone?: Tone; colourWhenAboveZero?: boolean;
  onClick?: () => void; href?: string;
}) {
  const { label, value, hint, icon: IconCmp, tone = 'neutral', colourWhenAboveZero = tone === 'warn' || tone === 'bad', onClick, href } = props;
  const t = TONE[tone];
  const body = (
    <>
      <span className={cn('absolute inset-y-0 left-0 w-1', t.bar)} aria-hidden="true" />
      <span className="flex items-start justify-between gap-2">
        <span className="min-w-0">
          <span className="block text-xs font-semibold uppercase tracking-wide text-muted-foreground">{label}</span>
          <span className={cn('mt-1 block text-3xl font-bold leading-none tabular-nums', (!colourWhenAboveZero || value > 0) && t.value)}>{value}</span>
          {hint && <span className="mt-1.5 block text-xs text-muted-foreground">{hint}</span>}
        </span>
        <span className={cn('flex h-9 w-9 shrink-0 items-center justify-center rounded-full', t.icon)}><IconCmp className="h-[18px] w-[18px]" /></span>
      </span>
    </>
  );
  const classes = 'relative block w-full overflow-hidden rounded-xl border bg-card p-4 pl-5 text-left shadow-sm';
  const testId = `tile-${slug(label)}`;
  if (href) return <Link href={href} className={cn(classes, 'transition-colors hover:bg-accent')} data-testid={testId}>{body}</Link>;
  if (onClick) return <button type="button" onClick={onClick} className={cn(classes, 'transition-colors hover:bg-accent')} data-testid={testId}>{body}</button>;
  return <div className={classes} data-testid={testId}>{body}</div>;
}

/** Everyone today in one bar: on time, late, not yet checked in, on leave. Numbers are in the legend too. */
export function StatusBar({ segments, total }: { segments: Segment[]; total: number }) {
  const described = segments.filter(s => s.value > 0).map(s => `${s.value} ${s.label.toLowerCase()}`).join(', ');
  return (
    <div className="space-y-3">
      <div
        role="img" aria-label={total === 0 ? 'Nobody to show today' : `Out of ${total}: ${described}`}
        className="flex h-4 w-full overflow-hidden rounded-full bg-muted" data-testid="status-bar"
      >
        {segments.filter(s => s.value > 0).map(s => (
          <div key={s.key} className={cn('h-full transition-all', SEGMENT_STYLE[s.key].bar)} style={{ width: `${s.percent}%` }} title={`${s.label}: ${s.value}`} />
        ))}
      </div>
      <ul className="flex flex-wrap gap-x-5 gap-y-1.5 text-sm" data-testid="status-legend">
        {segments.map(s => (
          <li key={s.key} className="flex items-center gap-2">
            <span className={cn('h-2.5 w-2.5 rounded-full', SEGMENT_STYLE[s.key].dot)} aria-hidden="true" />
            <span className="text-muted-foreground">{s.label}</span>
            <span className="font-semibold tabular-nums">{s.value}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** A small horizontal bar for one campus: the share of expected staff who are in. */
export function MiniBar({ value, of, tone = 'good' }: { value: number; of: number; tone?: Tone }) {
  const pct = Math.min(100, percentOf(value, of));
  return (
    <div className="h-1.5 w-24 overflow-hidden rounded-full bg-muted" role="img" aria-label={of === 0 ? 'Nobody expected' : `${pct}% checked in`}>
      <div className={cn('h-full', TONE[tone].bar)} style={{ width: `${pct}%` }} />
    </div>
  );
}

/** A month on one card: each day with leave shows how many people are away, and can be clicked. */
export function LeaveCalendarCard(props: {
  calendar: LeaveCalendar; today: string; month: string; onMonth(month: string): void; selected: string | null; onSelect(date: string | null): void;
}) {
  const { calendar, today, month, onMonth, selected, onSelect } = props;
  const months = windowMonths(calendar.from, calendar.to);
  const byDate = peopleByDate(calendar.items);
  const canBack = months.includes(shiftMonth(month, -1));
  const canForward = months.includes(shiftMonth(month, 1));
  return (
    <div data-testid="leave-calendar" className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <Button type="button" variant="outline" size="icon" className="h-8 w-8" aria-label="Previous month" disabled={!canBack} onClick={() => onMonth(shiftMonth(month, -1))}><ChevronLeft className="h-4 w-4" /></Button>
        <p className="text-sm font-semibold" data-testid="calendar-month">{monthLabel(month)}</p>
        <Button type="button" variant="outline" size="icon" className="h-8 w-8" aria-label="Next month" disabled={!canForward} onClick={() => onMonth(shiftMonth(month, 1))}><ChevronRight className="h-4 w-4" /></Button>
      </div>
      <div className="grid grid-cols-7 gap-1 text-center text-[11px] font-semibold uppercase text-muted-foreground" aria-hidden="true">
        {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map(d => <span key={d}>{d}</span>)}
      </div>
      <div className="grid grid-cols-7 gap-1" role="grid" aria-label={monthLabel(month)}>
        {monthGrid(month).flat().map((date, i) => {
          if (date === null) return <span key={`blank-${i}`} />;
          const count = distinctPeople(byDate.get(date));
          const isToday = date === today;
          const face = cn('flex h-10 flex-col items-center justify-center rounded-md border text-sm tabular-nums',
            isToday && 'ring-2 ring-primary', date < today && count === 0 && 'text-muted-foreground/60');
          const number = <span className="leading-none">{Number(date.slice(8, 10))}</span>;
          if (count === 0) return <div key={date} className={cn(face, 'border-transparent')} data-testid="calendar-day" aria-label={`${dayLabel(date)}${isToday ? ' (today)' : ''}`}>{number}</div>;
          return (
            <button
              key={date} type="button" data-testid="calendar-day" data-marked="true" aria-pressed={selected === date} onClick={() => onSelect(selected === date ? null : date)}
              aria-label={`${dayLabel(date)}: ${count} on leave`}
              className={cn(face, 'transition-colors', selected === date ? 'border-sky-500 bg-sky-500 text-white' : 'border-sky-500/40 bg-sky-500/10 hover:bg-sky-500/20')}
            >
              {number}
              <span className={cn('mt-0.5 text-[10px] font-bold leading-none', selected === date ? 'text-white' : 'text-sky-700 dark:text-sky-300')}>{count}</span>
            </button>
          );
        })}
      </div>
      <p className="text-xs text-muted-foreground">Click a marked date to see who is away.</p>
    </div>
  );
}

const leaveLabel = (i: { leaveType: string; halfDay: boolean; dayMode?: string }) =>
  `${i.leaveType}${i.halfDay ? (i.dayMode === 'FIRST_HALF' ? ' (morning half)' : i.dayMode === 'SECOND_HALF' ? ' (afternoon half)' : ' (half-day)') : ''}`;

/** Who is on leave today. */
export function OnLeaveTodayList({ items, onMore }: { items: OnLeaveItem[]; onMore(): void }) {
  if (items.length === 0) return <p className="text-sm text-muted-foreground">Nobody.</p>;
  return (
    <ul className="space-y-2 text-sm" data-testid="onleave-preview">
      {items.slice(0, 6).map(i => (
        <li key={`${i.employeeId}:${i.startDate}`} className="flex items-center justify-between gap-2">
          <Link href={`/attendance/employees/${i.employeeId}`} className="truncate font-medium hover:underline">{i.employeeName}</Link>
          <span className="shrink-0 text-xs text-muted-foreground">{leaveLabel(i)}</span>
        </li>
      ))}
      {items.length > 6 && <li><button type="button" className="text-xs font-medium text-primary underline-offset-4 hover:underline" onClick={onMore}>and {items.length - 6} more</button></li>}
    </ul>
  );
}

const UPCOMING_SHOWN = 8;

/**
 * Upcoming leave with names and dates. With a date picked on the calendar it lists the people away
 * that day; without one it lists the leaves still to come, soonest first.
 */
export function UpcomingLeavesList(props: { calendar: LeaveCalendar; today: string; selected: string | null; onClear(): void }) {
  const { calendar, today, selected, onClear } = props;
  if (selected) {
    const people = peopleByDate(calendar.items).get(selected) ?? [];
    return (
      <div className="space-y-3" data-testid="upcoming-selected">
        <div className="flex items-center justify-between gap-2">
          <p className="text-sm font-semibold">{dayLabel(selected)}</p>
          <button type="button" className="text-xs font-medium text-primary underline-offset-4 hover:underline" onClick={onClear}>Show all upcoming</button>
        </div>
        {people.length === 0 ? <p className="text-sm text-muted-foreground">Nobody is on leave this day.</p> : (
          <ul className="space-y-2 text-sm">
            {people.map(p => (
              <li key={`${p.employeeId}:${p.startDate}:${p.leaveType}`} className="flex items-start justify-between gap-2" data-testid="upcoming-row">
                <Link href={`/attendance/employees/${p.employeeId}`} className="truncate font-medium hover:underline">{p.employeeName}</Link>
                <span className="shrink-0 text-right text-xs text-muted-foreground">{leaveLabel(p)}<br />{rangeText(p.startDate, p.endDate)}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    );
  }
  const list = upcomingLeaves(calendar.items, today);
  if (list.length === 0) return <p className="text-sm text-muted-foreground" data-testid="upcoming-empty">No leave is planned for the rest of this period.</p>;
  return (
    <ul className="space-y-2 text-sm" data-testid="upcoming-list">
      {list.slice(0, UPCOMING_SHOWN).map(i => (
        <li key={`${i.employeeId}:${i.startDate}:${i.leaveType}:${i.halfDay}`} className="flex items-start justify-between gap-2" data-testid="upcoming-row">
          <Link href={`/attendance/employees/${i.employeeId}`} className="truncate font-medium hover:underline">{i.employeeName}</Link>
          <span className="shrink-0 text-right text-xs text-muted-foreground">{leaveLabel(i)}<br />{rangeText(i.startDate, i.endDate)}</span>
        </li>
      ))}
      {list.length > UPCOMING_SHOWN && (
        <li><Link href="/leave/requests" className="text-xs font-medium text-primary underline-offset-4 hover:underline">and {list.length - UPCOMING_SHOWN} more in Leave Requests</Link></li>
      )}
    </ul>
  );
}

/** The text colour for a tone, for a headline number. */
export const toneText = (tone: Tone): string => TONE[tone].value;

const CELL_TONE: Record<Tone, string> = {
  good: 'border-emerald-500/40 bg-emerald-500/10',
  warn: 'border-amber-500/40 bg-amber-500/15',
  bad: 'border-red-500/40 bg-red-500/15',
  info: 'border-sky-500/40 bg-sky-500/10',
  neutral: 'border-transparent bg-muted/40 text-muted-foreground',
};

/**
 * A month of attendance on one card: each day shows its check-in rate, coloured by how many came; days
 * nobody was expected on say Off (with the holiday name on hover). Click a day to open the dashboard for it.
 */
export function MonthGlanceCard(props: {
  view: MonthView | undefined; loading: boolean; failed: boolean; month: string; today: string;
  viewDate: string; onMonth(month: string): void; onPick(date: string): void;
}) {
  const { view, loading, failed, month, today, viewDate, onMonth, onPick } = props;
  const byDate = new Map((view?.days ?? []).map(d => [d.date, d]));
  const totals = monthTotals(view?.days ?? []);
  return (
    <div data-testid="month-glance" className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <Button type="button" variant="outline" size="icon" className="h-8 w-8" aria-label="Previous month" onClick={() => onMonth(shiftMonth(month, -1))}><ChevronLeft className="h-4 w-4" /></Button>
        <p className="text-sm font-semibold" data-testid="glance-month">{monthLabel(month)}</p>
        <Button type="button" variant="outline" size="icon" className="h-8 w-8" aria-label="Next month" disabled={!canGoForward(month, today)} onClick={() => onMonth(shiftMonth(month, 1))}><ChevronRight className="h-4 w-4" /></Button>
      </div>

      {failed ? <p className="text-sm text-destructive" role="alert">Could not load this month. Please try again.</p> : null}
      {loading && !view ? <p className="py-6 text-center text-sm text-muted-foreground">Loading the month…</p> : (
        <>
          <div className="grid grid-cols-7 gap-1 text-center text-[11px] font-semibold uppercase text-muted-foreground" aria-hidden="true">
            {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map(d => <span key={d}>{d}</span>)}
          </div>
          <div className="grid grid-cols-7 gap-1" role="grid" aria-label={monthLabel(month)}>
            {monthGrid(month).flat().map((date, i) => {
              if (date === null) return <span key={`blank-${i}`} />;
              const day = byDate.get(date);
              const number = Number(date.slice(8, 10));
              if (!day) return <div key={date} className="flex h-14 flex-col items-center justify-center rounded-md text-sm text-muted-foreground/50" data-testid="glance-day" aria-label={`${dayLabel(date)}: not yet`}>{number}</div>;
              const cell = dayCell(day);
              const selected = date === viewDate;
              const label = cell.off
                ? `${dayLabel(date)}: no working day${day.notice ? `, ${day.notice.name}` : ''}`
                : `${dayLabel(date)}: ${cell.rate === null ? 'nobody expected' : `${cell.rate}% checked in`}, ${day.late} late, ${day.onLeave} on leave`;
              return (
                <button
                  key={date} type="button" data-testid="glance-day" aria-label={label} title={label} aria-pressed={selected} onClick={() => onPick(date)}
                  className={cn('flex h-14 flex-col items-center justify-center rounded-md border text-sm tabular-nums transition-colors hover:brightness-95',
                    CELL_TONE[cell.tone], date === today && 'ring-2 ring-primary', selected && 'outline outline-2 outline-offset-1 outline-sky-500')}
                >
                  <span className="leading-none">{number}</span>
                  <span className="mt-1 text-[10px] font-bold leading-none">{cell.off ? 'Off' : cell.rate === null ? '-' : `${cell.rate}%`}</span>
                </button>
              );
            })}
          </div>
          <ul className="flex flex-wrap gap-x-5 gap-y-1 text-xs text-muted-foreground" data-testid="glance-legend">
            <li className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm bg-emerald-500/60" aria-hidden="true" />90% or more checked in</li>
            <li className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm bg-amber-500/70" aria-hidden="true" />60 to 89%</li>
            <li className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm bg-red-500/70" aria-hidden="true" />under 60%</li>
            <li className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm bg-muted-foreground/40" aria-hidden="true" />Off</li>
          </ul>
          {view && (
            <p className="text-sm" data-testid="glance-totals">
              {totals.averageRate === null
                ? 'Nobody was expected to check in on any day so far this month.'
                : <>Over <strong>{totals.workingDays}</strong> working day{totals.workingDays === 1 ? '' : 's'}: <strong>{totals.averageRate}%</strong> of those expected checked in, {totals.lateArrivals} late arrival{totals.lateArrivals === 1 ? '' : 's'}, {totals.leaveDays} person-day{totals.leaveDays === 1 ? '' : 's'} of leave, {totals.noCheckIn} person-day{totals.noCheckIn === 1 ? '' : 's'} with no check-in.</>}
            </p>
          )}
          <p className="text-xs text-muted-foreground">Click a day to see that day on the dashboard. "No check-in" is never an absence: nobody is marked absent automatically.</p>
        </>
      )}
    </div>
  );
}
