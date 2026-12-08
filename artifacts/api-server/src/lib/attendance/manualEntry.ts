import { addDays, weekdayOf } from '../leave/calendar';
import { findAcademicYearForDate, isOutsideAcademicYear } from '../leave/academicYear';
import { writeAudit } from './auditStore';
import { getShifts } from './campusData';
import { withTransaction, type PoolLike, type Queryable } from './db';
import { isValidDate } from './adminValidation';
import { loadSettings } from './settings';
import { pickShift } from './shift';
import { judgeWithPermission } from './permissionLate';
import { getDayStatus } from '../leave/dayStatus';
import { istParts, timeToMinutes } from './time';

/**
 * The Director's corrections to attendance: add a check-in or check-out that was missed (phone problem,
 * location problem, forgot), or cancel one that is wrong. Every correction needs a reason, is written to
 * the attendance adjustments table and the audit log, and nothing is ever deleted: a cancelled record stays,
 * marked not valid, so the original can always be seen.
 *
 * Rules
 *  - Only a past or present day, at most MAX_BACK_DAYS back, and never a time still to come.
 *  - One check-in and one check-out per employee per day. A wrong time is corrected in one step: the old record is
 *    cancelled and the right one entered together.
 *  - A check-out needs a check-in the same day and must be after it.
 *  - Late or on time is worked out from the shift, exactly as for a normal check-in.
 *  - A manual record is approved at once (the Director entered it) and carries the reason.
 *  - No alerts are sent: the Director made the change themselves.
 */

export const MAX_BACK_DAYS = 62;

export interface ManualEntryInput { date: string; type: 'IN' | 'OUT'; time: string; campusId: number | null; reason: string }

export type Result<T> = { ok: true; value: T } | { ok: false; error: string };

export function validateManualEntry(body: unknown): Result<ManualEntryInput> {
  const b = (body ?? {}) as Record<string, unknown>;
  if (!isValidDate(b.date)) return { ok: false, error: 'Choose the date' };
  if (b.type !== 'IN' && b.type !== 'OUT') return { ok: false, error: 'Choose check-in or check-out' };
  if (typeof b.time !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(b.time)) return { ok: false, error: 'Enter the time like 09:05' };
  const reason = typeof b.reason === 'string' ? b.reason.trim() : '';
  if (reason.length < 5) return { ok: false, error: 'Give a reason (at least a few words): it is kept in the record' };
  if (reason.length > 300) return { ok: false, error: 'Keep the reason under 300 characters' };
  let campusId: number | null = null;
  if (b.campusId !== undefined && b.campusId !== null && b.campusId !== '') {
    campusId = Number(b.campusId);
    if (!Number.isInteger(campusId) || campusId < 1) return { ok: false, error: 'Invalid campus' };
  }
  return { ok: true, value: { date: b.date, type: b.type, time: b.time, campusId, reason } };
}

/** Late or on time for a record the Director enters, judged as a normal check-in would be. */
async function judge(q: Queryable, e: { campusId: number; employeeId: number; date: string; type: 'IN' | 'OUT'; time: string }) {
  const none = { shift: null, punctuality: 'NOT_APPLICABLE' as const, lateMinutes: null };
  if (e.type !== 'IN') return none;
  const day = await getDayStatus(q, e.campusId, e.date);
  if (day.holiday !== null) return none;
  const shifts = await getShifts(q, e.campusId, e.employeeId, e.date);
  let shift = pickShift(shifts, e.date, weekdayOf(e.date));
  if (!shift && day.specialWorking) shift = [1, 2, 3, 4, 5, 6].map(weekday => pickShift(shifts, e.date, weekday)).find(Boolean) ?? null;
  return { shift, ...(await judgeWithPermission(q, e.employeeId, e.date, shift, timeToMinutes(e.time))) };
}

export type ManualOutcome =
  | { ok: true; eventId: string; punctuality: string; lateMinutes: number | null; resolvedExceptions: number }
  | { ok: false; code: 'NOT_FOUND' | 'DATE' | 'TIME' | 'CAMPUS' | 'EXISTS' | 'NEEDS_IN' | 'BEFORE_IN' | 'YEAR'; message: string };

const fail = (code: Extract<ManualOutcome, { ok: false }>['code'], message: string): ManualOutcome => ({ ok: false, code, message });

export async function addManualEntry(
  pool: PoolLike, input: ManualEntryInput & { employeeId: number; userId: number; now: Date },
): Promise<ManualOutcome> {
  const ist = istParts(input.now);
  if (input.date > ist.workDate) return fail('DATE', 'You cannot add attendance for a day that has not happened yet.');
  if (input.date < addDays(ist.workDate, -MAX_BACK_DAYS)) return fail('DATE', `Attendance can be corrected for the last ${MAX_BACK_DAYS} days only.`);
  if (input.date === ist.workDate && timeToMinutes(input.time) > ist.minuteOfDay) return fail('TIME', 'That time has not come yet today.');

  return withTransaction<ManualOutcome>(pool, async q => {
    const employee = await q.query<{ id: number }>('select id from employees where id = $1', [input.employeeId]);
    if (!employee.rows[0]) return fail('NOT_FOUND', 'Employee not found');

    const [settings, year] = await Promise.all([loadSettings(q), findAcademicYearForDate(q, input.date)]);
    const outside = isOutsideAcademicYear(year);
    if (outside && !settings.allowOutsideAcademicYear) {
      return fail('YEAR', 'That date is outside every academic year. Set up the year first, or allow attendance outside it in Settings.');
    }

    // The campus: the one chosen, else the employee's own campus on that date.
    let campusId = input.campusId;
    if (campusId === null) {
      const primary = await q.query<{ campus_id: number }>(
        `select campus_id from employee_campus_assignments
          where employee_id = $1 and kind = 'PRIMARY' and start_date <= $2::date and (end_date is null or end_date >= $2::date)
          order by start_date desc limit 1`,
        [input.employeeId, input.date],
      );
      campusId = primary.rows[0]?.campus_id ?? null;
    }
    if (campusId === null) return fail('CAMPUS', 'This employee has no campus on that date. Choose the campus.');
    const campus = await q.query<{ id: number }>('select id from campuses where id = $1 and is_active', [campusId]);
    if (!campus.rows[0]) return fail('CAMPUS', 'That campus is not active.');

    // One valid check-in and one valid check-out a day.
    const existing = await q.query<{ event_type: 'IN' | 'OUT'; t: string }>(
      `select event_type, to_char(server_ts at time zone 'Asia/Kolkata', 'HH24:MI') as t
         from attendance_events where employee_id = $1 and work_date = $2::date and is_valid`,
      [input.employeeId, input.date],
    );
    const have = new Map(existing.rows.map(r => [r.event_type, r.t]));
    if (have.has(input.type)) {
      return fail('EXISTS', `This employee already has a check-${input.type === 'IN' ? 'in' : 'out'} on that day (${have.get(input.type)}). Cancel it first if it is wrong.`);
    }
    if (input.type === 'OUT') {
      const inTime = have.get('IN');
      if (!inTime) return fail('NEEDS_IN', 'There is no check-in on that day. Add the check-in first.');
      if (timeToMinutes(input.time) <= timeToMinutes(inTime)) return fail('BEFORE_IN', `The check-out must be after the check-in (${inTime}).`);
    } else {
      const outTime = have.get('OUT');
      if (outTime && timeToMinutes(input.time) >= timeToMinutes(outTime)) return fail('BEFORE_IN', `The check-in must be before the check-out (${outTime}).`);
    }

    // On time or late, from the shift, the same way a normal check-in is judged.
    const { shift, punctuality, lateMinutes } = await judge(q, { campusId, employeeId: input.employeeId, date: input.date, type: input.type, time: input.time });

    const serverTs = new Date(`${input.date}T${input.time}:00+05:30`);
    const inserted = await q.query<{ id: string }>(
      `insert into attendance_events
         (employee_id, campus_id, event_type, work_date, punctuality, late_minutes, shift_login_time, shift_logout_time, shift_grace_minutes,
          gps_result, source, server_ts, outside_academic_year, review_status, reviewed_by, reviewed_at, review_note, manual_reason, recorded_by)
       values ($1, $2, $3, $4::date, $5, $6, $7, $8, $9, 'MANUAL', 'MANUAL', $10, $11, 'APPROVED', $12, now(), $13, $13, $12)
       returning id`,
      [input.employeeId, campusId, input.type, input.date, punctuality, lateMinutes, shift?.loginTime ?? null, shift?.logoutTime ?? null,
        shift?.graceMinutes ?? null, serverTs, outside, input.userId, input.reason],
    );
    const eventId = inserted.rows[0].id;

    await q.query(
      `insert into attendance_adjustments (employee_id, work_date, event_id, field, old_value, new_value, reason, adjusted_by)
       values ($1, $2::date, $3, 'ADD_DAY', null, $4::jsonb, $5, $6)`,
      [input.employeeId, input.date, eventId, JSON.stringify({ type: input.type, time: input.time, campusId, punctuality, lateMinutes }), input.reason, input.userId],
    );

    // A check-out added by hand answers a "missing check-out" flag for that day.
    let resolvedExceptions = 0;
    if (input.type === 'OUT') {
      const resolved = await q.query<{ id: string }>(
        `update attendance_exceptions
            set status = 'RESOLVED', resolved_by = $3, resolved_at = now(), resolution_note = 'Check-out entered by the Director'
          where employee_id = $1 and work_date = $2::date and kind = 'MISSING_OUT' and status = 'OPEN'
          returning id`,
        [input.employeeId, input.date, input.userId],
      );
      for (const r of resolved.rows) {
        await q.query(
          `insert into attendance_adjustments (employee_id, work_date, event_id, field, old_value, new_value, reason, adjusted_by)
           values ($1, $2::date, $3, 'RESOLVE_EXCEPTION', $4::jsonb, $5::jsonb, $6, $7)`,
          [input.employeeId, input.date, eventId, JSON.stringify({ exceptionId: r.id, status: 'OPEN' }), JSON.stringify({ status: 'RESOLVED' }), input.reason, input.userId],
        );
      }
      resolvedExceptions = resolved.rows.length;
    }

    await writeAudit(q, {
      actorType: 'USER', actorUserId: input.userId, action: 'ATTENDANCE_MANUAL_ENTRY', entityType: 'attendance_event', entityId: eventId,
      newValue: { employeeId: input.employeeId, date: input.date, type: input.type, time: input.time, campusId, punctuality }, reason: input.reason,
    });
    return { ok: true, eventId, punctuality, lateMinutes, resolvedExceptions };
  });
}

export type CancelOutcome =
  | { ok: true }
  | { ok: false; code: 'NOT_FOUND' | 'DATE' | 'OUT_FIRST'; message: string };

/** Cancel a wrong record. It stays in the database, marked not valid, so the original is never lost. */
export async function cancelEvent(
  pool: PoolLike, input: { eventId: string; reason: string; userId: number; now: Date },
): Promise<CancelOutcome> {
  const reason = input.reason.trim();
  return withTransaction<CancelOutcome>(pool, async q => {
    const found = await q.query<{ employee_id: number; event_type: 'IN' | 'OUT'; work_date: string; t: string; source: string; is_valid: boolean }>(
      `select employee_id, event_type, to_char(work_date, 'YYYY-MM-DD') as work_date,
              to_char(server_ts at time zone 'Asia/Kolkata', 'HH24:MI') as t, source, is_valid
         from attendance_events where id = $1 for update`,
      [input.eventId],
    );
    const e = found.rows[0];
    if (!e || !e.is_valid) return { ok: false, code: 'NOT_FOUND', message: 'That record was not found, or it is already cancelled.' };
    if (e.work_date < addDays(istParts(input.now).workDate, -MAX_BACK_DAYS)) {
      return { ok: false, code: 'DATE', message: `Attendance can be corrected for the last ${MAX_BACK_DAYS} days only.` };
    }
    if (e.event_type === 'IN') {
      const out = await q.query('select 1 as one from attendance_events where employee_id = $1 and work_date = $2::date and event_type = \'OUT\' and is_valid', [e.employee_id, e.work_date]);
      if (out.rows.length > 0) return { ok: false, code: 'OUT_FIRST', message: 'This day also has a check-out. Cancel the check-out first.' };
    }
    await q.query('update attendance_events set is_valid = false where id = $1', [input.eventId]);
    await q.query(
      `insert into attendance_adjustments (employee_id, work_date, event_id, field, old_value, new_value, reason, adjusted_by)
       values ($1, $2::date, $3, 'VOID_EVENT', $4::jsonb, $5::jsonb, $6, $7)`,
      [e.employee_id, e.work_date, input.eventId, JSON.stringify({ type: e.event_type, time: e.t, source: e.source }), JSON.stringify({ isValid: false }), reason, input.userId],
    );
    await writeAudit(q, {
      actorType: 'USER', actorUserId: input.userId, action: 'ATTENDANCE_EVENT_CANCELLED', entityType: 'attendance_event', entityId: input.eventId,
      oldValue: { employeeId: e.employee_id, date: e.work_date, type: e.event_type, time: e.t, source: e.source }, newValue: { isValid: false }, reason,
    });
    return { ok: true };
  });
}

export type CorrectOutcome =
  | { ok: true; punctuality: string; lateMinutes: number | null; previous: { time: string; punctuality: string; lateMinutes: number | null }; saved: boolean }
  | { ok: false; code: 'NOT_FOUND' | 'DATE' | 'TIME' | 'BEFORE_IN'; message: string };

/**
 * Replace the time of a record: the old one is kept as cancelled and a record by the Director takes its place.
 * With preview, only says what would happen.
 */
export async function correctEventTime(
  pool: PoolLike, input: { eventId: string; time: string; reason: string; userId: number; now: Date; preview: boolean },
): Promise<CorrectOutcome> {
  const ist = istParts(input.now);
  return withTransaction<CorrectOutcome>(pool, async q => {
    const found = await q.query<{ employee_id: number; campus_id: number; event_type: 'IN' | 'OUT'; work_date: string; t: string; punctuality: string; late_minutes: number | null; outside_academic_year: boolean; is_valid: boolean }>(
      `select employee_id, campus_id, event_type, to_char(work_date, 'YYYY-MM-DD') as work_date,
              to_char(server_ts at time zone 'Asia/Kolkata', 'HH24:MI') as t, punctuality, late_minutes, outside_academic_year, is_valid
         from attendance_events where id = $1 for update`,
      [input.eventId],
    );
    const e = found.rows[0];
    if (!e || !e.is_valid) return { ok: false, code: 'NOT_FOUND', message: 'That record was not found, or it is already cancelled.' };
    if (e.work_date < addDays(ist.workDate, -MAX_BACK_DAYS)) return { ok: false, code: 'DATE', message: `Attendance can be corrected for the last ${MAX_BACK_DAYS} days only.` };
    if (e.work_date === ist.workDate && timeToMinutes(input.time) > ist.minuteOfDay) return { ok: false, code: 'TIME', message: 'That time has not come yet today.' };
    if (input.time === e.t) return { ok: false, code: 'TIME', message: 'That is the time already recorded.' };

    const other = await q.query<{ t: string }>(
      `select to_char(server_ts at time zone 'Asia/Kolkata', 'HH24:MI') as t from attendance_events
        where employee_id = $1 and work_date = $2::date and event_type = $3 and is_valid`,
      [e.employee_id, e.work_date, e.event_type === 'IN' ? 'OUT' : 'IN'],
    );
    const otherTime = other.rows[0]?.t;
    if (otherTime && (e.event_type === 'IN' ? timeToMinutes(input.time) >= timeToMinutes(otherTime) : timeToMinutes(input.time) <= timeToMinutes(otherTime))) {
      return { ok: false, code: 'BEFORE_IN', message: e.event_type === 'IN' ? `The check-in must be before the check-out (${otherTime}).` : `The check-out must be after the check-in (${otherTime}).` };
    }

    const verdict = await judge(q, { campusId: e.campus_id, employeeId: e.employee_id, date: e.work_date, type: e.event_type, time: input.time });
    const previous = { time: e.t, punctuality: e.punctuality, lateMinutes: e.late_minutes };
    const result = { ok: true as const, punctuality: verdict.punctuality, lateMinutes: verdict.lateMinutes, previous };
    if (input.preview) return { ...result, saved: false };

    await q.query('update attendance_events set is_valid = false where id = $1', [input.eventId]);
    const inserted = await q.query<{ id: string }>(
      `insert into attendance_events
         (employee_id, campus_id, event_type, work_date, punctuality, late_minutes, shift_login_time, shift_logout_time, shift_grace_minutes,
          gps_result, source, server_ts, outside_academic_year, review_status, reviewed_by, reviewed_at, review_note, manual_reason, recorded_by)
       values ($1, $2, $3, $4::date, $5, $6, $7, $8, $9, 'MANUAL', 'MANUAL', $10, $11, 'APPROVED', $12, now(), $13, $13, $12)
       returning id`,
      [e.employee_id, e.campus_id, e.event_type, e.work_date, verdict.punctuality, verdict.lateMinutes, verdict.shift?.loginTime ?? null, verdict.shift?.logoutTime ?? null,
        verdict.shift?.graceMinutes ?? null, new Date(`${e.work_date}T${input.time}:00+05:30`), e.outside_academic_year, input.userId, input.reason],
    );
    await q.query(
      `insert into attendance_adjustments (employee_id, work_date, event_id, field, old_value, new_value, reason, adjusted_by)
       values ($1, $2::date, $3, $4, $5::jsonb, $6::jsonb, $7, $8)`,
      [e.employee_id, e.work_date, inserted.rows[0].id, e.event_type === 'IN' ? 'IN_TIME' : 'OUT_TIME',
        JSON.stringify({ eventId: input.eventId, ...previous }), JSON.stringify({ time: input.time, punctuality: verdict.punctuality, lateMinutes: verdict.lateMinutes }), input.reason, input.userId],
    );
    await writeAudit(q, {
      actorType: 'USER', actorUserId: input.userId, action: 'ATTENDANCE_TIME_CORRECTED', entityType: 'attendance_event', entityId: inserted.rows[0].id,
      oldValue: { eventId: input.eventId, ...previous }, newValue: { time: input.time, punctuality: verdict.punctuality }, reason: input.reason,
    });
    return { ...result, saved: true };
  });
}

/** A preview needs only the time; saving also needs a reason. */
export function validateCorrection(body: unknown): Result<{ time: string; reason: string; preview: boolean }> {
  const b = (body ?? {}) as { time?: unknown; reason?: unknown; preview?: unknown };
  if (typeof b.time !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(b.time)) return { ok: false, error: 'Enter the time as hours and minutes' };
  const preview = b.preview === true;
  const reason = typeof b.reason === 'string' ? b.reason.trim() : '';
  if (!preview && reason.length < 5) return { ok: false, error: 'Give a reason (at least a few words): it is kept in the record' };
  if (reason.length > 300) return { ok: false, error: 'Keep the reason under 300 characters' };
  return { ok: true, value: { time: b.time, reason, preview } };
}

export function validateCancel(body: unknown): Result<{ reason: string }> {
  const reason = typeof (body as { reason?: unknown })?.reason === 'string' ? (body as { reason: string }).reason.trim() : '';
  if (reason.length < 5) return { ok: false, error: 'Give a reason (at least a few words): it is kept in the record' };
  if (reason.length > 300) return { ok: false, error: 'Keep the reason under 300 characters' };
  return { ok: true, value: { reason } };
}
