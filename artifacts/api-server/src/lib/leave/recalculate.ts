/**
 * Which part of a balance may pay for a leave, and recalculating approved leave once a balance has been credited.
 *
 * A leave can only use days credited up to the end of the month it starts in (a December leave never uses January's
 * monthly credit), and never more than is left today. Deductions and reversals are counted at their leave's date.
 */
import { writeAudit } from '../attendance/auditStore';
import { withTransaction, type PoolLike, type Queryable } from '../attendance/db';

export interface LeaveFacts {
  employeeId: number; leaveTypeId: number; academicYearId: number; startDate: string; endDate: string;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

export async function balancesFor(q: Queryable, r: LeaveFacts): Promise<{ balance: number; usable: number }> {
  const { rows } = await q.query<{ balance: number; by_month: number | undefined }>(
    `select coalesce((select balance from leave_balances where employee_id = $1 and leave_type_id = $2 and academic_year_id = $3), 0)::float8 as balance,
            coalesce((select sum(l.amount) from leave_ledger l
                       where l.employee_id = $1 and l.leave_type_id = $2 and l.academic_year_id = $3
                         and coalesce((select x.start_date from leave_requests x where x.id = l.request_id), l.effective_date)
                             < (date_trunc('month', $4::date) + interval '1 month')::date), 0)::float8 as by_month`,
    [r.employeeId, r.leaveTypeId, r.academicYearId, r.startDate],
  );
  const balance = rows[0]?.balance ?? 0;
  return { balance, usable: Math.min(balance, rows[0]?.by_month ?? balance) };
}

export type Recalculation =
  | { possible: true; paidDays: number; lopDays: number; extraDays: number; balance: number; balanceAfter: number }
  | { possible: false; why: string };

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** Why an existing leave's cost can no longer be touched: its year is closed or its month is paid. */
export async function changeBlock(q: Queryable, r: Pick<LeaveFacts, 'academicYearId' | 'startDate' | 'endDate'>): Promise<string | null> {
  const closed = await q.query('select 1 from leave_year_closures where academic_year_id = $1', [r.academicYearId]);
  if (closed.rows.length > 0) return 'The leave year is closed';
  const run = await q.query<{ payroll_month: number }>(
    `select payroll_month from payroll_runs
      where status <> 'CANCELLED' and make_date(payroll_year, payroll_month, 1)
            between date_trunc('month', $1::date)::date and $2::date
      order by payroll_year, payroll_month limit 1`,
    [r.startDate, r.endDate],
  );
  return run.rows[0] ? `${MONTHS[run.rows[0].payroll_month - 1]} payroll is finalised` : null;
}

/** What recalculating an approved leave with days without pay would do, or why it cannot. */
export async function planRecalculation(
  q: Queryable, r: LeaveFacts & { paidDays: number; lopDays: number },
): Promise<Recalculation> {
  const no = (why: string): Recalculation => ({ possible: false, why });
  const type = await q.query<{ name: string; tracks_balance: boolean }>('select name, tracks_balance from leave_types where id = $1', [r.leaveTypeId]);
  if (!type.rows[0]?.tracks_balance) return no(`${type.rows[0]?.name ?? 'This leave type'} is always without pay`);
  const blocked = await changeBlock(q, r);
  if (blocked) return no(blocked);

  const { balance, usable } = await balancesFor(q, r);
  const extraDays = round2(Math.min(r.lopDays, Math.max(usable, 0)));
  if (extraDays <= 0) return no('No balance to use');
  return {
    possible: true, extraDays, paidDays: round2(r.paidDays + extraDays), lopDays: round2(r.lopDays - extraDays),
    balance, balanceAfter: round2(balance - extraDays),
  };
}

export type RecalculateOutcome =
  | { ok: true; paidDays: number; lopDays: number; extraDays: number }
  | { ok: false; code: 'NOT_FOUND' | 'NOT_POSSIBLE' | 'NEEDS_UPDATE'; message: string };

export async function recalculateLeave(pool: PoolLike, input: { requestId: string; userId: number }): Promise<RecalculateOutcome> {
  try {
    return await withTransaction<RecalculateOutcome>(pool, async q => {
      const { rows } = await q.query<{ employee_id: number; leave_type_id: number; academic_year_id: number; start_date: string; end_date: string; status: string; paid_days: number; lop_days: number }>(
        `select employee_id, leave_type_id, academic_year_id, to_char(start_date, 'YYYY-MM-DD') as start_date, to_char(end_date, 'YYYY-MM-DD') as end_date,
                status, paid_days::float8 as paid_days, lop_days::float8 as lop_days
           from leave_requests where id = $1 for update`,
        [input.requestId],
      );
      const row = rows[0];
      if (!row) return { ok: false, code: 'NOT_FOUND', message: 'Leave request not found' };
      if (row.status !== 'APPROVED' || row.lop_days <= 0) return { ok: false, code: 'NOT_POSSIBLE', message: 'Only approved leave with days without pay can be recalculated.' };
      const facts = {
        employeeId: row.employee_id, leaveTypeId: row.leave_type_id, academicYearId: row.academic_year_id,
        startDate: row.start_date, endDate: row.end_date, paidDays: row.paid_days, lopDays: row.lop_days,
      };
      // The same lock approval takes, so two actions cannot spend the same days.
      await q.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [`leave-balance:${facts.employeeId}:${facts.leaveTypeId}:${facts.academicYearId}`]);
      const plan = await planRecalculation(q, facts);
      if (!plan.possible) return { ok: false, code: 'NOT_POSSIBLE', message: `${plan.why}.` };

      await q.query(`select set_config('leave.recalculate', 'on', true)`);
      await q.query('update leave_requests set paid_days = $2, lop_days = $3 where id = $1', [input.requestId, plan.paidDays, plan.lopDays]);
      await q.query(
        `insert into leave_ledger (employee_id, leave_type_id, academic_year_id, entry_type, amount, effective_date, request_id, reason, created_by)
         values ($1, $2, $3, 'DEDUCTION', $4, $5::date, $6, 'Recalculated with a later credit', $7)`,
        [facts.employeeId, facts.leaveTypeId, facts.academicYearId, -plan.extraDays, facts.startDate, input.requestId, input.userId],
      );
      await q.query(`select set_config('leave.recalculate', 'off', true)`);
      await writeAudit(q, {
        actorType: 'USER', actorUserId: input.userId, action: 'LEAVE_RECALCULATED', entityType: 'leave_request', entityId: input.requestId,
        oldValue: { paid: facts.paidDays, lop: facts.lopDays }, newValue: { paid: plan.paidDays, lop: plan.lopDays },
      });
      return { ok: true, paidDays: plan.paidDays, lopDays: plan.lopDays, extraDays: plan.extraDays };
    });
  } catch (error) {
    // Before migration 23 the database keeps approved figures locked.
    if (String((error as Error).message).includes('split can only change') || (error as { code?: string }).code === '23505') {
      return { ok: false, code: 'NEEDS_UPDATE', message: 'The database update for recalculating (migration 23) has not been run yet.' };
    }
    throw error;
  }
}
