import type { Queryable } from './attendance/db';
import { applyServiceEnd, awaitingRejoin } from './serviceEnd';

/**
 * Someone is leaving. They stay ACTIVE (attendance, leave and payroll all keep working) until the end of their
 * last working day, then they are made INACTIVE automatically. A date already in the past makes them inactive at once.
 * The date is kept on their salary set-up, which is where payroll reads it to pay them up to that day.
 * Where the payroll tables do not exist yet (before migration 13), a date cannot be kept, so they are made inactive at once.
 */
export type LeavingResult = { ok: true; status: 'ACTIVE' | 'INACTIVE'; scheduled: boolean; dateKept: boolean } | { ok: false; error: string };

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const noTable = (e: unknown): boolean => (e as { code?: string })?.code === '42P01' || (e as { code?: string })?.code === '42703';

export function validateLastDay(value: unknown, today: string): { ok: true; date: string | null } | { ok: false; error: string } {
  if (value === undefined || value === null || value === '') return { ok: true, date: null };
  if (typeof value !== 'string' || !DAY.test(value) || new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) !== value) return { ok: false, error: 'The last working day must be a real date' };
  const limit = new Date(`${today}T00:00:00Z`); limit.setUTCDate(limit.getUTCDate() + 92);
  if (value > limit.toISOString().slice(0, 10)) return { ok: false, error: 'The last working day is more than 3 months away' };
  if (value < '2000-01-01') return { ok: false, error: 'The last working day is too far in the past' };
  return { ok: true, date: value };
}

/** Decide, and record, what a status change means. The caller applies `status` to the employee. */
export async function planStatusChange(q: Queryable, employeeId: number, wanted: 'ACTIVE' | 'INACTIVE', lastDay: string | null, today: string): Promise<LeavingResult> {
  try {
    if (wanted === 'ACTIVE') {
      if (await awaitingRejoin(q, employeeId)) return { ok: false, error: 'Their service ended on 30 April. Use "Rejoin staff" on the Employees page (from 1 June).' };
      await q.query(`update employee_salary_setup set last_working_day = null where employee_id = $1 and last_working_day is not null`, [employeeId]);
      return { ok: true, status: 'ACTIVE', scheduled: false, dateKept: false };
    }
    if (lastDay === null) return { ok: true, status: 'INACTIVE', scheduled: false, dateKept: false };
    const set = await q.query(`update employee_salary_setup set last_working_day = $2::date, updated_at = now() where employee_id = $1`, [employeeId, lastDay]);
    const kept = (set.rowCount ?? 0) > 0;
    const scheduled = kept && lastDay >= today;
    return { ok: true, status: scheduled ? 'ACTIVE' : 'INACTIVE', scheduled, dateKept: kept };
  } catch (e) {
    if (noTable(e)) return { ok: true, status: wanted, scheduled: false, dateKept: false };
    throw e;
  }
}

/** Run each day by the sweeper: everyone whose last working day has passed becomes inactive. Returns how many. */
export async function deactivateLeavers(q: Queryable, today: string): Promise<number> {
  // Everyone's service ends on 30 April; this runs once, the first time anything happens after it.
  await applyServiceEnd(q, today);
  try {
    const r = await q.query(
      `update employees set status = 'INACTIVE' where status = 'ACTIVE'
         and id in (select employee_id from employee_salary_setup where last_working_day is not null and last_working_day < $1::date)`, [today]);
    return r.rowCount ?? 0;
  } catch (e) {
    if (noTable(e)) return 0;
    throw e;
  }
}
