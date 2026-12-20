import { writeAudit } from '../attendance/auditStore';
import type { Queryable } from '../attendance/db';
import { loadSettings, type AttendanceSettings } from '../attendance/settings';
import { timeToMinutes } from '../attendance/time';
import { round2 } from './balance';
import { paidCandidates, pickPaidType } from './autoPaid';
import { balancesFor } from './recalculate';

/**
 * Free permission time. Each employee has some minutes of permission a month at no cost. A permission that takes the
 * month's total past that costs a set number of days (half a day by default): paid leave covers what it can, and the
 * rest is loss of pay. The cost is worked out and posted when the Director approves, from what is true then.
 */

export interface ChargePlan {
  /** Minutes already used this month by the employee's other permissions. */
  usedMinutes: number;
  thisMinutes: number;
  freeMinutes: number;
  days: number;
  paidDays: number;
  lopDays: number;
  leaveTypeId: number | null;
  leaveTypeName: string | null;
  /** The balance of that leave type now, before this charge. */
  balance: number | null;
}

const round1 = (n: number): number => Math.round(n * 10) / 10;

/** Minutes of permission the employee has in the calendar month of `date`, counting only the given statuses. */
export async function usedMinutesInMonth(q: Queryable, employeeId: number, date: string, statuses: string[], excludeId: string | null): Promise<number> {
  const { rows } = await q.query<{ minutes: number }>(
    `select coalesce(sum(extract(epoch from (end_time - start_time)) / 60), 0)::float8 as minutes
       from permission_requests
      where employee_id = $1 and status = any($3::text[]) and date_trunc('month', permission_date) = date_trunc('month', $2::date)
        and ($4::uuid is null or id <> $4::uuid)`,
    [employeeId, date, statuses, excludeId],
  );
  return Math.round(rows[0]?.minutes ?? 0);
}

export const minutesBetween = (startTime: string, endTime: string): number => timeToMinutes(endTime) - timeToMinutes(startTime);

/**
 * What a permission costs, or null when it stays inside the free time (or the rule is off).
 * `statuses` says which of the employee's other permissions count: the form warns using waiting and approved ones, and the
 * approval uses approved ones only, so a request is never charged for one that was rejected or cancelled.
 */
export async function planCharge(
  q: Queryable, settings: Pick<AttendanceSettings, 'permissionFreeMinutesPerMonth' | 'permissionOverCostDays' | 'permissionOverPaidFirst'>,
  input: { employeeId: number; date: string; thisMinutes: number; statuses: string[]; excludeId: string | null },
): Promise<ChargePlan | null> {
  const free = settings.permissionFreeMinutesPerMonth;
  if (free === null) return null;
  const used = await usedMinutesInMonth(q, input.employeeId, input.date, input.statuses, input.excludeId);
  if (used + input.thisMinutes <= free) return null;

  const days = settings.permissionOverCostDays;
  const base: ChargePlan = { usedMinutes: used, thisMinutes: input.thisMinutes, freeMinutes: free, days, paidDays: 0, lopDays: days, leaveTypeId: null, leaveTypeName: null, balance: null };
  if (!settings.permissionOverPaidFirst) return base;

  const year = await q.query<{ id: number }>('select id from academic_years where $1::date between start_date and end_date', [input.date]);
  const yearId = year.rows[0]?.id;
  if (!yearId) return base;
  const candidates = await paidCandidates(q, yearId);
  const balances = new Map<number, { balance: number; usable: number }>();
  for (const c of candidates) balances.set(c.id, await balancesFor(q, { employeeId: input.employeeId, leaveTypeId: c.id, academicYearId: yearId, startDate: input.date, endDate: input.date }));
  const choice = pickPaidType(candidates, id => balances.get(id)!.usable, days, true);
  if (!choice) return base;
  const paid = round1(choice.paidDays);
  return { ...base, paidDays: paid, lopDays: round2(days - paid), leaveTypeId: choice.typeId, leaveTypeName: choice.name, balance: balances.get(choice.typeId)!.balance };
}

/** What a request being made now would cost: counts the employee's waiting and approved permissions. Null when it is inside the free time. */
export async function previewCharge(q: Queryable, input: { employeeId: number; date: string; startTime: string; endTime: string }): Promise<ChargePlan | null> {
  return planCharge(q, await loadSettings(q), {
    employeeId: input.employeeId, date: input.date, thisMinutes: minutesBetween(input.startTime, input.endTime), statuses: ['PENDING', 'APPROVED'], excludeId: null,
  });
}

/** The sentence the Director or the employee reads: what it will cost and where from. */
export function chargeText(plan: ChargePlan): string {
  const days = (n: number) => `${n} day${n === 1 ? '' : 's'}`;
  if (plan.paidDays > 0 && plan.lopDays > 0) return `${days(plan.paidDays)} will be taken from ${plan.leaveTypeName}, and ${days(plan.lopDays)} will be loss of pay`;
  if (plan.paidDays > 0) return `${days(plan.paidDays)} will be taken from ${plan.leaveTypeName}`;
  return `${days(plan.lopDays)} will be loss of pay`;
}

/** What approving posts: the paid part off the leave balance (an adjustment in the ledger) and the whole plan on the request. */
export async function postCharge(q: Queryable, request: { id: string; employeeId: number; date: string }, plan: ChargePlan, userId: number | null): Promise<void> {
  if (plan.paidDays > 0 && plan.leaveTypeId !== null) {
    const year = await q.query<{ id: number }>('select id from academic_years where $1::date between start_date and end_date', [request.date]);
    if (!year.rows[0]) throw new Error('No academic year for the permission date');
    await q.query(
      `insert into leave_ledger (employee_id, leave_type_id, academic_year_id, entry_type, amount, effective_date, reason, created_by)
       values ($1, $2, $3, 'ADJUSTMENT', $4, $5::date, $6, $7)`,
      [request.employeeId, plan.leaveTypeId, year.rows[0].id, -plan.paidDays, request.date, `Permission over the monthly free time (request ${request.id})`, userId],
    );
  }
  await q.query(
    `update permission_requests
        set charge_days = $2, charge_paid_days = $3, charge_lop_days = $4, charge_leave_type_id = $5, charged_at = now()
      where id = $1 and charged_at is null`,
    [request.id, plan.days, plan.paidDays, plan.lopDays, plan.leaveTypeId],
  );
  await writeAudit(q, {
    actorType: userId === null ? 'WEBHOOK' : 'USER', actorUserId: userId, action: 'PERMISSION_OVER_LIMIT_CHARGED', entityType: 'permission_request', entityId: request.id,
    newValue: { days: plan.days, paidDays: plan.paidDays, lopDays: plan.lopDays, leaveType: plan.leaveTypeName },
  });
}

/** Cancelling an approved permission gives the paid part back to the balance. The loss of pay simply stops counting (it is only counted while approved). */
export async function reverseCharge(q: Queryable, request: { id: string; employeeId: number; date: string }, userId: number | null): Promise<void> {
  const { rows } = await q.query<{ paid: number; type_id: number | null }>(
    `select charge_paid_days::float8 as paid, charge_leave_type_id as type_id from permission_requests
      where id = $1 and charged_at is not null and charge_reversed_at is null`, [request.id],
  );
  const row = rows[0];
  if (!row) return;
  if (row.paid > 0 && row.type_id !== null) {
    const year = await q.query<{ id: number }>('select id from academic_years where $1::date between start_date and end_date', [request.date]);
    if (year.rows[0]) {
      await q.query(
        `insert into leave_ledger (employee_id, leave_type_id, academic_year_id, entry_type, amount, effective_date, reason, created_by)
         values ($1, $2, $3, 'ADJUSTMENT', $4, $5::date, $6, $7)`,
        [request.employeeId, row.type_id, year.rows[0].id, row.paid, request.date, `Permission cancelled: the free-time charge is given back (request ${request.id})`, userId],
      );
    }
  }
  await q.query('update permission_requests set charge_reversed_at = now() where id = $1', [request.id]);
  await writeAudit(q, {
    actorType: userId === null ? 'SYSTEM' : 'USER', actorUserId: userId, action: 'PERMISSION_OVER_LIMIT_CHARGE_REVERSED', entityType: 'permission_request', entityId: request.id,
    newValue: { givenBack: row.paid },
  });
}

/** What the Director's list shows for a request: what approving it would cost, or what an approved one did cost. */
export interface ChargeView {
  kind: 'IF_APPROVED' | 'CHARGED';
  text: string;
  usedMinutes: number | null; thisMinutes: number | null; freeMinutes: number | null;
  days: number; paidDays: number; lopDays: number; leaveTypeName: string | null;
}

export async function chargeViews(
  q: Queryable, items: { id: string; status: string; employeeId: number; date: string; startTime: string; endTime: string }[],
): Promise<Map<string, ChargeView>> {
  const out = new Map<string, ChargeView>();
  const settings = await loadSettings(q);
  if (settings.permissionFreeMinutesPerMonth === null) return out;   // the rule is off: nothing to show
  for (const item of items.filter(i => i.status === 'PENDING')) {
    const plan = await planCharge(q, settings, {
      employeeId: item.employeeId, date: item.date, thisMinutes: minutesBetween(item.startTime, item.endTime), statuses: ['APPROVED'], excludeId: item.id,
    });
    if (plan) out.set(item.id, { kind: 'IF_APPROVED', text: chargeText(plan), usedMinutes: plan.usedMinutes, thisMinutes: plan.thisMinutes, freeMinutes: plan.freeMinutes, days: plan.days, paidDays: plan.paidDays, lopDays: plan.lopDays, leaveTypeName: plan.leaveTypeName });
  }
  const approved = items.filter(i => i.status === 'APPROVED').map(i => i.id);
  if (approved.length > 0) {
    const { rows } = await q.query<{ id: string; days: number; paid: number; lop: number; name: string | null }>(
      `select p.id, p.charge_days::float8 as days, p.charge_paid_days::float8 as paid, p.charge_lop_days::float8 as lop, t.name
         from permission_requests p left join leave_types t on t.id = p.charge_leave_type_id
        where p.id = any($1::uuid[]) and p.charged_at is not null`, [approved],
    );
    for (const r of rows) {
      const plan = { days: r.days, paidDays: r.paid, lopDays: r.lop, leaveTypeName: r.name } as ChargePlan;
      out.set(r.id, { kind: 'CHARGED', text: `Over the free time: ${chargeText(plan)}`, usedMinutes: null, thisMinutes: null, freeMinutes: null, days: r.days, paidDays: r.paid, lopDays: r.lop, leaveTypeName: r.name });
    }
  }
  return out;
}
