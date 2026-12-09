import { findAcademicYearForDate, isOutsideAcademicYear } from '../leave/academicYear';
import { addDays } from '../leave/calendar';
import { writeAudit } from './auditStore';
import { withTransaction, type PoolLike, type Queryable } from './db';
import { isValidDate } from './adminValidation';
import { EXPECTED_BASE, forDays } from './expectedSql';
import { MAX_BACK_DAYS, type Result } from './manualEntry';
import { loadSettings } from './settings';
import { pickShift, type ShiftRow } from './shift';
import { groupOf } from './shiftGroupSql';
import { istParts, timeToMinutes } from './time';

/**
 * The Director marking every working day present for a period: for one employee, one campus, or everyone.
 *
 * It does what the one-day manual entry does for each day, in one go, and never more:
 *  - only days the person is expected to work (the shared "expected" rule), so holidays, weekly offs and vacations are skipped;
 *  - never over a real record: a day that already has a check-in or check-out is skipped;
 *  - never over leave, approved or still pending;
 *  - the times are the shift's login and logout times (or the login time only), so nobody is shown late;
 *  - only past days and today up to now, within the same 62-day window as other corrections;
 *  - a month whose payroll has been made is refused;
 *  - a reason is required; every day is kept as a Director record that can be cancelled day by day.
 */

export type Scope = { kind: 'EMPLOYEE'; employeeId: number } | { kind: 'CAMPUS'; campusId: number } | { kind: 'ALL' };
export type TimesMode = 'SHIFT' | 'IN_ONLY';
export interface BulkInput { scope: Scope; from: string; to: string; mode: TimesMode; reason: string }

/** Most (person, day) pairs in one run, so a run always finishes in time. */
export const MAX_PERSON_DAYS = 3000;

const id = (v: unknown): number | null => { const n = Number(v); return Number.isInteger(n) && n > 0 ? n : null; };

export function validateBulk(body: unknown): Result<BulkInput> {
  const b = (body ?? {}) as Record<string, unknown>;
  const s = (b.scope ?? {}) as Record<string, unknown>;
  let scope: Scope;
  if (s.kind === 'EMPLOYEE') {
    const employeeId = id(s.employeeId);
    if (!employeeId) return { ok: false, error: 'Choose the employee' };
    scope = { kind: 'EMPLOYEE', employeeId };
  } else if (s.kind === 'CAMPUS') {
    const campusId = id(s.campusId);
    if (!campusId) return { ok: false, error: 'Choose the campus' };
    scope = { kind: 'CAMPUS', campusId };
  } else if (s.kind === 'ALL') scope = { kind: 'ALL' };
  else return { ok: false, error: 'Choose who to mark present' };
  if (!isValidDate(b.from) || !isValidDate(b.to)) return { ok: false, error: 'Choose the first and last day' };
  if (b.to < b.from) return { ok: false, error: 'The last day must be on or after the first day' };
  if (b.mode !== 'SHIFT' && b.mode !== 'IN_ONLY') return { ok: false, error: 'Choose the times' };
  const reason = typeof b.reason === 'string' ? b.reason.trim().replace(/\s+/g, ' ') : '';
  if (reason.length < 5) return { ok: false, error: 'Give a reason (at least a few words): it is kept in the record' };
  if (reason.length > 300) return { ok: false, error: 'Keep the reason under 300 characters' };
  return { ok: true, value: { scope, from: b.from, to: b.to, mode: b.mode, reason } };
}

export interface GridRow {
  d: string; wd: number; employee_id: number; employee_name: string; employee_code: string; campus_id: number;
  working: boolean; approved_leave: boolean; pending_leave: boolean; has_event: boolean; holiday: string | null;
}

export interface PlanEntry {
  date: string; employeeId: number; name: string; code: string; campusId: number; action: 'MARK' | 'SKIP'; reason: string | null;
  /** HH:MM, for days that will be marked. */
  inTime: string | null; outTime: string | null;
  shift: { loginTime: string; logoutTime: string; graceMinutes: number } | null; outsideYear: boolean;
}

export interface PlanContext {
  mode: TimesMode;
  today: string;
  /** Minutes since midnight now, IST. */
  nowMinute: number;
  shiftsFor(row: GridRow): ShiftRow[];
  /** 'blocked' when the date is outside every academic year and settings do not allow it. */
  yearOf(date: string): 'IN' | 'OUTSIDE' | 'BLOCKED';
}

const hm = (t: string) => t.slice(0, 5);

/** Why a day is skipped before the shift is even looked at, or null. */
export function skipReason(row: GridRow): string | null {
  if (row.has_event) return 'Already has a check-in or check-out';
  if (row.approved_leave) return 'Approved leave';
  if (row.pending_leave) return 'Leave waiting for a decision';
  if (!row.working) return row.holiday ? `Holiday or weekly off: ${row.holiday}` : 'Weekly off, or not expected to work';
  return null;
}

/** One row per person and day: the one where the person is expected to work, else the first. */
export function onePerDay(rows: GridRow[]): GridRow[] {
  const best = new Map<string, GridRow>();
  for (const r of rows) {
    const key = `${r.d}:${r.employee_id}`;
    const have = best.get(key);
    if (!have || (!have.working && r.working)) best.set(key, r);
  }
  return [...best.values()];
}

export function buildPlan(rows: GridRow[], ctx: PlanContext): PlanEntry[] {
  return rows.map<PlanEntry>(row => {
    const base = { date: row.d, employeeId: row.employee_id, name: row.employee_name, code: row.employee_code, campusId: row.campus_id };
    const skip = (reason: string): PlanEntry => ({ ...base, action: 'SKIP', reason, inTime: null, outTime: null, shift: null, outsideYear: false });
    const early = skipReason(row);
    if (early) return skip(early);
    const year = ctx.yearOf(row.d);
    if (year === 'BLOCKED') return skip('Outside every academic year');

    const shifts = ctx.shiftsFor(row);
    // A special working day with no shift of its own uses the campus's timetable of another weekday.
    const shift = pickShift(shifts, row.d, row.wd) ?? [1, 2, 3, 4, 5, 6].map(w => pickShift(shifts, row.d, w)).find(Boolean) ?? null;
    if (!shift) return skip('No shift timings for this day');
    const inTime = hm(shift.loginTime);
    const outTime = ctx.mode === 'SHIFT' ? hm(shift.logoutTime) : null;
    if (row.d === ctx.today && timeToMinutes(outTime ?? inTime) > ctx.nowMinute) return skip('That time has not come yet today');
    return {
      ...base, action: 'MARK', reason: null, inTime, outTime,
      shift: { loginTime: shift.loginTime, logoutTime: shift.logoutTime, graceMinutes: shift.graceMinutes }, outsideYear: year === 'OUTSIDE',
    };
  });
}

export type BulkPlan =
  | { ok: true; entries: PlanEntry[]; marked: number; skipped: number; people: number }
  | { ok: false; message: string };

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

const GRID = `
  with days as (select g::date as d, extract(dow from g)::smallint as wd from generate_series($1::date, $2::date, interval '1 day') g)
  select to_char(days.d, 'YYYY-MM-DD') as d, days.wd::int as wd, e.id as employee_id, e.employee_name, e.employee_code, a.campus_id,
         (${forDays(EXPECTED_BASE, 'days.d', 'days.wd')}) as working,
         exists (select 1 from leave_request_days l join leave_requests r on r.id = l.request_id
                  where l.employee_id = e.id and l.leave_date = days.d and r.status = 'APPROVED') as approved_leave,
         exists (select 1 from leave_request_days l join leave_requests r on r.id = l.request_id
                  where l.employee_id = e.id and l.leave_date = days.d and r.status = 'PENDING') as pending_leave,
         exists (select 1 from attendance_events x where x.employee_id = e.id and x.work_date = days.d and x.is_valid) as has_event,
         (select h.name from holidays h
           where h.status = 'CONFIRMED' and h.kind in ('HOLIDAY', 'WEEKLY_OFF', 'VACATION') and days.d between h.start_date and h.end_date
             and (h.campus_id is null or h.campus_id = a.campus_id) order by h.id limit 1) as holiday
    from days
    join attendance_employees ae on true
    join employees e on e.id = ae.employee_id
    join employee_campus_assignments a on a.employee_id = e.id
    join campuses c on c.id = a.campus_id and c.is_active
   where a.start_date <= days.d and (a.end_date is null or a.end_date >= days.d)
     and ($3::int is null or e.id = $3::int) and ($4::int is null or a.campus_id = $4::int)
   order by days.d, e.employee_name, e.id
   limit ${MAX_PERSON_DAYS * 2 + 1}`;

/** What the run would do, without saving. Also the first step of saving, inside its transaction. */
export async function planBulk(q: Queryable, input: BulkInput, now: Date): Promise<BulkPlan> {
  const ist = istParts(now);
  if (input.to > ist.workDate) return { ok: false, message: 'You cannot mark attendance for a day that has not happened yet.' };
  if (input.from < addDays(ist.workDate, -MAX_BACK_DAYS)) return { ok: false, message: `Attendance can be corrected for the last ${MAX_BACK_DAYS} days only.` };

  const run = await q.query<{ payroll_month: number; payroll_year: number }>(
    `select payroll_month, payroll_year from payroll_runs
      where status <> 'CANCELLED' and make_date(payroll_year, payroll_month, 1) between date_trunc('month', $1::date)::date and $2::date
      order by payroll_year, payroll_month limit 1`,
    [input.from, input.to],
  );
  if (run.rows[0]) return { ok: false, message: `${MONTHS[run.rows[0].payroll_month - 1]} ${run.rows[0].payroll_year} payroll has been made, so its attendance cannot be changed.` };

  const scope = input.scope;
  const grid = await q.query<GridRow>(GRID, [
    input.from, input.to, scope.kind === 'EMPLOYEE' ? scope.employeeId : null, scope.kind === 'CAMPUS' ? scope.campusId : null,
  ]);
  const rows = onePerDay(grid.rows);
  if (rows.length > MAX_PERSON_DAYS) return { ok: false, message: `That is more than ${MAX_PERSON_DAYS} days in one go. Choose fewer dates or a smaller group.` };
  if (rows.length === 0) {
    return { ok: false, message: scope.kind === 'EMPLOYEE' ? 'This employee has no campus, or is not set up for attendance, on those dates.' : 'No one is assigned to a campus on those dates.' };
  }

  // The shifts of every day that could be marked, in one query.
  const candidates = rows.filter(r => skipReason(r) === null);
  const shifts = new Map<string, ShiftRow[]>();
  if (candidates.length > 0) {
    const found = await q.query<{ k: string; id: number; login_time: string; logout_time: string; grace_minutes: number; weekdays: number[]; effective_from: string; end_date: string | null }>(
      `select t.k, s.id, s.login_time::text as login_time, s.logout_time::text as logout_time, s.grace_minutes, s.weekdays,
              s.effective_from::text as effective_from, s.end_date::text as end_date
         from unnest($1::text[], $2::int[], $3::int[], $4::text[]) as t(k, employee_id, campus_id, d)
         join campus_shifts s on s.campus_id = t.campus_id and s.group_id = ${groupOf('t.employee_id', 't.campus_id', 't.d::date')}`,
      [candidates.map(r => `${r.d}:${r.employee_id}`), candidates.map(r => r.employee_id), candidates.map(r => r.campus_id), candidates.map(r => r.d)],
    );
    for (const s of found.rows) {
      const list = shifts.get(s.k) ?? [];
      list.push({ id: s.id, loginTime: s.login_time, logoutTime: s.logout_time, graceMinutes: s.grace_minutes, weekdays: s.weekdays.map(Number), effectiveFrom: s.effective_from, endDate: s.end_date });
      shifts.set(s.k, list);
    }
  }

  const settings = await loadSettings(q);
  const years = new Map<string, 'IN' | 'OUTSIDE' | 'BLOCKED'>();
  for (const date of new Set(candidates.map(r => r.d))) {
    const outside = isOutsideAcademicYear(await findAcademicYearForDate(q, date));
    years.set(date, !outside ? 'IN' : settings.allowOutsideAcademicYear ? 'OUTSIDE' : 'BLOCKED');
  }

  const entries = buildPlan(rows, {
    mode: input.mode, today: ist.workDate, nowMinute: ist.minuteOfDay,
    shiftsFor: r => shifts.get(`${r.d}:${r.employee_id}`) ?? [], yearOf: d => years.get(d) ?? 'IN',
  });
  const marked = entries.filter(e => e.action === 'MARK').length;
  return { ok: true, entries, marked, skipped: entries.length - marked, people: new Set(entries.map(e => e.employeeId)).size };
}

export type BulkOutcome = { ok: true; marked: number; skipped: number; people: number } | { ok: false; message: string };

export async function applyBulk(pool: PoolLike, input: BulkInput & { userId: number; now: Date }): Promise<BulkOutcome> {
  return withTransaction<BulkOutcome>(pool, async q => {
    // One bulk run at a time, so a double click cannot mark the same days twice.
    await q.query(`select pg_advisory_xact_lock(hashtextextended('attendance-bulk-present', 0))`);
    const plan = await planBulk(q, input, input.now);
    if (!plan.ok) return plan;
    const mark = plan.entries.filter(e => e.action === 'MARK');
    if (mark.length === 0) return { ok: false, message: 'There is nothing to mark: every day was skipped.' };

    // One record for each check-in and each check-out.
    const events = mark.flatMap(e => [
      { e, type: 'IN' as const, time: e.inTime! },
      ...(e.outTime ? [{ e, type: 'OUT' as const, time: e.outTime }] : []),
    ]);
    await q.query(
      `with ins as (
         insert into attendance_events
           (employee_id, campus_id, event_type, work_date, punctuality, late_minutes, shift_login_time, shift_logout_time, shift_grace_minutes,
            gps_result, source, server_ts, outside_academic_year, review_status, reviewed_by, reviewed_at, review_note, manual_reason, recorded_by)
         select t.employee_id, t.campus_id, t.event_type, t.work_date::date, case when t.event_type = 'IN' then 'ON_TIME' else 'NOT_APPLICABLE' end, null,
                t.login::time, t.logout::time, t.grace, 'MANUAL', 'MANUAL', (t.work_date || 'T' || t.at || ':00+05:30')::timestamptz, t.outside,
                'APPROVED', $1, now(), $2, $2, $1
           from unnest($3::int[], $4::int[], $5::text[], $6::text[], $7::text[], $8::text[], $9::text[], $10::int[], $11::boolean[])
                as t(employee_id, campus_id, event_type, work_date, at, login, logout, grace, outside)
         returning id, employee_id, work_date, event_type, server_ts)
       insert into attendance_adjustments (employee_id, work_date, event_id, field, old_value, new_value, reason, adjusted_by)
       select employee_id, work_date, id, 'ADD_DAY', null,
              jsonb_build_object('type', event_type, 'time', to_char(server_ts at time zone 'Asia/Kolkata', 'HH24:MI'), 'bulk', true), $2, $1
         from ins`,
      [
        input.userId, input.reason, events.map(x => x.e.employeeId), events.map(x => x.e.campusId), events.map(x => x.type),
        events.map(x => x.e.date), events.map(x => x.time), events.map(x => x.e.shift!.loginTime), events.map(x => x.e.shift!.logoutTime),
        events.map(x => x.e.shift!.graceMinutes), events.map(x => x.e.outsideYear),
      ],
    );
    await writeAudit(q, {
      actorType: 'USER', actorUserId: input.userId, action: 'ATTENDANCE_BULK_PRESENT', entityType: 'attendance_bulk',
      newValue: { scope: input.scope, from: input.from, to: input.to, mode: input.mode, days: mark.length, people: plan.people, skipped: plan.skipped },
      reason: input.reason,
    });
    return { ok: true, marked: mark.length, skipped: plan.skipped, people: plan.people };
  });
}
