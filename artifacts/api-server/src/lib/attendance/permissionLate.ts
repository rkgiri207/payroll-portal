/**
 * An approved permission that covers the start of the shift moves that day's start to the end of the permission.
 * So does approved morning half-day leave: the day then starts when the afternoon half starts (the campus's own time,
 * or the middle of the shift when it has none). After a permission no grace is added: the allowed time is the permission only, and late minutes are counted from its end. After morning half-day leave the usual grace follows. Only that date is affected. Afternoon half-day leave does not change the start.
 */
import { writeAudit } from './auditStore';
import type { Queryable } from './db';
import { evaluatePunctuality, type PunctualityResult, type ShiftRow } from './shift';
import { timeToMinutes } from './time';

/** `leave` marks the morning covered by half-day leave; a permission has no such mark. */
export interface Span { start: number; end: number; leave?: boolean }

/**
 * Where the day starts after the permissions. Back-to-back permissions are followed one after another.
 * A permission that begins within the grace minutes after the shift start still covers the start (the grace is free anyway),
 * so a permission from 9:05 on a 9:00 shift with 5 minutes' grace counts.
 */
export function permittedStart(loginMinutes: number, spans: Span[], graceMinutes = 0): number {
  return permittedWindow(loginMinutes, spans, graceMinutes).start;
}

/** The start after the spans, and whether the shift's grace still follows it (it does after half-day leave, never after a permission). */
export function permittedWindow(loginMinutes: number, spans: Span[], graceMinutes = 0): { start: number; graceFollows: boolean } {
  let start = loginMinutes;
  let reach = loginMinutes + graceMinutes;
  let graceFollows = true;
  for (const span of [...spans].sort((a, b) => a.start - b.start)) {
    if (span.start <= reach && span.end > start) { start = span.end; reach = span.end; graceFollows = span.leave === true; }
  }
  return { start, graceFollows };
}

const asTime = (minutes: number): string => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

/** The middle of the shift, used when the campus has not set when its afternoon starts. */
export const shiftMiddle = (loginMinutes: number, logoutMinutes: number): number => Math.round((loginMinutes + logoutMinutes) / 2);

/**
 * The morning that approved first-half leave covers on this date: from the shift's start to the afternoon start.
 * Read with to_jsonb so it also works before migration 27 (no afternoon time yet: the middle of the shift is used).
 */
async function morningLeaveSpan(q: Queryable, employeeId: number, date: string, loginMinutes: number, logoutMinutes: number | null): Promise<Span | null> {
  const { rows } = await q.query<{ afternoon: string | null }>(
    `select to_jsonb(c)->>'afternoon_start' as afternoon
       from leave_request_days d
       join leave_requests r on r.id = d.request_id
       join campuses c on c.id = d.campus_id
      where d.employee_id = $1 and d.leave_date = $2::date and d.counts_toward_cap and d.fraction = 0.5
        and r.status = 'APPROVED' and r.day_mode = 'FIRST_HALF'
      limit 1`,
    [employeeId, date],
  );
  if (rows.length === 0) return null;
  const set = rows[0]!.afternoon ? timeToMinutes(rows[0]!.afternoon) : null;
  const end = set ?? (logoutMinutes === null ? null : shiftMiddle(loginMinutes, logoutMinutes));
  return end !== null && end > loginMinutes ? { start: loginMinutes, end } : null;
}

async function approvedSpans(q: Queryable, employeeId: number, date: string, loginMinutes: number, logoutMinutes: number | null): Promise<Span[]> {
  const { rows } = await q.query<{ start_time: string; end_time: string }>(
    `select start_time::text as start_time, end_time::text as end_time from permission_requests
      where employee_id = $1 and permission_date = $2::date and status = 'APPROVED'`,
    [employeeId, date],
  );
  const spans = rows.map(r => ({ start: timeToMinutes(r.start_time), end: timeToMinutes(r.end_time) }));
  const morning = await morningLeaveSpan(q, employeeId, date, loginMinutes, logoutMinutes);
  return morning ? [...spans, { ...morning, leave: true }] : spans;
}

/** On time or late at this minute, allowing for approved permissions. Permissions are only read for a late arrival. */
export async function judgeWithPermission(
  q: Queryable, employeeId: number, date: string, shift: ShiftRow | null, minute: number,
): Promise<PunctualityResult> {
  const plain = evaluatePunctuality(shift, minute);
  if (!shift || plain.punctuality !== 'LATE') return plain;
  const login = timeToMinutes(shift.loginTime);
  const { start, graceFollows } = permittedWindow(login, await approvedSpans(q, employeeId, date, login, timeToMinutes(shift.logoutTime)), shift.graceMinutes);
  // After a permission only the permission is allowed for: no grace is added. After half-day leave the grace still follows.
  return evaluatePunctuality({ ...shift, loginTime: asTime(start), graceMinutes: graceFollows ? shift.graceMinutes : 0 }, minute);
}

/**
 * Work the day's check-in out again after a permission is approved or cancelled. Before migration 22 the database
 * refuses the change; the permission decision itself still goes through.
 */
export async function recheckCheckIn(q: Queryable, employeeId: number, date: string, sourceId: string, source: 'Permission' | 'Leave' = 'Permission'): Promise<void> {
  const { rows } = await q.query<{ id: string; punctuality: string; late_minutes: number | null; login: string; logout: string | null; grace: number; at: string }>(
    `select id, punctuality, late_minutes, shift_login_time::text as login, shift_logout_time::text as logout, coalesce(shift_grace_minutes, 0) as grace,
            to_char(server_ts at time zone 'Asia/Kolkata', 'HH24:MI') as at
       from attendance_events
      where employee_id = $1 and work_date = $2::date and event_type = 'IN' and is_valid
        and punctuality in ('ON_TIME', 'LATE') and shift_login_time is not null`,
    [employeeId, date],
  );
  const event = rows[0];
  if (!event) return;
  const login = timeToMinutes(event.login);
  const { start, graceFollows } = permittedWindow(login, await approvedSpans(q, employeeId, date, login, event.logout ? timeToMinutes(event.logout) : null), Number(event.grace));
  const late = timeToMinutes(event.at) - (start + (graceFollows ? Number(event.grace) : 0));
  const next = late > 0 ? { punctuality: 'LATE', lateMinutes: late } : { punctuality: 'ON_TIME', lateMinutes: null };
  if (next.punctuality === event.punctuality && next.lateMinutes === event.late_minutes) return;

  await q.query('savepoint permission_recheck');
  try {
    await q.query(`select set_config('attendance.permission_recheck', 'on', true)`);
    await q.query('update attendance_events set punctuality = $2, late_minutes = $3 where id = $1', [event.id, next.punctuality, next.lateMinutes]);
    await q.query(`select set_config('attendance.permission_recheck', 'off', true)`);
    await q.query('release savepoint permission_recheck');
  } catch (error) {
    await q.query('rollback to savepoint permission_recheck');
    if (!String((error as Error).message).includes('append-only')) throw error;
    return;
  }
  await writeAudit(q, {
    actorType: 'SYSTEM', action: 'LATE_MARK_RECHECKED', entityType: 'attendance_event', entityId: event.id,
    oldValue: { punctuality: event.punctuality, lateMinutes: event.late_minutes }, newValue: next, reason: `${source} ${sourceId}`,
  });
}
