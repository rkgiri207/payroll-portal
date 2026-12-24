import type { Queryable } from '../attendance/db';

/**
 * Named other deductions ("Salary advance", "Fine"...). They add up into a person's "Other deductions" on the sheet, which is the number
 * that reduces net pay. Read safely before migration 30 (no table yet: nothing is named).
 */
export interface DeductionView { id: number; employeeId: number; label: string; amount: number; note: string | null }

export const round2d = (n: number): number => Math.round((n + Number.EPSILON) * 100) / 100;

async function hasTable(q: Queryable): Promise<boolean> {
  return (await q.query(`select to_regclass('public.payroll_extra_deductions') as t`)).rows[0]?.t != null;
}

export async function listDeductions(q: Queryable, month: number, year: number): Promise<DeductionView[]> {
  if (!(await hasTable(q))) return [];
  const { rows } = await q.query<{ id: number; employee_id: number; label: string; amount: number; note: string | null }>(
    `select id, employee_id, label, amount::float8 as amount, note from payroll_extra_deductions where pay_month = $1 and pay_year = $2 order by id`, [month, year]);
  return rows.map(r => ({ id: r.id, employeeId: r.employee_id, label: r.label, amount: r.amount, note: r.note }));
}

export const deductionsTotal = (items: DeductionView[]): number => round2d(items.reduce((s, d) => s + d.amount, 0));

/** What each person's named deductions add up to in the month. */
export async function namedTotals(q: Queryable, month: number, year: number): Promise<Map<number, number>> {
  const out = new Map<number, number>();
  for (const d of await listDeductions(q, month, year)) out.set(d.employeeId, round2d((out.get(d.employeeId) ?? 0) + d.amount));
  return out;
}
