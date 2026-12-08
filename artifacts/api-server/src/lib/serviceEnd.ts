/**
 * Everyone's service ends on 30 April. April is paid in full (the last working day is set to the 30th); from 1 May
 * the person is switched off. Only the Director brings people back, from 1 June, with a new joining date.
 */
import { writeAudit } from './attendance/auditStore';
import { withTransaction, type PoolLike, type Queryable } from './attendance/db';
import { isValidDate } from './attendance/adminValidation';

/** The rule starts here: no earlier 30 April ever ends anyone. */
export const FIRST_END_YEAR = 2027;

/** The most recent 30 April that is over, or null before the rule has ever applied. */
export function latestPassedEnd(today: string): { year: number; date: string } | null {
  const y = Number(today.slice(0, 4));
  const year = today.slice(5) > '04-30' ? y : y - 1;
  return year >= FIRST_END_YEAR ? { year, date: `${year}-04-30` } : null;
}

/**
 * Applied once for each 30 April, in a single statement, so it happens completely or not at all. Anyone who joins
 * after that date, or is added later, is not touched. Returns how many people were ended.
 */
export async function applyServiceEnd(q: Queryable, today: string): Promise<number> {
  const end = latestPassedEnd(today);
  if (!end) return 0;
  try {
    const { rows } = await q.query<{ n: number }>(
      `with run as (
         insert into service_end_runs (year) values ($1) on conflict (year) do nothing returning year),
       ended as (
         insert into service_history (employee_id, joined_on, ended_on)
         select e.id, e.joining_date, $2::date from employees e
          where exists (select 1 from run) and e.status = 'ACTIVE' and (e.joining_date is null or e.joining_date <= $2::date)
         on conflict (employee_id, ended_on) do nothing
         returning employee_id),
       paid_up_to as (
         update employee_salary_setup s set last_working_day = $2::date, updated_at = now()
          where s.employee_id in (select employee_id from ended) and (s.last_working_day is null or s.last_working_day > $2::date)),
       off as (
         update employees set status = 'INACTIVE' where id in (select employee_id from ended) returning id)
       select count(*)::int as n from off`,
      [end.year, end.date],
    );
    return rows[0]?.n ?? 0;
  } catch (error) {
    // Before migration 21 the rule is simply not there.
    if ((error as { code?: string }).code === '42P01') return 0;
    throw error;
  }
}

export interface RejoinCandidate {
  employeeId: number; employeeCode: string; employeeName: string; joinedOn: string | null; endedOn: string; monthlyGross: number | null;
}

export async function listRejoinCandidates(q: Queryable): Promise<RejoinCandidate[]> {
  const { rows } = await q.query<{ employee_id: number; employee_code: string; employee_name: string; joined_on: string | null; ended_on: string; monthly_gross: number | null }>(
    `select * from (
       select distinct on (h.employee_id) h.employee_id, e.employee_code, e.employee_name, h.joined_on::text as joined_on,
              h.ended_on::text as ended_on, h.rejoined_on, s.monthly_gross::float8 as monthly_gross
         from service_history h join employees e on e.id = h.employee_id
         left join employee_salary_setup s on s.employee_id = h.employee_id
        where e.status = 'INACTIVE'
        order by h.employee_id, h.ended_on desc) latest
      where latest.rejoined_on is null order by latest.employee_name, latest.employee_id`,
  );
  return rows.map(r => ({
    employeeId: r.employee_id, employeeCode: r.employee_code, employeeName: r.employee_name,
    joinedOn: r.joined_on, endedOn: r.ended_on, monthlyGross: r.monthly_gross,
  }));
}

/** Rejoining is open from 1 June to 30 April. It is closed in May. */
export const rejoinOpen = (today: string): boolean => today.slice(5, 7) !== '05';

export interface RejoinItem { employeeId: number; date: string }

/** Everyone chosen comes back, or nobody does. */
export async function rejoinStaff(
  pool: PoolLike, input: { items: RejoinItem[]; today: string; userId: number },
): Promise<{ ok: true; rejoined: number } | { ok: false; error: string }> {
  if (!rejoinOpen(input.today)) return { ok: false, error: 'Staff can be rejoined from 1 June.' };
  if (input.items.length === 0) return { ok: false, error: 'Choose at least one person.' };
  if (new Set(input.items.map(i => i.employeeId)).size !== input.items.length) return { ok: false, error: 'Someone is listed twice.' };

  const waiting = new Map((await listRejoinCandidates(pool)).map(c => [c.employeeId, c]));
  const latest = new Date(`${input.today}T00:00:00Z`);
  latest.setUTCDate(latest.getUTCDate() + 92);
  const limit = latest.toISOString().slice(0, 10);
  const aprils = new Set<number>();

  for (const item of input.items) {
    const person = waiting.get(item.employeeId);
    if (!person) return { ok: false, error: 'Someone chosen is not waiting to rejoin. Reload the page.' };
    const year = Number(person.endedOn.slice(0, 4));
    if (!isValidDate(item.date) || item.date < `${year}-06-01` || item.date.slice(5, 7) === '05') {
      return { ok: false, error: `${person.employeeName}: the rejoining date must be 1 June ${year} or later, and not in May.` };
    }
    if (item.date > limit) return { ok: false, error: `${person.employeeName}: the rejoining date is more than 3 months away.` };
    aprils.add(year);
  }

  // A new joining date would drop the person from an April payroll that has not been made yet.
  for (const year of aprils) {
    const run = await pool.query(`select 1 from payroll_runs where payroll_month = 4 and payroll_year = $1 and status <> 'CANCELLED' limit 1`, [year]);
    if (run.rows.length === 0) return { ok: false, error: `Finalise or upload the April ${year} payroll first, so that April salary is not lost.` };
  }

  await withTransaction(pool, async q => {
    for (const item of input.items) {
      const claimed = await q.query(
        `update service_history set rejoined_on = $2::date, rejoined_by = $3, rejoined_at = now()
          where employee_id = $1 and rejoined_on is null and ended_on = $4::date`,
        [item.employeeId, item.date, input.userId, waiting.get(item.employeeId)!.endedOn],
      );
      if (!claimed.rowCount) throw new Error('Already rejoined');
      await q.query(`update employees set status = 'ACTIVE', joining_date = $2::date, updated_at = now() where id = $1`, [item.employeeId, item.date]);
      await q.query('update employee_salary_setup set last_working_day = null, updated_at = now() where employee_id = $1', [item.employeeId]);
      await writeAudit(q, {
        actorType: 'USER', actorUserId: input.userId, action: 'EMPLOYEE_REJOINED', entityType: 'employee', entityId: String(item.employeeId),
        oldValue: { joiningDate: waiting.get(item.employeeId)!.joinedOn }, newValue: { joiningDate: item.date },
      });
    }
  });
  return { ok: true, rejoined: input.items.length };
}

/** True while the person's service has ended and they have not been rejoined. */
export async function awaitingRejoin(q: Queryable, employeeId: number): Promise<boolean> {
  try {
    const { rows } = await q.query('select 1 from service_history where employee_id = $1 and rejoined_on is null limit 1', [employeeId]);
    return rows.length > 0;
  } catch (error) {
    if ((error as { code?: string }).code === '42P01') return false;
    throw error;
  }
}
