/**
 * A running paid balance across one person's pending requests, counted in the order of their leave dates:
 * what is left for each after the earlier ones, as a forecast for the Director. It changes nothing; approval
 * works from the real balance.
 */
import type { Queryable } from '../attendance/db';
import { pickPaidType } from './autoPaid';
import { round2, splitPaidLop, type InsufficientBalance } from './balance';
import { balancesFor } from './recalculate';

export interface PendingFacts {
  id: string; leaveTypeId: number; startDate: string; endDate: string; totalDays: number; halfDay?: boolean;
  /** Unpaid Leave that will use available paid days on approval. */
  usesPaidLeave?: boolean;
}
export interface PaidType { id: number; name: string; rule: InsufficientBalance; isPaid?: boolean; allowHalfDay?: boolean }

export interface Forecast {
  /** Paid days the earlier pending requests would use. */
  earlierDays: number;
  /** Date of the latest of those earlier requests that uses paid days. */
  earlierDate: string | null;
  /** Available paid leave once they are taken off. */
  remaining: number;
  /** What would be left after this one too; null when no later request is waiting. */
  leftAfter: number | null;
  /** Cost if the earlier ones are approved first; null for leave that never uses a balance. */
  paidDays: number | null;
  lopDays: number | null;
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
    const before = earlierDate;

    const take = (typeId: number, days: number) => {
      if (days <= 0) return;
      used.set(typeId, round2((used.get(typeId) ?? 0) + days));
      earlierDate = r.startDate;
    };
    if (own) {
      const split = splitPaidLop({ requestedDays: r.totalDays, balance: leftOf(r, own.id), tracksBalance: true, insufficientBalance: own.rule });
      paidDays = split.ok ? split.paidDays : 0;
      lopDays = split.ok ? split.lopDays : r.totalDays;
      take(own.id, paidDays);
    } else if (r.usesPaidLeave) {
      const candidates = paidTypes.filter(t => t.isPaid !== false).map(t => ({ ...t, allowHalfDay: t.allowHalfDay !== false }));
      const choice = pickPaidType(candidates, id => leftOf(r, id), r.totalDays, r.halfDay === true);
      paidDays = choice?.paidDays ?? 0;
      lopDays = choice?.lopDays ?? r.totalDays;
      if (choice) take(choice.typeId, choice.paidDays);
    }

    out.set(r.id, {
      earlierDays, earlierDate: before, remaining, paidDays, lopDays,
      leftAfter: index < ordered.length - 1 ? totalLeft(r) : null,
    });
  });
  return out;
}

/** The forecast for every pending request of one employee in one academic year. */
export async function loadForecast(q: Queryable, employeeId: number, academicYearId: number): Promise<Map<string, Forecast>> {
  const pending = await q.query<{ id: string; leave_type_id: number; start_date: string; end_date: string; total_days: number; day_mode: string; uses_paid: boolean }>(
    `select r.id, r.leave_type_id, to_char(r.start_date, 'YYYY-MM-DD') as start_date, to_char(r.end_date, 'YYYY-MM-DD') as end_date,
            r.total_days::float8 as total_days, r.day_mode,
            (not t.is_paid and not t.tracks_balance and not exists (
               select 1 from attendance_audit_log a
                where a.entity_type = 'leave_request' and a.entity_id = r.id::text and a.action = 'LEAVE_TYPE_CHANGED')) as uses_paid
       from leave_requests r join leave_types t on t.id = r.leave_type_id
      where r.employee_id = $1 and r.academic_year_id = $2 and r.status = 'PENDING'
      order by r.start_date, r.submitted_at, r.id`,
    [employeeId, academicYearId],
  );
  const types = await q.query<{ id: number; name: string; is_paid: boolean; rule: InsufficientBalance | null; allow_half_day: boolean | null }>(
    `select t.id, t.name, t.is_paid, p.insufficient_balance as rule, p.allow_half_day
       from leave_types t left join leave_policies p on p.leave_type_id = t.id and p.academic_year_id = $1
      where t.is_active and t.tracks_balance order by t.sort_order, t.id`,
    [academicYearId],
  );
  const ordered: PendingFacts[] = pending.rows.map(r => ({
    id: r.id, leaveTypeId: r.leave_type_id, startDate: r.start_date, endDate: r.end_date, totalDays: r.total_days,
    halfDay: r.day_mode !== 'FULL', usesPaidLeave: r.uses_paid,
  }));
  const balances = new Map<string, number>();
  for (const r of ordered) {
    for (const t of types.rows) {
      const { usable } = await balancesFor(q, { employeeId, leaveTypeId: t.id, academicYearId, startDate: r.startDate, endDate: r.endDate });
      balances.set(`${r.id}:${t.id}`, usable);
    }
  }
  return forecastPending(ordered, types.rows.map(t => ({ id: t.id, name: t.name, rule: t.rule ?? 'LOP', isPaid: t.is_paid, allowHalfDay: t.allow_half_day !== false })), (r, typeId) => balances.get(`${r.id}:${typeId}`) ?? 0);
}
