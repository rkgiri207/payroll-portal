/**
 * An approved permission that covers the start of the shift moves that day's start to the end of the permission.
 * The usual grace applies after it, and late minutes are counted the usual way. Only that date is affected.
 */
import { writeAudit } from './auditStore';
import type { Queryable } from './db';
import { evaluatePunctuality, type PunctualityResult, type ShiftRow } from './shift';
import { timeToMinutes } from './time';

export interface Span { start: number; end: number }

/** Where the day starts after the permissions. Back-to-back permissions are followed one after another. */
export function permittedStart(loginMinutes: number, spans: Span[]): number {
  let start = loginMinutes;
  for (const span of [...spans].sort((a, b) => a.start - b.start)) {
    if (span.start <= start && span.end > start) start = span.end;
  }
  return start;
}

const asTime = (minutes: number): string => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

async function approvedSpans(q: Queryable, employeeId: number, date: string): Promise<Span[]> {
  const { rows } = await q.query<{ start_time: string; end_time: string }>(
    `select start_time::text as start_time, end_time::text as end_time from permission_requests
      where employee_id = $1 and permission_date = $2::date and status = 'APPROVED'`,
    [employeeId, date],
  );
  return rows.map(r => ({ start: timeToMinutes(r.start_time), end: timeToMinutes(r.end_time) }));
}

/** On time or late at this minute, allowing for approved permissions. Permissions are only read for a late arrival. */
export async function judgeWithPermission(
  q: Queryable, employeeId: number, date: string, shift: ShiftRow | null, minute: number,
): Promise<PunctualityResult> {
  const plain = evaluatePunctuality(shift, minute);
  if (!shift || plain.punctuality !== 'LATE') return plain;
  const start = permittedStart(timeToMinutes(shift.loginTime), await approvedSpans(q, employeeId, date));
  return evaluatePunctuality({ ...shift, loginTime: asTime(start) }, minute);
}

/**
 * Work the day's check-in out again after a permission is approved or cancelled. Before migration 22 the database
 * refuses the change; the permission decision itself still goes through.
 */
export async function recheckCheckIn(q: Queryable, employeeId: number, date: string, permissionId: string): Promise<void> {
  const { rows } = await q.query<{ id: string; punctuality: string; late_minutes: number | null; login: string; grace: number; at: string }>(
    `select id, punctuality, late_minutes, shift_login_time::text as login, coalesce(shift_grace_minutes, 0) as grace,
            to_char(server_ts at time zone 'Asia/Kolkata', 'HH24:MI') as at
       from attendance_events
      where employee_id = $1 and work_date = $2::date and event_type = 'IN' and is_valid
        and punctuality in ('ON_TIME', 'LATE') and shift_login_time is not null`,
    [employeeId, date],
  );
  const event = rows[0];
  if (!event) return;
  const start = permittedStart(timeToMinutes(event.login), await approvedSpans(q, employeeId, date));
  const late = timeToMinutes(event.at) - (start + Number(event.grace));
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
    oldValue: { punctuality: event.punctuality, lateMinutes: event.late_minutes }, newValue: next, reason: `Permission ${permissionId}`,
  });
}
