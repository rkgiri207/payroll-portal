import { writeAudit } from '../attendance/auditStore';
import { withTransaction, type PoolLike, type Queryable } from '../attendance/db';
import { round2 } from './balance';
import { closePhrase, closingEntries, planYearEnd, type CarryMode, type YearEndPlan } from './yearEnd';

/**
 * Closing an academic year. Two steps:
 *  - preview: shows exactly what closing would do, per employee and leave type. Posts nothing.
 *    Anyone with access can look; it can be run as often as wanted.
 *  - close: the Director only. It works everything out again from the ledger at that moment (it never
 *    trusts what a screen showed), posts the entries in one transaction, and records the closure. A
 *    year can be closed once. If anything fails, nothing is posted.
 */

export interface YearRef { id: number; label: string; startDate: string; endDate: string }

export type Blocker =
  | { code: 'ALREADY_CLOSED'; message: string }
  | { code: 'NO_NEXT_YEAR'; message: string }
  | { code: 'NOT_ENDED'; message: string }
  | { code: 'PENDING_REQUESTS'; message: string; count: number };

export interface YearEndLine {
  employeeId: number; employeeCode: string; employeeName: string; active: boolean;
  leaveTypeId: number; leaveType: string; balance: number;
  encash: number; carry: number; lapse: number; negative: boolean;
}

export interface TypeTotals { leaveType: string; employees: number; balance: number; encash: number; carry: number; lapse: number }

export interface YearEndPreview {
  year: YearRef | null;
  nextYear: YearRef | null;
  closed: { closedAt: string; employees: number; entries: number; encashed: number; carried: number; lapsed: number } | null;
  /** Things that stop the year being closed right now. Empty means it can be closed. */
  blockers: Blocker[];
  canClose: boolean;
  /** The phrase to type to confirm. */
  confirmPhrase: string | null;
  lines: YearEndLine[];
  totals: { employees: number; entries: number; encash: number; carry: number; lapse: number; negativeBalances: number; inactiveEmployees: number };
  byType: TypeTotals[];
}

const num = (v: number) => round2(v);

async function findYears(q: Queryable, yearId: number): Promise<{ year: YearRef | null; next: YearRef | null }> {
  const y = await q.query<{ id: number; label: string; s: string; e: string }>(
    `select id, label, to_char(start_date, 'YYYY-MM-DD') as s, to_char(end_date, 'YYYY-MM-DD') as e from academic_years where id = $1`, [yearId]);
  if (!y.rows[0]) return { year: null, next: null };
  const year = { id: y.rows[0].id, label: y.rows[0].label, startDate: y.rows[0].s, endDate: y.rows[0].e };
  const n = await q.query<{ id: number; label: string; s: string; e: string }>(
    `select id, label, to_char(start_date, 'YYYY-MM-DD') as s, to_char(end_date, 'YYYY-MM-DD') as e
       from academic_years where start_date > $1::date order by start_date limit 1`, [year.endDate]);
  const next = n.rows[0] ? { id: n.rows[0].id, label: n.rows[0].label, startDate: n.rows[0].s, endDate: n.rows[0].e } : null;
  return { year, next };
}

async function loadLines(q: Queryable, yearId: number): Promise<YearEndLine[]> {
  const { rows } = await q.query<{
    employee_id: number; employee_code: string; employee_name: string; status: string;
    leave_type_id: number; leave_type: string; balance: number;
    carry_mode: CarryMode | null; carry_limit: number | null; encash_allowed: boolean | null; encash_limit: number | null;
    o_carry_mode: CarryMode | null; o_carry_limit: number | null; o_encash: boolean | null; o_encash_limit: number | null;
    service_rule?: boolean;
  }>(
    `select b.employee_id, e.employee_code, e.employee_name, e.status::text as status,
            b.leave_type_id, t.name as leave_type, b.balance::float8 as balance,
            p.carry_forward_mode as carry_mode, p.carry_forward_limit::float8 as carry_limit,
            p.encashment_allowed as encash_allowed, p.encashment_limit_days::float8 as encash_limit,
            a.carry_forward_override as o_carry_mode, a.carry_forward_limit_override::float8 as o_carry_limit,
            a.encashment_override as o_encash, a.encashment_limit_override::float8 as o_encash_limit,
            (y.end_date >= date '2027-01-01') as service_rule
       from leave_balances b
       join academic_years y on y.id = b.academic_year_id
       join employees e on e.id = b.employee_id
       join leave_types t on t.id = b.leave_type_id and t.tracks_balance
       left join leave_policies p on p.leave_type_id = b.leave_type_id and p.academic_year_id = b.academic_year_id
       left join leave_allocations a on a.employee_id = b.employee_id and a.leave_type_id = b.leave_type_id and a.academic_year_id = b.academic_year_id
      where b.academic_year_id = $1 and b.balance <> 0
      order by e.employee_name, e.id, t.sort_order, t.id`,
    [yearId],
  );
  return rows.map(r => {
    const plan: YearEndPlan = planYearEnd({
      balance: r.balance,
      // Service ends on 30 April and rejoiners start afresh, so nothing is carried forward from 2026-27 on.
      carryMode: r.service_rule ? 'NONE' : r.o_carry_mode ?? r.carry_mode ?? 'NONE',
      carryLimit: r.o_carry_mode ? r.o_carry_limit : r.carry_limit,
      encashAllowed: r.o_encash ?? r.encash_allowed ?? false,
      encashLimit: r.o_encash !== null ? (r.o_encash_limit ?? r.encash_limit) : r.encash_limit,
    });
    return {
      employeeId: r.employee_id, employeeCode: r.employee_code, employeeName: r.employee_name, active: r.status === 'ACTIVE',
      leaveTypeId: r.leave_type_id, leaveType: r.leave_type, balance: num(r.balance), ...plan,
    };
  });
}

function summarise(lines: YearEndLine[]): Pick<YearEndPreview, 'totals' | 'byType'> {
  const byType = new Map<string, TypeTotals>();
  const people = new Set<number>();
  const inactive = new Set<number>();
  let entries = 0;
  const totals = { employees: 0, entries: 0, encash: 0, carry: 0, lapse: 0, negativeBalances: 0, inactiveEmployees: 0 };
  for (const l of lines) {
    const t = byType.get(l.leaveType) ?? { leaveType: l.leaveType, employees: 0, balance: 0, encash: 0, carry: 0, lapse: 0 };
    t.employees += 1; t.balance = num(t.balance + l.balance); t.encash = num(t.encash + l.encash); t.carry = num(t.carry + l.carry); t.lapse = num(t.lapse + l.lapse);
    byType.set(l.leaveType, t);
    totals.encash = num(totals.encash + l.encash); totals.carry = num(totals.carry + l.carry); totals.lapse = num(totals.lapse + l.lapse);
    if (l.negative) totals.negativeBalances += 1;
    if (l.encash > 0) entries += 1;
    if (l.lapse > 0) entries += 1;
    if (l.carry > 0) entries += 2;
    if (l.balance !== 0 && (l.encash > 0 || l.carry > 0 || l.lapse > 0)) people.add(l.employeeId);
    if (!l.active) inactive.add(l.employeeId);
  }
  totals.employees = people.size;
  totals.entries = entries;
  totals.inactiveEmployees = inactive.size;
  return { totals, byType: [...byType.values()] };
}

async function findBlockers(q: Queryable, year: YearRef, next: YearRef | null, today: string): Promise<{ blockers: Blocker[]; closed: YearEndPreview['closed'] }> {
  const blockers: Blocker[] = [];
  const c = await q.query<{ closed_at: string; employees_count: number; entries_count: number; e: number; c: number; l: number }>(
    `select to_char(closed_at at time zone 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI') as closed_at, employees_count, entries_count,
            days_encashed::float8 as e, days_carried::float8 as c, days_lapsed::float8 as l
       from leave_year_closures where academic_year_id = $1`, [year.id]);
  const closed = c.rows[0]
    ? { closedAt: c.rows[0].closed_at, employees: c.rows[0].employees_count, entries: c.rows[0].entries_count, encashed: c.rows[0].e, carried: c.rows[0].c, lapsed: c.rows[0].l }
    : null;
  if (closed) {
    blockers.push({ code: 'ALREADY_CLOSED', message: `${year.label} was closed on ${closed.closedAt}. A year can only be closed once.` });
    return { blockers, closed };
  }
  if (!next) blockers.push({ code: 'NO_NEXT_YEAR', message: `Add the next academic year (it must start after ${year.endDate}) in the Holiday Calendar first, so carried-forward days have somewhere to go.` });
  if (today <= year.endDate) blockers.push({ code: 'NOT_ENDED', message: `${year.label} runs until ${year.endDate}. It can be closed from the day after.` });
  const p = await q.query<{ n: number }>(`select count(*)::int as n from leave_requests where academic_year_id = $1 and status = 'PENDING'`, [year.id]);
  const pending = p.rows[0]?.n ?? 0;
  if (pending > 0) blockers.push({ code: 'PENDING_REQUESTS', count: pending, message: `${pending} leave request${pending === 1 ? ' is' : 's are'} still waiting for a decision in ${year.label}. Approve or reject them first.` });
  return { blockers, closed };
}

export async function previewYearEnd(q: Queryable, input: { yearId: number; today: string }): Promise<YearEndPreview> {
  const { year, next } = await findYears(q, input.yearId);
  const empty: YearEndPreview = {
    year, nextYear: next, closed: null, blockers: [], canClose: false, confirmPhrase: null, lines: [],
    totals: { employees: 0, entries: 0, encash: 0, carry: 0, lapse: 0, negativeBalances: 0, inactiveEmployees: 0 }, byType: [],
  };
  if (!year) return empty;
  const { blockers, closed } = await findBlockers(q, year, next, input.today);
  const lines = await loadLines(q, year.id);
  return { ...empty, closed, blockers, canClose: blockers.length === 0, confirmPhrase: closePhrase(year.label), lines, ...summarise(lines) };
}

export type CloseResult =
  | { ok: true; year: YearRef; nextYear: YearRef; employees: number; entries: number; encashed: number; carried: number; lapsed: number }
  | { ok: false; code: 'NOT_FOUND' | 'BLOCKED' | 'CONFIRMATION'; message: string; blockers?: Blocker[] };

export async function closeYear(
  pool: PoolLike, input: { yearId: number; today: string; userId: number; confirm: string },
): Promise<CloseResult> {
  return withTransaction(pool, async q => {
    await q.query(`select pg_advisory_xact_lock(hashtextextended('leave-year-end', $1))`, [input.yearId]);
    // Also serialise with the accrual job, so nothing is credited to this year while it is being closed.
    await q.query(`select pg_advisory_xact_lock(hashtextextended('leave-accrual', 0))`);

    const { year, next } = await findYears(q, input.yearId);
    if (!year) return { ok: false, code: 'NOT_FOUND', message: 'Academic year not found' } as const;
    if (input.confirm.trim() !== closePhrase(year.label)) {
      return { ok: false, code: 'CONFIRMATION', message: `To confirm, type exactly: ${closePhrase(year.label)}` } as const;
    }
    const { blockers } = await findBlockers(q, year, next, input.today);
    if (blockers.length > 0 || !next) {
      return { ok: false, code: 'BLOCKED', message: blockers[0]?.message ?? 'This year cannot be closed yet.', blockers } as const;
    }

    const lines = await loadLines(q, year.id);
    const labels = { thisYear: year.label, nextYear: next.label };
    const nextPeriod = next.startDate.slice(0, 7);
    let entries = 0;
    for (const line of lines) {
      for (const e of closingEntries(line, labels)) {
        const inNext = e.yearSide === 'NEXT_YEAR';
        await q.query(
          `insert into leave_ledger (employee_id, leave_type_id, academic_year_id, entry_type, amount, effective_date, period, reason, created_by)
           values ($1, $2, $3, $4, $5, $6::date, $7, $8, $9)`,
          [line.employeeId, line.leaveTypeId, inNext ? next.id : year.id, e.entryType, e.amount,
            inNext ? next.startDate : year.endDate, e.entryType === 'CARRY_FORWARD' ? nextPeriod : null, e.reason, input.userId],
        );
        entries += 1;
      }
    }

    const { totals } = summarise(lines);
    await q.query(
      `insert into leave_year_closures (academic_year_id, next_year_id, closed_by, employees_count, entries_count, days_encashed, days_carried, days_lapsed)
       values ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [year.id, next.id, input.userId, totals.employees, entries, totals.encash, totals.carry, totals.lapse],
    );
    await writeAudit(q, {
      actorType: 'USER', actorUserId: input.userId, action: 'LEAVE_YEAR_CLOSED', entityType: 'academic_year', entityId: String(year.id),
      newValue: { year: year.label, nextYear: next.label, employees: totals.employees, entries, encashed: totals.encash, carried: totals.carry, lapsed: totals.lapse, negativeBalancesLeftAsIs: totals.negativeBalances },
    });
    return { ok: true, year, nextYear: next, employees: totals.employees, entries, encashed: totals.encash, carried: totals.carry, lapsed: totals.lapse } as const;
  });
}
