/**
 * Unpaid Leave uses available paid leave first: on approval the request is saved under the paid type with the
 * most days available, and whatever that cannot cover stays without pay. A type the Director chose with
 * "Change leave type" is left as chosen.
 */
import type { Queryable } from '../attendance/db';
import { round2, type InsufficientBalance } from './balance';
import { balancesFor, type LeaveFacts } from './recalculate';

export interface PaidCandidate { id: number; name: string; rule: InsufficientBalance; allowHalfDay: boolean }

export interface PaidChoice { typeId: number; name: string; paidDays: number; lopDays: number }

/** The paid type that can pay the most of this request, or null when none can pay any of it. */
export function pickPaidType(
  candidates: PaidCandidate[], available: (typeId: number) => number, totalDays: number, halfDay: boolean,
): PaidChoice | null {
  let best: { candidate: PaidCandidate; days: number } | null = null;
  for (const candidate of candidates) {
    if (halfDay && !candidate.allowHalfDay) continue;
    const days = round2(available(candidate.id));
    if (days <= 0 || (candidate.rule === 'REJECT' && days < totalDays)) continue;
    if (!best || days > best.days) best = { candidate, days };
  }
  if (!best) return null;
  const paidDays = round2(Math.min(totalDays, best.days));
  return { typeId: best.candidate.id, name: best.candidate.name, paidDays, lopDays: round2(totalDays - paidDays) };
}

/** Whether the Director picked this request's type. That choice is not overridden. */
export async function directorChoseType(q: Queryable, requestId: string): Promise<boolean> {
  const { rows } = await q.query(
    `select 1 from attendance_audit_log where entity_type = 'leave_request' and entity_id = $1 and action = 'LEAVE_TYPE_CHANGED' limit 1`,
    [requestId],
  );
  return rows.length > 0;
}

export async function paidCandidates(q: Queryable, academicYearId: number): Promise<PaidCandidate[]> {
  const { rows } = await q.query<{ id: number; name: string; rule: InsufficientBalance | null; allow_half_day: boolean | null }>(
    `select t.id, t.name, p.insufficient_balance as rule, p.allow_half_day
       from leave_types t left join leave_policies p on p.leave_type_id = t.id and p.academic_year_id = $1
      where t.is_active and t.tracks_balance and t.is_paid order by t.sort_order, t.id`,
    [academicYearId],
  );
  return rows.map(r => ({ id: r.id, name: r.name, rule: r.rule ?? 'LOP', allowHalfDay: r.allow_half_day !== false }));
}

/** For an unpaid request: the paid type that would take it if approved now, with that type's balance. */
export async function autoPaidChoice(
  q: Queryable, r: LeaveFacts & { id: string; totalDays: number; dayMode: string },
): Promise<(PaidChoice & { balance: number; usable: number }) | null> {
  if (await directorChoseType(q, r.id)) return null;
  const candidates = await paidCandidates(q, r.academicYearId);
  const balances = new Map<number, { balance: number; usable: number }>();
  for (const c of candidates) balances.set(c.id, await balancesFor(q, { ...r, leaveTypeId: c.id }));
  const choice = pickPaidType(candidates, id => balances.get(id)!.usable, r.totalDays, r.dayMode !== 'FULL');
  return choice ? { ...choice, ...balances.get(choice.typeId)! } : null;
}
