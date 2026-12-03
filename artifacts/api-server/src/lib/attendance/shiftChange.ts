import { writeAudit } from './auditStore';
import { AbortTransaction, withTransaction, type PoolLike, type Queryable } from './db';
import type { ShiftInput } from './adminValidation';
import { groupOf } from './shiftGroupSql';
import { addDays, timeToMinutes, type IstParts } from './time';

/**
 * Changing a shift's timings, safely. A shift belongs to a timetable (shift group) of a campus.
 *
 *   - A shift is EDITABLE IN PLACE until its first working moment: the login time on its start date (Indian time),
 *     and as long as nobody in its timetable has checked in under it. Before that nothing has been judged against it.
 *   - From then on it is LOCKED. A locked shift is never rewritten: the change is saved as a NEW VERSION that starts on a
 *     later date and CLOSES the old version the day before (its end date), so the new version really replaces it, a
 *     dropped weekday really stops being a working day, and the old version stays for the earlier dates.
 *   - Every check-in keeps its own copy of the times it was judged against, so no change here can alter a past late.
 *
 * `previewChange` finds what would stop the change (blockers) and what the person should know first (warnings), and
 * writes nothing. `applyChange` runs the same checks again inside one transaction before it saves anything.
 */

const DAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export const daysText = (days: number[]): string => [...days].sort((a, b) => a - b).map(d => DAY_SHORT[d]).join(', ');
const hhmm = (t: string): string => t.slice(0, 5);

export interface ShiftRowFull {
  id: number; campusId: number; groupId: number; groupName: string; loginTime: string; logoutTime: string; graceMinutes: number;
  weekdays: number[]; effectiveFrom: string; endDate: string | null; replacesId: number | null;
}

// ── Pure rules ────────────────────────────────────────────────────────────────
/** Has the shift reached its first working moment: the login time on its start date? */
export function shiftStarted(effectiveFrom: string, loginTime: string, now: Pick<IstParts, 'workDate' | 'minuteOfDay'>): boolean {
  if (effectiveFrom < now.workDate) return true;
  return effectiveFrom === now.workDate && now.minuteOfDay >= timeToMinutes(loginTime);
}

/** Why a start date cannot be used, or null. A date in the past never can; today only before anyone could have checked in. */
export function startDateProblem(
  date: string, loginTime: string, now: Pick<IstParts, 'workDate' | 'minuteOfDay'>, checkInsToday: number,
): string | null {
  if (date < now.workDate) return 'The start date is in the past. Pick today or a later date.';
  if (date === now.workDate) {
    if (now.minuteOfDay >= timeToMinutes(loginTime)) return `A shift that starts today must start after ${hhmm(loginTime)}, which has already passed. Start it tomorrow or later.`;
    if (checkInsToday > 0) return 'People have already checked in today under this timetable, so a change cannot start today. Start it tomorrow or later.';
  }
  return null;
}

/** The weekdays the old shift had that the new one drops. */
export const removedDays = (before: number[], after: number[]): number[] => before.filter(d => !after.includes(d));

export function sameTimings(a: Pick<ShiftRowFull, 'loginTime' | 'logoutTime' | 'graceMinutes' | 'weekdays' | 'effectiveFrom'>, b: ShiftInput): boolean {
  return hhmm(a.loginTime) === b.loginTime && hhmm(a.logoutTime) === b.logoutTime && a.graceMinutes === b.graceMinutes
    && a.effectiveFrom === b.effectiveFrom && daysText(a.weekdays) === daysText(b.weekdays);
}

export interface OtherShift { id: number; loginTime: string; logoutTime: string; weekdays: number[]; effectiveFrom: string; endDate: string | null }
const overlap = (a: number[], b: number[]): number[] => a.filter(d => b.includes(d));

/**
 * Of the weekdays being dropped, those another shift of the same timetable still covers from the start date. They stay
 * working days (under that other shift's times), so they are NOT really dropped.
 */
export function coveredDays(dropped: number[], others: OtherShift[], from: string): number[] {
  return dropped.filter(d => others.some(o => o.weekdays.includes(d) && o.effectiveFrom <= from && (!o.endDate || o.endDate >= from)));
}

// ── Reading ───────────────────────────────────────────────────────────────────
export async function loadShift(q: Queryable, id: number, lock = false): Promise<ShiftRowFull | null> {
  const { rows } = await q.query<{
    id: number; campus_id: number; group_id: number; group_name: string; login_time: string; logout_time: string; grace_minutes: number;
    weekdays: number[]; effective_from: string; end_date: string | null; replaces_id: number | null;
  }>(
    `select s.id, s.campus_id, s.group_id, g.name as group_name, s.login_time::text as login_time, s.logout_time::text as logout_time, s.grace_minutes,
            s.weekdays, s.effective_from::text as effective_from, s.end_date::text as end_date, s.replaces_id
       from campus_shifts s join shift_groups g on g.id = s.group_id where s.id = $1${lock ? ' for update of s' : ''}`, [id]);
  const r = rows[0];
  return r ? {
    id: r.id, campusId: r.campus_id, groupId: r.group_id, groupName: r.group_name, loginTime: r.login_time, logoutTime: r.logout_time, graceMinutes: r.grace_minutes,
    weekdays: r.weekdays.map(Number), effectiveFrom: r.effective_from, endDate: r.end_date, replacesId: r.replaces_id,
  } : null;
}

export interface ShiftLock { locked: boolean; reason: string | null }

/** Valid check-ins at the campus from a date on, by people who follow this timetable on the day they checked in. */
async function checkInsFrom(q: Queryable, campusId: number, groupId: number, from: string): Promise<number> {
  const { rows } = await q.query<{ n: number }>(
    `select count(*)::int as n from attendance_events ev
      where ev.campus_id = $1 and ev.work_date >= $2::date and ev.is_valid
        and ${groupOf('ev.employee_id', 'ev.campus_id', 'ev.work_date')} = $3`, [campusId, from, groupId]);
  return rows[0]?.n ?? 0;
}

/** Locked once started, once replaced, or once anyone in its timetable has checked in from its start date on. */
export async function lockOf(q: Queryable, shift: ShiftRowFull, now: IstParts): Promise<ShiftLock> {
  if (shift.endDate) return { locked: true, reason: 'A newer version has replaced this shift, so its times are kept as history.' };
  if (shiftStarted(shift.effectiveFrom, shift.loginTime, now)) return { locked: true, reason: 'This shift has started, so its times are kept as history.' };
  if (await checkInsFrom(q, shift.campusId, shift.groupId, shift.effectiveFrom) > 0) return { locked: true, reason: 'Check-ins have already been recorded under this shift, so its times are kept as history.' };
  return { locked: false, reason: null };
}

/** The lock of every shift of a campus, for the list screen. */
export async function locksForCampus(q: Queryable, campusId: number, now: IstParts): Promise<Record<number, ShiftLock>> {
  const { rows } = await q.query<{ id: number }>(`select id from campus_shifts where campus_id = $1`, [campusId]);
  const out: Record<number, ShiftLock> = {};
  for (const r of rows) {
    const shift = await loadShift(q, r.id);
    if (shift) out[r.id] = await lockOf(q, shift, now);
  }
  return out;
}

// ── Preview ───────────────────────────────────────────────────────────────────
export interface ChangePreview {
  mode: 'EDIT' | 'NEW_VERSION';
  lock: ShiftLock;
  blockers: string[];
  warnings: string[];
  impact: { employees: number; checkIns30d: number; lateNow: number; lateAfter: number; newlyLatePeople: number };
}

export type PreviewResult = { ok: true; preview: ChangePreview; shift: ShiftRowFull } | { ok: false; error: string; status: number };

export async function previewChange(q: Queryable, shiftId: number, input: ShiftInput, now: IstParts, forUpdate = false): Promise<PreviewResult> {
  const shift = await loadShift(q, shiftId, forUpdate);
  if (!shift) return { ok: false, error: 'Shift not found', status: 404 };
  const lock = await lockOf(q, shift, now);
  const mode: ChangePreview['mode'] = lock.locked ? 'NEW_VERSION' : 'EDIT';
  const blockers: string[] = [];
  const warnings: string[] = [];
  const where = shift.groupName;

  if (shift.endDate) blockers.push('A newer version has already replaced this shift. Change the version that is in use instead.');
  if (sameTimings(shift, input)) blockers.push('Nothing was changed.');

  const checkInsToday = input.effectiveFrom === now.workDate ? await checkInsFrom(q, shift.campusId, shift.groupId, now.workDate) : 0;
  const dateProblem = startDateProblem(input.effectiveFrom, input.loginTime, now, checkInsToday);
  if (dateProblem) blockers.push(dateProblem);
  if (mode === 'NEW_VERSION' && input.effectiveFrom <= shift.effectiveFrom) {
    blockers.push(`The new version must start after the current one (${shift.effectiveFrom}).`);
  }
  if (mode === 'EDIT' && shift.replacesId) {
    const earlier = await loadShift(q, shift.replacesId);
    if (earlier && input.effectiveFrom <= earlier.effectiveFrom) blockers.push(`This version replaces one that starts on ${earlier.effectiveFrom}, so it must start after that date.`);
  }

  // Another shift of this timetable with the same start date and the same days.
  const clash = await q.query<{ id: number }>(
    `select id from campus_shifts where group_id = $1 and effective_from = $2::date and id <> $3
        and (select array_agg(w order by w) from unnest(weekdays) w) = (select array_agg(w order by w) from unnest($4::smallint[]) w) limit 1`,
    [shift.groupId, input.effectiveFrom, shift.id, input.weekdays]);
  if (clash.rows[0]) blockers.push('Another shift in this timetable already starts on that date with the same working days.');

  // The other shifts of this timetable, to see what this change replaces, what replaces it, and which days stay covered.
  const othersRes = await q.query<{ id: number; login_time: string; logout_time: string; weekdays: number[]; effective_from: string; end_date: string | null }>(
    `select id, login_time::text as login_time, logout_time::text as logout_time, weekdays, effective_from::text as effective_from, end_date::text as end_date
       from campus_shifts where group_id = $1 and id <> $2`, [shift.groupId, shift.id]);
  const others: OtherShift[] = othersRes.rows.map(o => ({ id: o.id, loginTime: o.login_time, logoutTime: o.logout_time, weekdays: o.weekdays.map(Number), effectiveFrom: o.effective_from, endDate: o.end_date }));
  const until = others.filter(o => o.effectiveFrom > input.effectiveFrom).map(o => o.effectiveFrom).sort()[0] ?? null;
  const days = input.weekdays;

  // Blocker: a permission already asked for or approved that would fall outside the new working hours.
  const perm = await q.query<{ permission_date: string; employee_name: string }>(
    `select p.permission_date::text as permission_date, e.employee_name
       from permission_requests p join employees e on e.id = p.employee_id
      where p.campus_id = $1 and p.status in ('PENDING', 'APPROVED') and p.permission_date >= $2::date
        and ($5::date is null or p.permission_date < $5::date)
        and extract(dow from p.permission_date)::int = any($3::int[])
        and (p.start_time < $4::time or p.end_time > $6::time)
        and ${groupOf('p.employee_id', 'p.campus_id', 'p.permission_date')} = $7
      order by p.permission_date limit 6`,
    [shift.campusId, input.effectiveFrom, days, input.loginTime, until, input.logoutTime, shift.groupId]);
  if (perm.rows.length > 0) {
    blockers.push(`${perm.rows.length === 6 ? 'At least 6' : perm.rows.length} permission request(s) fall outside the new working hours (${input.loginTime} to ${input.logoutTime}): ${
      perm.rows.slice(0, 5).map(p => `${p.employee_name} on ${p.permission_date}`).join('; ')}. Decide on those first.`);
  }

  // Impact: who follows this timetable, and how the last 30 days would have looked for them.
  const people = await q.query<{ n: number }>(
    `select count(distinct a.employee_id)::int as n
       from employee_campus_assignments a join employees e on e.id = a.employee_id join attendance_employees ae on ae.employee_id = a.employee_id
      where a.campus_id = $1 and e.status = 'ACTIVE' and ae.attendance_applicable
        and a.start_date <= $2::date and (a.end_date is null or a.end_date >= $2::date)
        and ${groupOf('a.employee_id', 'a.campus_id', '$2::date')} = $3`, [shift.campusId, input.effectiveFrom, shift.groupId]);
  const employees = people.rows[0]?.n ?? 0;

  const from30 = addDays(now.workDate, -30);
  const permitted = timeToMinutes(input.loginTime) + input.graceMinutes;
  const late = await q.query<{ total: number; late_now: number; late_after: number; newly_people: number }>(
    `with e as (
       select ev.employee_id, ev.punctuality,
              (extract(hour from (ev.server_ts at time zone 'Asia/Kolkata')) * 60 + extract(minute from (ev.server_ts at time zone 'Asia/Kolkata')))::int as minute
         from attendance_events ev
        where ev.campus_id = $1 and ev.event_type = 'IN' and ev.is_valid and ev.work_date between $2::date and $3::date
          and extract(dow from ev.work_date)::int = any($4::int[])
          and ${groupOf('ev.employee_id', 'ev.campus_id', 'ev.work_date')} = $6)
     select count(*)::int as total,
            count(*) filter (where punctuality = 'LATE')::int as late_now,
            count(*) filter (where minute > $5)::int as late_after,
            count(distinct employee_id) filter (where minute > $5 and punctuality <> 'LATE')::int as newly_people
       from e`,
    [shift.campusId, from30, now.workDate, days, permitted, shift.groupId]);
  const l = late.rows[0] ?? { total: 0, late_now: 0, late_after: 0, newly_people: 0 };

  if (employees > 0) warnings.push(`${employees} ${employees === 1 ? 'person' : 'people'} following "${where}" will use the new times from ${input.effectiveFrom}.`);
  if (l.total > 0 && l.late_after !== l.late_now) {
    warnings.push(`Under the new times ${l.late_after} of the last ${l.total} check-ins (30 days) would have counted as late, compared with ${l.late_now} now${l.newly_people > 0 ? `; ${l.newly_people} ${l.newly_people === 1 ? 'person' : 'people'} would be newly late` : ''}.`);
  }

  // Weekdays being dropped: really dropped, or still covered by another shift of the timetable.
  const dropped = removedDays(shift.weekdays, input.weekdays);
  if (dropped.length > 0) {
    const stays = coveredDays(dropped, others, input.effectiveFrom);
    const gone = dropped.filter(d => !stays.includes(d));
    if (stays.length > 0) {
      warnings.push(`${daysText(stays)} will still be working days from ${input.effectiveFrom}, under another shift of "${where}" that covers them, with that shift's times.`);
    }
    if (gone.length > 0) {
      const leave = await q.query<{ n: number }>(
        `select count(*)::int as n from leave_request_days d join leave_requests r on r.id = d.request_id
          where d.campus_id = $1 and r.status in ('PENDING', 'APPROVED') and d.leave_date >= $2::date and ($4::date is null or d.leave_date < $4::date)
            and extract(dow from d.leave_date)::int = any($3::int[])
            and ${groupOf('d.employee_id', 'd.campus_id', 'd.leave_date')} = $5`,
        [shift.campusId, input.effectiveFrom, gone, until, shift.groupId]);
      warnings.push(`${daysText(gone)} would no longer be working days from ${input.effectiveFrom}: nobody following "${where}" is expected to check in then${leave.rows[0] && leave.rows[0].n > 0 ? `, and ${leave.rows[0].n} leave day(s) already requested on those days would no longer count` : ''}.`);
    }
  }

  // What this change takes over from, and what will take over from it.
  for (const o of others) {
    const shared = overlap(o.weekdays, days);
    if (shared.length === 0) continue;
    if (o.effectiveFrom > shift.effectiveFrom && o.effectiveFrom <= input.effectiveFrom && (!o.endDate || o.endDate >= input.effectiveFrom)) {
      warnings.push(`From ${input.effectiveFrom} this takes over from the shift that starts on ${o.effectiveFrom} (${hhmm(o.loginTime)}–${hhmm(o.logoutTime)}) on ${daysText(shared)}.`);
    } else if (o.effectiveFrom > input.effectiveFrom) {
      warnings.push(`A later shift starting on ${o.effectiveFrom} (${hhmm(o.loginTime)}–${hhmm(o.logoutTime)}) will take over from this on ${daysText(shared)} from that date.`);
    }
  }
  if (mode === 'NEW_VERSION') {
    warnings.push(`This shift has started, so the change is saved as a new version from ${input.effectiveFrom}. ${hhmm(shift.loginTime)}–${hhmm(shift.logoutTime)} (${daysText(shift.weekdays)}) stays for the dates before.`);
  }
  if (input.graceMinutes > 60) warnings.push(`A grace of ${input.graceMinutes} minutes is unusually long.`);
  if (input.effectiveFrom === addDays(now.workDate, 1)) warnings.push('This starts tomorrow. Nobody is told automatically, so let the staff know today.');

  return { ok: true, shift, preview: { mode, lock, blockers, warnings, impact: { employees, checkIns30d: l.total, lateNow: l.late_now, lateAfter: l.late_after, newlyLatePeople: l.newly_people } } };
}

// ── Apply ─────────────────────────────────────────────────────────────────────
export type ApplyResult =
  | { ok: true; mode: 'EDIT' | 'NEW_VERSION'; shiftId: number; before: ShiftRowFull; after: ShiftInput }
  | { ok: false; error: string; status: number; blockers?: string[]; warnings?: string[] };

/** Check again inside one transaction, then save. Blockers always stop it; warnings stop it unless `confirm` is true. */
export async function applyChange(
  pool: PoolLike, input: { shiftId: number; change: ShiftInput; confirm: boolean; userId: number; now: IstParts },
): Promise<ApplyResult> {
  return withTransaction<ApplyResult>(pool, async q => {
    const checked = await previewChange(q, input.shiftId, input.change, input.now, true);
    if (!checked.ok) throw new AbortTransaction<ApplyResult>(checked);
    const { preview, shift } = checked;
    if (preview.blockers.length > 0) throw new AbortTransaction<ApplyResult>({ ok: false, error: preview.blockers.join(' '), status: 409, blockers: preview.blockers });
    if (preview.warnings.length > 0 && !input.confirm) {
      throw new AbortTransaction<ApplyResult>({ ok: false, error: 'Please read the warnings and confirm.', status: 409, warnings: preview.warnings });
    }
    const c = input.change;
    let shiftId = shift.id;
    try {
      if (preview.mode === 'EDIT') {
        await q.query(
          `update campus_shifts set login_time = $2::time, logout_time = $3::time, grace_minutes = $4, weekdays = $5::smallint[], effective_from = $6::date where id = $1`,
          [shift.id, c.loginTime, c.logoutTime, c.graceMinutes, c.weekdays, c.effectiveFrom]);
        // A version that replaced an earlier one keeps that one closed exactly the day before it starts.
        if (shift.replacesId) {
          await q.query(`update campus_shifts set end_date = $2::date - 1 where id = $1`, [shift.replacesId, c.effectiveFrom]);
        }
      } else {
        const added = await q.query<{ id: number }>(
          `insert into campus_shifts (campus_id, group_id, login_time, logout_time, grace_minutes, weekdays, effective_from, created_by, replaces_id)
           values ($1, $2, $3::time, $4::time, $5, $6::smallint[], $7::date, $8, $9) returning id`,
          [shift.campusId, shift.groupId, c.loginTime, c.logoutTime, c.graceMinutes, c.weekdays, c.effectiveFrom, input.userId, shift.id]);
        shiftId = added.rows[0]!.id;
        // The old version applies up to the day before the new one, so the new one really replaces it.
        await q.query(`update campus_shifts set end_date = $2::date - 1 where id = $1`, [shift.id, c.effectiveFrom]);
      }
    } catch (error) {
      if (typeof error === 'object' && error !== null && (error as { code?: string }).code === '23505') {
        throw new AbortTransaction<ApplyResult>({ ok: false, error: 'A shift with the same days and start date already exists in this timetable', status: 409 });
      }
      throw error;
    }
    await writeAudit(q, {
      actorType: 'USER', actorUserId: input.userId, action: preview.mode === 'EDIT' ? 'SHIFT_EDITED' : 'SHIFT_VERSION_ADDED', entityType: 'campus_shift', entityId: String(shiftId),
      oldValue: { id: shift.id, group: shift.groupName, loginTime: hhmm(shift.loginTime), logoutTime: hhmm(shift.logoutTime), graceMinutes: shift.graceMinutes, weekdays: shift.weekdays, effectiveFrom: shift.effectiveFrom },
      newValue: { loginTime: c.loginTime, logoutTime: c.logoutTime, graceMinutes: c.graceMinutes, weekdays: c.weekdays, effectiveFrom: c.effectiveFrom, warningsAccepted: preview.warnings.length },
    });
    return { ok: true, mode: preview.mode, shiftId, before: shift, after: c };
  });
}
