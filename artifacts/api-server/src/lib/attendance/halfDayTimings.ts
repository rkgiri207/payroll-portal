import { datesBetween, weekdayOf } from '../leave/calendar';
import { writeAudit } from './auditStore';
import { AbortTransaction, withTransaction, type PoolLike, type Queryable } from './db';
import { pickShift, type ShiftRow } from './shift';
import { startDateProblem } from './shiftChange';
import { groupOf } from './shiftGroupSql';
import { timeToMinutes, type IstParts } from './time';

/**
 * Half-day timings: for one date or a short run of dates, a campus (or several) works shorter hours, and its normal timings come
 * back by themselves afterwards. It is saved as an ordinary shift of each timetable (shift group) of the campus with an END DATE and
 * a later start than the normal shift, so the shared "which shift applies" rule picks it on those dates and the normal one after.
 * The normal shifts are never touched. Half-day leave (morning / afternoon) is refused on those dates; permissions and full-day
 * leave stay available.
 */

export interface HalfDayInput { campusIds: number[]; startDate: string; endDate: string; loginTime: string; logoutTime: string; graceMinutes: number }

export const MAX_HALF_DAY_DAYS = 31;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const validDate = (d: unknown): d is string => {
  if (typeof d !== 'string' || !DATE_RE.test(d)) return false;
  const t = Date.parse(`${d}T00:00:00Z`);
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === d;
};
const hhmm = (t: string): string => t.slice(0, 5);

export function validateHalfDay(body: unknown, defaults: { graceMinutes: number }): { ok: true; value: HalfDayInput } | { ok: false; error: string } {
  if (typeof body !== 'object' || body === null) return { ok: false, error: 'Send the half-day details' };
  const b = body as Record<string, unknown>;
  if (!Array.isArray(b.campusIds) || b.campusIds.length === 0) return { ok: false, error: 'Choose at least one campus' };
  if (b.campusIds.length > 50 || !b.campusIds.every(id => Number.isInteger(id) && (id as number) > 0)) return { ok: false, error: 'Choose campuses from the list' };
  if (!validDate(b.startDate) || !validDate(b.endDate)) return { ok: false, error: 'Choose a valid first and last date' };
  if (b.endDate < b.startDate) return { ok: false, error: 'The last date must be on or after the first date' };
  if (datesBetween(b.startDate, b.endDate).length > MAX_HALF_DAY_DAYS) return { ok: false, error: `Half-day timings can cover at most ${MAX_HALF_DAY_DAYS} days at a time` };
  if (typeof b.loginTime !== 'string' || !TIME_RE.test(b.loginTime) || typeof b.logoutTime !== 'string' || !TIME_RE.test(b.logoutTime)) return { ok: false, error: 'Enter the login and logout times as hours and minutes' };
  if (b.logoutTime <= b.loginTime) return { ok: false, error: 'The logout time must be after the login time' };
  const graceRaw = b.graceMinutes === undefined || b.graceMinutes === null || b.graceMinutes === '' ? defaults.graceMinutes : Number(b.graceMinutes);
  if (!Number.isInteger(graceRaw) || graceRaw < 0 || graceRaw > 120) return { ok: false, error: 'Grace must be a whole number of minutes, from 0 to 120' };
  return { ok: true, value: { campusIds: [...new Set(b.campusIds as number[])], startDate: b.startDate, endDate: b.endDate, loginTime: b.loginTime, logoutTime: b.logoutTime, graceMinutes: graceRaw } };
}

export interface HalfDayPlan {
  campusId: number; campusName: string; groupId: number; groupName: string;
  /** The weekdays the half-day entry covers (only those that are school days of this timetable in the dates). */
  weekdays: number[]; dates: string[]; normal: string | null;
}
export interface HalfDayPreview { blockers: string[]; warnings: string[]; plans: HalfDayPlan[]; people: number }

interface GroupShift extends ShiftRow { halfDay: boolean }

async function hasMarker(q: Queryable): Promise<boolean> {
  return (await q.query(`select 1 from information_schema.columns where table_schema = 'public' and table_name = 'campus_shifts' and column_name = 'is_half_day'`)).rows.length > 0;
}

/** Everything the half day would do, and what stops it. Writes nothing. */
export async function previewHalfDay(q: Queryable, input: HalfDayInput, now: Pick<IstParts, 'workDate' | 'minuteOfDay'>): Promise<HalfDayPreview> {
  const blockers: string[] = []; const warnings: string[] = []; const plans: HalfDayPlan[] = [];
  const marker = await hasMarker(q);
  if (!marker) blockers.push('Half-day timings need a database update first (migration 32). Ask your developer to run it.');

  const campuses = await q.query<{ id: number; name: string }>(`select id, name from campuses where id = any($1::int[]) and is_active order by name`, [input.campusIds]);
  if (campuses.rows.length !== input.campusIds.length) blockers.push('One of the campuses was not found, or is no longer active.');

  if (input.startDate < now.workDate) blockers.push('The first date is in the past. Pick today or a later date.');
  else if (input.startDate === now.workDate) {
    const today = await q.query<{ n: number }>(
      `select count(*)::int as n from attendance_events where work_date = $1::date and event_type = 'IN' and is_valid and campus_id = any($2::int[])`, [input.startDate, input.campusIds]);
    const problem = startDateProblem(input.startDate, input.loginTime, now, today.rows[0]?.n ?? 0);
    if (problem) blockers.push(problem);
  }

  const dates = datesBetween(input.startDate, input.endDate);
  let people = 0;
  for (const campus of campuses.rows) {
    const groups = await q.query<{ id: number; name: string }>(`select id, name from shift_groups where campus_id = $1 order by is_default desc, name`, [campus.id]);
    if (groups.rows.length === 0) { blockers.push(`${campus.name} has no timetable yet. Add its shift first.`); continue; }
    for (const group of groups.rows) {
      const where = `${campus.name}${groups.rows.length > 1 ? `, ${group.name}` : ''}`;
      const shifts = (await q.query<{ id: number; login_time: string; logout_time: string; grace_minutes: number; weekdays: number[]; effective_from: string; end_date: string | null; half_day: boolean }>(
        `select id, login_time::text as login_time, logout_time::text as logout_time, grace_minutes, weekdays, effective_from::text as effective_from,
                end_date::text as end_date, coalesce((to_jsonb(campus_shifts)->>'is_half_day')::boolean, false) as half_day
           from campus_shifts where group_id = $1`, [group.id])).rows
        .map((r): GroupShift => ({ id: r.id, loginTime: r.login_time, logoutTime: r.logout_time, graceMinutes: r.grace_minutes, weekdays: r.weekdays.map(Number), effectiveFrom: r.effective_from, endDate: r.end_date, halfDay: r.half_day }));
      const normal = shifts.filter(s => !s.halfDay);
      const schoolDates = dates.filter(d => pickShift(normal, d, weekdayOf(d)) !== null);
      if (schoolDates.length === 0) { warnings.push(`${where} has no school day between those dates, so nothing is added for it.`); continue; }

      const change = normal.find(s => s.effectiveFrom > input.startDate && s.effectiveFrom <= input.endDate);
      if (change) blockers.push(`${where}: the normal timings change on ${change.effectiveFrom}, inside these dates. Add the half day in two parts, one before and one after that date.`);
      const clash = shifts.find(s => s.halfDay && s.effectiveFrom <= input.endDate && (s.endDate ?? s.effectiveFrom) >= input.startDate);
      if (clash) blockers.push(`${where} already has half-day timings from ${clash.effectiveFrom} to ${clash.endDate ?? clash.effectiveFrom}. Remove those first.`);

      const first = pickShift(normal, schoolDates[0]!, weekdayOf(schoolDates[0]!));
      const normalText = first ? `${hhmm(first.loginTime)} to ${hhmm(first.logoutTime)}` : null;
      if (first && hhmm(first.logoutTime) <= input.logoutTime && hhmm(first.loginTime) >= input.loginTime) {
        warnings.push(`${where}: these timings are not shorter than the normal ones (${normalText}).`);
      }
      plans.push({ campusId: campus.id, campusName: campus.name, groupId: group.id, groupName: group.name, weekdays: [...new Set(schoolDates.map(weekdayOf))].sort((a, b) => a - b), dates: schoolDates, normal: normalText });

      const n = await q.query<{ n: number }>(
        `select count(distinct a.employee_id)::int as n
           from employee_campus_assignments a join employees e on e.id = a.employee_id join attendance_employees ae on ae.employee_id = a.employee_id
          where a.campus_id = $1 and e.status = 'ACTIVE' and ae.attendance_applicable
            and a.start_date <= $2::date and (a.end_date is null or a.end_date >= $2::date)
            and ${groupOf('a.employee_id', 'a.campus_id', '$2::date')} = $3`, [campus.id, input.startDate, group.id]);
      people += n.rows[0]?.n ?? 0;
    }
  }
  if (plans.length === 0 && blockers.length === 0) blockers.push('None of the chosen campuses has a school day between those dates.');

  const halfLeaves = await q.query<{ n: number }>(
    `select count(distinct r.id)::int as n from leave_request_days d join leave_requests r on r.id = d.request_id
      where d.campus_id = any($1::int[]) and d.leave_date between $2::date and $3::date and d.fraction = 0.5 and r.status in ('PENDING', 'APPROVED')`,
    [input.campusIds, input.startDate, input.endDate]);
  if ((halfLeaves.rows[0]?.n ?? 0) > 0) warnings.push(`${halfLeaves.rows[0]!.n} half-day leave request(s) already fall in these dates. They are kept as they are; no new half-day leave can be applied for these dates.`);
  const perms = await q.query<{ n: number }>(
    `select count(*)::int as n from permission_requests
      where campus_id = any($1::int[]) and permission_date between $2::date and $3::date and status in ('PENDING', 'APPROVED')
        and (start_time < $4::time or end_time > $5::time)`,
    [input.campusIds, input.startDate, input.endDate, input.loginTime, input.logoutTime]);
  if ((perms.rows[0]?.n ?? 0) > 0) warnings.push(`${perms.rows[0]!.n} permission request(s) fall outside the half-day hours (${input.loginTime} to ${input.logoutTime}). Look at them in Permissions.`);

  return { blockers, warnings, plans, people };
}

export type HalfDayResult = { ok: true; created: number; people: number } | { ok: false; error: string };

/** Save it: the same checks again inside one transaction, then one shift per timetable. */
export async function applyHalfDay(pool: PoolLike, input: HalfDayInput, userId: number, now: Pick<IstParts, 'workDate' | 'minuteOfDay'>): Promise<HalfDayResult> {
  return withTransaction<HalfDayResult>(pool, async q => {
    const preview = await previewHalfDay(q, input, now);
    if (preview.blockers.length > 0) throw new AbortTransaction<HalfDayResult>({ ok: false, error: preview.blockers.join(' ') });
    for (const plan of preview.plans) {
      await q.query(
        `insert into campus_shifts (campus_id, group_id, login_time, logout_time, grace_minutes, weekdays, effective_from, end_date, created_by, is_half_day)
         values ($1, $2, $3::time, $4::time, $5, $6::smallint[], $7::date, $8::date, $9, true)`,
        [plan.campusId, plan.groupId, input.loginTime, input.logoutTime, input.graceMinutes, plan.weekdays, input.startDate, input.endDate, userId]);
    }
    await writeAudit(q, {
      actorType: 'USER', actorUserId: userId, action: 'HALF_DAY_TIMINGS_ADDED', entityType: 'campus_shift', entityId: `${input.startDate}..${input.endDate}`,
      newValue: { campusIds: input.campusIds, startDate: input.startDate, endDate: input.endDate, loginTime: input.loginTime, logoutTime: input.logoutTime, timetables: preview.plans.length },
    });
    return { ok: true, created: preview.plans.length, people: preview.people };
  });
}
