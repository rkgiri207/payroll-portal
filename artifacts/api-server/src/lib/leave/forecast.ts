/**
 * A running paid balance across one person's pending requests, counted in the order of their leave dates:
 * what is left for each after the earlier ones, as a forecast for the Director. It changes nothing; approval
 * works from the real balance.
 */
import type { Queryable } from '../attendance/db';
import { round2, splitPaidLop, type InsufficientBalance } from './balance';
import { balancesFor } from './recalculate';

export interface PendingFacts { id: string; leaveTypeId: number; startDate: string; endDate: string; totalDays: number }
export interface PaidType { id: number; name: string; rule: InsufficientBalance }

export interface Forecast {
  /** Paid days the earlier pending requests would use. */
  earlierDays: number;
  /** Date of the latest of those earlier requests that uses paid days. */
  earlierDate: string | null;
  /** Available paid leave once they are taken off. */
  remaining: number;
  /** What would be left after this one too; null when no later request is waiting. */
  leftAfter: number | null;
  /** Cost if the earlier ones are approved first; null for a leave type without a balance. */
  paidDays: number | null;
  lopDays: number | null;
  /** For leave without pay only: what it could be under a paid type, if days are still left. */
  suggestion: { typeName: string; paidDays: number; lopDays: number } | null;
}

/** `usable(request, typeId)` is what that type could pay for that request's dates today. */
export function forecastPending(
  ordered: PendingFacts[], paidTypes: PaidType[], usable: (r: PendingFacts, typeId: number) => number,
): Map<string, Forecast> {
  const used = new Map<number, number>();
  let earlierDate: string | null = null;
  const out = new Map<string, Forecast>();
  const leftOf = (r: PendingFacts, typeId: number) => round2(Math.max(usable(r, typeId) - (used.get(typeId) ?? 0), 0));
  const totalLeft = (r: PendingFacts) => round2(paidTypes.reduce((sum, t) => sum + leftOf(r, t.id), 0));

  ordered.forEach((r, index) => {
    const own = paidTypes.find(t => t.id === r.leaveTypeId);
    const remaining = totalLeft(r);
    const earlierDays = round2([...used.values()].reduce((a, b) => a + b, 0));
    let paidDays: number | null = null;
    let lopDays: number | null = null;
    let suggestion: Forecast['suggestion'] = null;
    const before = earlierDate;

    if (own) {
      const split = splitPaidLop({ requestedDays: r.totalDays, balance: leftOf(r, own.id), tracksBalance: true, insufficientBalance: own.rule });
      paidDays = split.ok ? split.paidDays : 0;
      lopDays = split.ok ? split.lopDays : r.totalDays;
      if (paidDays > 0) { used.set(own.id, round2((used.get(own.id) ?? 0) + paidDays)); earlierDate = r.startDate; }
    } else {
      const best = [...paidTypes].sort((a, b) => leftOf(r, b.id) - leftOf(r, a.id))[0];
      const paid = best ? round2(Math.min(r.totalDays, leftOf(r, best.id))) : 0;
      if (best && paid > 0) suggestion = { typeName: best.name, paidDays: paid, lopDays: round2(r.totalDays - paid) };
    }

    out.set(r.id, {
      earlierDays, earlierDate: before, remaining, paidDays, lopDays, suggestion,
      leftAfter: index < ordered.length - 1 ? totalLeft(r) : null,
    });
  });
  return out;
}

/** The forecast for every pending request of one employee in one academic year. */
export async function loadForecast(q: Queryable, employeeId: number, academicYearId: number): Promise<Map<string, Forecast>> {
  const pending = await q.query<{ id: string; leave_type_id: number; start_date: string; end_date: string; total_days: number }>(
    `select id, leave_type_id, to_char(start_date, 'YYYY-MM-DD') as start_date, to_char(end_date, 'YYYY-MM-DD') as end_date, total_days::float8 as total_days
       from leave_requests where employee_id = $1 and academic_year_id = $2 and status = 'PENDING'
      order by start_date, submitted_at, id`,
    [employeeId, academicYearId],
  );
  const types = await q.query<{ id: number; name: string; rule: InsufficientBalance | null }>(
    `select t.id, t.name, p.insufficient_balance as rule
       from leave_types t left join leave_policies p on p.leave_type_id = t.id and p.academic_year_id = $1
      where t.is_active and t.tracks_balance order by t.sort_order, t.id`,
    [academicYearId],
  );
  const ordered = pending.rows.map(r => ({ id: r.id, leaveTypeId: r.leave_type_id, startDate: r.start_date, endDate: r.end_date, totalDays: r.total_days }));
  const balances = new Map<string, number>();
  for (const r of ordered) {
    for (const t of types.rows) {
      const { usable } = await balancesFor(q, { employeeId, leaveTypeId: t.id, academicYearId, startDate: r.startDate, endDate: r.endDate });
      balances.set(`${r.id}:${t.id}`, usable);
    }
  }
  return forecastPending(ordered, types.rows.map(t => ({ id: t.id, name: t.name, rule: t.rule ?? 'LOP' })), (r, typeId) => balances.get(`${r.id}:${typeId}`) ?? 0);
}
