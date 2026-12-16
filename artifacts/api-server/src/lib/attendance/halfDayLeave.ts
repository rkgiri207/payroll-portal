/**
 * People on approved half-day leave, as the attendance screens need them.
 *
 *  - Morning half-day leave: they are not expected until the afternoon starts (the campus's own afternoon time, or the
 *    middle of the shift), plus the usual grace. Until then they are not "not marked yet".
 *  - Afternoon half-day leave: they are expected in the morning as normal, and they leave at midday, so no "missing
 *    check-out" is raised for them.
 */
import { getShifts } from './campusData';
import type { Queryable } from './db';
import { shiftMiddle } from './permissionLate';
import { EXPECTED_FILTER } from './expectedSql';
import { pickShift } from './shift';
import { timeToMinutes } from './time';

export interface NotDueYet { employeeId: number; campusName: string }

/**
 * Expected people on approved morning half-day leave who have not checked in, while it is still before their afternoon
 * start plus grace. `nowMinute` is the India minute of the day, for today only: pass null for any other day and nobody
 * is excused (a past morning-leave person who never came in the afternoon is genuinely not marked).
 */
export async function morningLeaveNotDue(q: Queryable, workDate: string, weekday: number, nowMinute: number | null): Promise<NotDueYet[]> {
  if (nowMinute === null) return [];
  const { rows } = await q.query<{ employee_id: number; campus_id: number; campus_name: string; afternoon: string | null }>(
    `select distinct on (a.employee_id) a.employee_id, a.campus_id, c.name as campus_name, to_jsonb(c)->>'afternoon_start' as afternoon
       from employee_campus_assignments a
       join attendance_employees ae on ae.employee_id = a.employee_id
       join employees e on e.id = a.employee_id
       join campuses c on c.id = a.campus_id and c.is_active
      where ${EXPECTED_FILTER}
        and exists (select 1 from leave_request_days d join leave_requests r on r.id = d.request_id
                     where d.employee_id = a.employee_id and d.leave_date = $1::date and d.counts_toward_cap and d.fraction = 0.5
                       and r.status = 'APPROVED' and r.day_mode = 'FIRST_HALF')
        and not exists (select 1 from attendance_events ev where ev.employee_id = a.employee_id
                         and ev.work_date = $1::date and ev.event_type = 'IN' and ev.is_valid)
      order by a.employee_id, a.kind`,
    [workDate, weekday],
  );
  const out: NotDueYet[] = [];
  for (const r of rows) {
    const shift = pickShift(await getShifts(q, r.campus_id, r.employee_id, workDate), workDate, weekday);
    if (!shift) continue;
    const start = r.afternoon ? timeToMinutes(r.afternoon) : shiftMiddle(timeToMinutes(shift.loginTime), timeToMinutes(shift.logoutTime));
    if (nowMinute <= start + shift.graceMinutes) out.push({ employeeId: r.employee_id, campusName: r.campus_name });
  }
  return out;
}

/** True when the person has approved afternoon half-day leave on this date (so no check-out is expected at the end of the shift). */
export async function onAfternoonLeave(q: Queryable, employeeId: number, workDate: string): Promise<boolean> {
  const { rows } = await q.query(
    `select 1 from leave_request_days d join leave_requests r on r.id = d.request_id
      where d.employee_id = $1 and d.leave_date = $2::date and d.counts_toward_cap and d.fraction = 0.5
        and r.status = 'APPROVED' and r.day_mode = 'SECOND_HALF' limit 1`,
    [employeeId, workDate],
  );
  return rows.length > 0;
}

/**
 * Late marks from before the half-day rule existed: today's and yesterday's late check-ins of people on approved morning
 * half-day leave are judged again. It changes nothing when the mark is already right, so it is safe on every sweep.
 */
export async function recheckMorningLeaveLates(q: Queryable, fromDate: string, toDate: string, recheck: (employeeId: number, date: string) => Promise<void>): Promise<number> {
  const { rows } = await q.query<{ employee_id: number; work_date: string }>(
    `select distinct ev.employee_id, ev.work_date::text as work_date
       from attendance_events ev
      where ev.work_date between $1::date and $2::date and ev.event_type = 'IN' and ev.is_valid and ev.punctuality = 'LATE'
        and exists (select 1 from leave_request_days d join leave_requests r on r.id = d.request_id
                     where d.employee_id = ev.employee_id and d.leave_date = ev.work_date and d.counts_toward_cap and d.fraction = 0.5
                       and r.status = 'APPROVED' and r.day_mode = 'FIRST_HALF')`,
    [fromDate, toDate],
  );
  for (const r of rows) await recheck(r.employee_id, r.work_date);
  return rows.length;
}
