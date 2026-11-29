import type { Queryable } from './db';
import { datesBetween, weekdayOf } from '../leave/calendar';
import type { DaySummary } from './rosterStore';
import { EXPECTED_BASE, EXPECTED_FILTER, ON_FULL_LEAVE, forDays } from './expectedSql';
import { monthBounds } from '../leave/reportStore';

/**
 * Looking back: the dashboard for any past day, a month at a glance, and the daily register.
 * Every number comes from the same "expected today" definition and the same day summary the live
 * dashboard uses, so a day looked at here and the same day on the dashboard can never disagree.
 */

/** The largest look-back, so a typed date cannot ask for years of data. */
export const MAX_LOOKBACK_DAYS = 800;

export interface DayNotice { kind: 'HOLIDAY' | 'WEEKLY_OFF' | 'VACATION' | 'SPECIAL_WORKING_DAY' | 'OPTIONAL'; name: string }

export interface MonthDay {
  date: string; weekday: number;
  expected: number; present: number; late: number; unmarked: number; onLeave: number;
  /** Why the day is not a normal working day, from the confirmed calendar for all campuses. */
  notice: DayNotice | null;
}

export interface MonthView { month: string; from: string; to: string; days: MonthDay[] }

const PRIORITY: Record<DayNotice['kind'], number> = { SPECIAL_WORKING_DAY: 0, HOLIDAY: 1, WEEKLY_OFF: 2, VACATION: 3, OPTIONAL: 4 };

/** The calendar entry (for all campuses) that explains each day of a range. One query for the whole range. */
export async function noticesBetween(q: Queryable, from: string, to: string): Promise<Map<string, DayNotice>> {
  const { rows } = await q.query<{ kind: DayNotice['kind']; name: string; s: string; e: string }>(
    `select kind, name, to_char(start_date, 'YYYY-MM-DD') as s, to_char(end_date, 'YYYY-MM-DD') as e
       from holidays
      where status = 'CONFIRMED' and campus_id is null and start_date <= $2::date and end_date >= $1::date
      order by id`,
    [from, to],
  );
  const out = new Map<string, DayNotice>();
  for (const d of datesBetween(from, to)) {
    const hits = rows.filter(r => r.s <= d && d <= r.e).sort((a, b) => PRIORITY[a.kind] - PRIORITY[b.kind]);
    if (hits[0]) out.set(d, { kind: hits[0].kind, name: hits[0].name });
  }
  return out;
}

/** Run a function over a list a few at a time, so a month of queries does not flood the database. */
export async function inBatches<T, R>(items: T[], size: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < items.length; i += size) out.push(...await Promise.all(items.slice(i, i + size).map(fn)));
  return out;
}

/** The list of days a whole-month query runs over: $1 = first day, $2 = last day. */
const DAYS = `select g::date as d, extract(dow from g)::smallint as wd from generate_series($1::date, $2::date, interval '1 day') g`;

/** Who is expected on each day of a range: every (day, employee) pair, from the shared definition, in ONE query. */
export async function expectedPairs(q: Queryable, from: string, to: string, employeeId: number | null = null): Promise<{ date: string; employeeId: number }[]> {
  const { rows } = await q.query<{ d: string; employee_id: number }>(
    `with days as (${DAYS})
     select distinct to_char(days.d, 'YYYY-MM-DD') as d, ae.employee_id
       from days
       join attendance_employees ae on true
       join employees e on e.id = ae.employee_id
       join employee_campus_assignments a on a.employee_id = ae.employee_id
       join campuses c on c.id = a.campus_id and c.is_active
      where ${forDays(EXPECTED_FILTER, 'days.d', 'days.wd')} and ($3::int is null or ae.employee_id = $3::int)`,
    [from, to, employeeId],
  );
  return rows.map(r => ({ date: r.d, employeeId: r.employee_id }));
}

/** The day summary for every day of a range in ONE query. Same numbers as getDaySummary for each day. */
async function summariesBetween(q: Queryable, from: string, to: string): Promise<Map<string, DaySummary>> {
  const { rows } = await q.query<{ d: string; expected: number; present: number; late: number; unmarked: number; on_leave: number }>(
    `with days as (${DAYS}),
     expected as (
       select distinct days.d, ae.employee_id
         from days
         join attendance_employees ae on true
         join employees e on e.id = ae.employee_id
         join employee_campus_assignments a on a.employee_id = ae.employee_id
         join campuses c on c.id = a.campus_id and c.is_active
        where ${forDays(EXPECTED_FILTER, 'days.d', 'days.wd')}),
     on_leave as (
       select distinct days.d, ae.employee_id
         from days
         join attendance_employees ae on true
         join employees e on e.id = ae.employee_id
         join employee_campus_assignments a on a.employee_id = ae.employee_id
         join campuses c on c.id = a.campus_id and c.is_active
        where ${forDays(EXPECTED_BASE, 'days.d', 'days.wd')} and ${forDays(ON_FULL_LEAVE, 'days.d', 'days.wd')}),
     ins as (
       select work_date as d, employee_id, punctuality from attendance_events
        where work_date between $1::date and $2::date and event_type = 'IN' and is_valid)
     select to_char(days.d, 'YYYY-MM-DD') as d,
            (select count(*) from expected x where x.d = days.d)::int as expected,
            (select count(*) from ins i where i.d = days.d)::int as present,
            (select count(*) from ins i where i.d = days.d and i.punctuality = 'LATE')::int as late,
            (select count(*) from expected x where x.d = days.d
               and not exists (select 1 from ins i where i.d = x.d and i.employee_id = x.employee_id))::int as unmarked,
            (select count(*) from on_leave l where l.d = days.d)::int as on_leave
       from days order by days.d`,
    [from, to],
  );
  return new Map(rows.map(r => [r.d, { expected: r.expected, present: r.present, late: r.late, unmarked: r.unmarked, onLeave: r.on_leave, openExceptions: 0 }]));
}

/** Each day of a month up to today: how many were expected, present, late, unmarked and on leave. Two queries in all. */
export async function getMonthView(q: Queryable, input: { month: string; today: string }): Promise<MonthView> {
  const { from, to } = monthBounds(input.month);
  const last = to < input.today ? to : input.today;
  if (from > last) return { month: input.month, from, to, days: [] };
  const [notices, summaries] = await Promise.all([noticesBetween(q, from, last), summariesBetween(q, from, last)]);
  const days: MonthDay[] = datesBetween(from, last).map(date => {
    const s = summaries.get(date) ?? { expected: 0, present: 0, late: 0, unmarked: 0, onLeave: 0, openExceptions: 0 };
    return { date, weekday: weekdayOf(date), expected: s.expected, present: s.present, late: s.late, unmarked: s.unmarked, onLeave: s.onLeave, notice: notices.get(date) ?? null };
  });
  return { month: input.month, from, to, days };
}

// ── The daily register ───────────────────────────────────────────────────────

/**
 * What one day looks like for one employee.
 *   P  checked in on time          L  checked in late
 *   V  on approved leave all day   O  not a working day for them (holiday, weekly off, vacation, no shift)
 *   N  expected, but no check-in yet (never an absence: someone decides what it means)
 *   null  a day that has not happened yet (approved leave planned for it is still shown as V)
 */
export type CellStatus = 'P' | 'L' | 'V' | 'O' | 'N';

export interface RegisterCell {
  status: CellStatus | null;
  /** Times in India time, "HH:MM". */
  inTime: string | null; outTime: string | null; lateMinutes: number | null;
  /** Approved leave for half of the day: they still work the other half. */
  halfLeave: boolean;
}

export interface RegisterRow {
  employeeId: number; employeeCode: string; employeeName: string; active: boolean; campusName: string | null;
  cells: RegisterCell[];
  totals: {
    /** Days with a check-in, on time or late. */
    present: number; late: number;
    /** Days of approved leave (a half-day is 0.5). */
    leaveDays: number;
    /** Past working days with no check-in and no full-day leave. */
    noCheckIn: number;
    /** Past days with a check-in but no check-out. */
    missingCheckOut: number;
  };
}

export interface RegisterDay { date: string; day: number; weekday: number; notice: DayNotice | null; future: boolean }

export interface AttendanceRegister { month: string; from: string; to: string; days: RegisterDay[]; rows: RegisterRow[]; truncated: boolean }

const EMPTY: RegisterCell = { status: null, inTime: null, outTime: null, lateMinutes: null, halfLeave: false };

export interface EventFact { employeeId: number; date: string; type: 'IN' | 'OUT'; time: string; punctuality: string; lateMinutes: number | null }
export interface LeaveFact { employeeId: number; date: string; fraction: number }

/** Build one employee's row from the facts. Pure, so every rule is easy to check. */
export function buildRow(
  days: { date: string; future: boolean }[],
  who: { expected: Set<string>; events: EventFact[]; leave: LeaveFact[] },
): { cells: RegisterCell[]; totals: RegisterRow['totals'] } {
  const ins = new Map<string, EventFact>();
  const outs = new Map<string, EventFact>();
  for (const e of who.events) (e.type === 'IN' ? ins : outs).set(e.date, e);
  const leave = new Map(who.leave.map(l => [l.date, l.fraction]));
  const totals = { present: 0, late: 0, leaveDays: 0, noCheckIn: 0, missingCheckOut: 0 };

  const cells = days.map(({ date, future }): RegisterCell => {
    const fraction = leave.get(date) ?? 0;
    const inn = ins.get(date);
    const out = outs.get(date);
    if (fraction > 0) totals.leaveDays = Math.round((totals.leaveDays + fraction) * 100) / 100;
    if (inn) {
      const late = inn.punctuality === 'LATE';
      totals.present += 1;
      if (late) totals.late += 1;
      if (!out && !future) totals.missingCheckOut += 1;
      return { status: late ? 'L' : 'P', inTime: inn.time, outTime: out?.time ?? null, lateMinutes: late ? inn.lateMinutes : null, halfLeave: fraction > 0 && fraction < 1 };
    }
    // Approved leave still to come is shown (it is counted in the totals); anything else about a future day is blank.
    if (fraction >= 1) return { ...EMPTY, status: 'V' };
    if (future) return { ...EMPTY, halfLeave: fraction > 0 && fraction < 1 };
    if (who.expected.has(date)) {
      totals.noCheckIn += 1;
      return { ...EMPTY, status: 'N', halfLeave: fraction > 0 };
    }
    return { ...EMPTY, status: 'O' };
  });
  return { cells, totals };
}

export async function getAttendanceRegister(
  q: Queryable, input: { month: string; today: string; search: string | null; limit?: number; employeeId?: number | null },
): Promise<AttendanceRegister> {
  const only = input.employeeId ?? null;
  const { from, to } = monthBounds(input.month);
  const allDates = datesBetween(from, to);
  const pastDates = allDates.filter(d => d <= input.today);

  // The four independent reads run side by side: who was expected, the check-ins, the leave, the calendar.
  const lastPast = pastDates.length > 0 ? pastDates[pastDates.length - 1] : null;
  const [notices, pairs, ev, lv] = await Promise.all([
    noticesBetween(q, from, to),
    lastPast ? expectedPairs(q, from, lastPast, only) : Promise.resolve([] as { date: string; employeeId: number }[]),
    q.query<{ employee_id: number; work_date: string; event_type: 'IN' | 'OUT'; t: string; punctuality: string; late_minutes: number | null }>(
      `select employee_id, to_char(work_date, 'YYYY-MM-DD') as work_date, event_type,
              to_char(server_ts at time zone 'Asia/Kolkata', 'HH24:MI') as t, punctuality, late_minutes
         from attendance_events where is_valid and work_date between $1::date and $2::date and ($3::int is null or employee_id = $3::int) order by server_ts`,
      [from, to, only],
    ),
    q.query<{ employee_id: number; leave_date: string; fraction: number }>(
      `select d.employee_id, to_char(d.leave_date, 'YYYY-MM-DD') as leave_date, d.fraction::float8 as fraction
         from leave_request_days d join leave_requests r on r.id = d.request_id and r.status = 'APPROVED'
        where d.leave_date between $1::date and $2::date and ($3::int is null or d.employee_id = $3::int)`,
      [from, to, only],
    ),
  ]);
  const days: RegisterDay[] = allDates.map(date => ({
    date, day: Number(date.slice(8, 10)), weekday: weekdayOf(date), notice: notices.get(date) ?? null, future: date > input.today,
  }));
  const expectedByEmployee = new Map<number, Set<string>>();
  for (const p of pairs) {
    if (!expectedByEmployee.has(p.employeeId)) expectedByEmployee.set(p.employeeId, new Set());
    expectedByEmployee.get(p.employeeId)!.add(p.date);
  }
  const eventsBy = new Map<number, EventFact[]>();
  for (const e of ev.rows) {
    if (!eventsBy.has(e.employee_id)) eventsBy.set(e.employee_id, []);
    eventsBy.get(e.employee_id)!.push({ employeeId: e.employee_id, date: e.work_date, type: e.event_type, time: e.t, punctuality: e.punctuality, lateMinutes: e.late_minutes });
  }
  const leaveBy = new Map<number, LeaveFact[]>();
  for (const l of lv.rows) {
    if (!leaveBy.has(l.employee_id)) leaveBy.set(l.employee_id, []);
    leaveBy.get(l.employee_id)!.push({ employeeId: l.employee_id, date: l.leave_date, fraction: l.fraction });
  }

  const ids = [...new Set([...expectedByEmployee.keys(), ...eventsBy.keys(), ...leaveBy.keys()])];
  const limit = Math.min(input.limit ?? 5000, 5000);
  const like = input.search && input.search.trim() ? `%${input.search.trim().slice(0, 60).replace(/[%_\\]/g, m => `\\${m}`)}%` : null;
  const people = ids.length === 0 ? { rows: [] as { id: number; employee_code: string; employee_name: string; status: string; campus_name: string | null }[] } : await q.query<{ id: number; employee_code: string; employee_name: string; status: string; campus_name: string | null }>(
    `select e.id, e.employee_code, e.employee_name, e.status::text as status, pc.name as campus_name
       from employees e
       left join lateral (select c.name from employee_campus_assignments a join campuses c on c.id = a.campus_id
                           where a.employee_id = e.id and a.kind = 'PRIMARY' and a.start_date <= $3::date and (a.end_date is null or a.end_date >= $2::date)
                           order by a.start_date desc limit 1) pc on true
      where e.id = any($1::int[]) and ($4::text is null or e.employee_name ilike $4 or e.employee_code ilike $4)
      order by e.employee_name, e.id
      limit $5`,
    [ids, from, to, like, limit + 1],
  );

  const rows: RegisterRow[] = people.rows.slice(0, limit).map(p => {
    const built = buildRow(days, { expected: expectedByEmployee.get(p.id) ?? new Set(), events: eventsBy.get(p.id) ?? [], leave: leaveBy.get(p.id) ?? [] });
    return { employeeId: p.id, employeeCode: p.employee_code, employeeName: p.employee_name, active: p.status === 'ACTIVE', campusName: p.campus_name, ...built };
  });
  return { month: input.month, from, to, days, rows, truncated: people.rows.length > limit };
}
