import { writeAudit } from '../attendance/auditStore';
import { AbortTransaction, withTransaction, type PoolLike } from '../attendance/db';
import { round2d } from './deductionList';
import { updateLineIn } from './payrollCalcStore';
import { validateAmount, validateLabel } from './extraEarnings';

/**
 * Named other deductions for one person in one pay month (salary advance, fine, loan recovery...). Each one adds into the
 * person's "Other deductions" on the open sheet and net pay is worked out again, so the sheet always agrees with itself.
 * They are kept by month and person, so generating the month again keeps them. Only while the month is a draft.
 */

type Result<T = object> = ({ ok: true } & T) | { ok: false; error: string; status: number };

export interface AddDeductionInput { lineId: number; label: string; amount: number; note: string | null }

export function validateAddDeduction(body: unknown): { ok: true; value: AddDeductionInput } | { ok: false; error: string } {
  if (typeof body !== 'object' || body === null) return { ok: false, error: 'Send the deduction details' };
  const b = body as Record<string, unknown>;
  if (!Number.isInteger(b.lineId) || (b.lineId as number) < 1) return { ok: false, error: 'Choose a person from the sheet' };
  const label = validateLabel(b.label);
  if (!label.ok) return { ok: false, error: label.error.replace('the earning', 'the deduction').replace('Bonus', 'Salary advance') };
  const amount = validateAmount(b.amount);
  if (!amount.ok) return amount;
  const note = typeof b.note === 'string' && b.note.trim() ? b.note.trim().slice(0, 200) : null;
  return { ok: true, value: { lineId: b.lineId as number, label: label.label, amount: amount.amount, note } };
}

const NO_TABLE = 'Named deductions need a database update first (migration 30). Ask your developer to run it.';
const tableThere = async (q: { query: (sql: string) => Promise<{ rows: { t: unknown }[] }> }) => (await q.query(`select to_regclass('public.payroll_extra_deductions') as t`)).rows[0]?.t != null;

export async function addDeduction(pool: PoolLike, input: AddDeductionInput, userId: number): Promise<Result<{ replaced: boolean }>> {
  return withTransaction<Result<{ replaced: boolean }>>(pool, async q => {
    if (!(await tableThere(q as never))) throw new AbortTransaction<Result<{ replaced: boolean }>>({ ok: false, error: NO_TABLE, status: 409 });
    const found = await q.query<{ employee_id: number; other: number; status: string; pay_month: number; pay_year: number }>(
      `select l.employee_id, l.other_deductions::float8 as other, d.status, d.pay_month, d.pay_year
         from payroll_draft_lines l join payroll_drafts d on d.id = l.draft_id where l.id = $1 for update of l`, [input.lineId]);
    const l = found.rows[0];
    if (!l) throw new AbortTransaction<Result<{ replaced: boolean }>>({ ok: false, error: 'Line not found', status: 404 });
    if (l.status !== 'DRAFT') throw new AbortTransaction<Result<{ replaced: boolean }>>({ ok: false, error: 'This month has been finalised, so deductions can no longer be added or changed.', status: 409 });
    const old = await q.query<{ amount: number }>(
      `select amount::float8 as amount from payroll_extra_deductions where pay_month = $1 and pay_year = $2 and employee_id = $3 and lower(btrim(label)) = lower($4)`,
      [l.pay_month, l.pay_year, l.employee_id, input.label]);
    await q.query(
      `insert into payroll_extra_deductions (pay_month, pay_year, employee_id, label, amount, note, created_by) values ($1, $2, $3, $4, $5, $6, $7)
       on conflict (pay_year, pay_month, employee_id, lower(btrim(label))) do update set amount = excluded.amount, note = excluded.note, created_by = excluded.created_by`,
      [l.pay_month, l.pay_year, l.employee_id, input.label, input.amount, input.note, userId]);
    const delta = round2d(input.amount - (old.rows[0]?.amount ?? 0));
    const r = await updateLineIn(q, input.lineId, { otherDeductions: round2d(l.other + delta) }, `Named deduction: ${input.label}`, userId);
    if (!r.ok) throw new AbortTransaction<Result<{ replaced: boolean }>>(r);
    await writeAudit(q, {
      actorType: 'USER', actorUserId: userId, action: 'PAYROLL_DEDUCTION_ADDED', entityType: 'payroll_draft_line', entityId: String(input.lineId),
      newValue: { label: input.label, amount: input.amount, replaced: Boolean(old.rows[0]) },
    });
    return { ok: true, replaced: Boolean(old.rows[0]) };
  });
}

/** Change the amount or note of one deduction, or remove it, while the month is a draft. */
export async function changeDeduction(pool: PoolLike, input: { id: number; userId: number; remove: boolean; amount?: number; note?: string | null }): Promise<Result> {
  return withTransaction<Result>(pool, async q => {
    const row = await q.query<{ pay_month: number; pay_year: number; employee_id: number; label: string; amount: number }>(
      `select pay_month, pay_year, employee_id, label, amount::float8 as amount from payroll_extra_deductions where id = $1 for update`, [input.id]);
    const e = row.rows[0];
    if (!e) throw new AbortTransaction<Result>({ ok: false, error: 'Deduction not found', status: 404 });
    const line = await q.query<{ id: number; other: number; status: string }>(
      `select l.id, l.other_deductions::float8 as other, d.status from payroll_draft_lines l join payroll_drafts d on d.id = l.draft_id
        where d.pay_month = $1 and d.pay_year = $2 and l.employee_id = $3 and d.status in ('DRAFT', 'FINALISED') order by (d.status = 'DRAFT') desc limit 1 for update of l`,
      [e.pay_month, e.pay_year, e.employee_id]);
    const l = line.rows[0];
    if (!l || l.status !== 'DRAFT') throw new AbortTransaction<Result>({ ok: false, error: 'This month has been finalised, so deductions can no longer be added or changed.', status: 409 });
    const next = input.remove ? 0 : input.amount ?? e.amount;
    if (input.remove) await q.query(`delete from payroll_extra_deductions where id = $1`, [input.id]);
    else await q.query(`update payroll_extra_deductions set amount = $2, note = case when $3::boolean then $4 else note end where id = $1`, [input.id, next, input.note !== undefined, input.note ?? null]);
    const delta = round2d(next - e.amount);
    if (delta !== 0) {
      const r = await updateLineIn(q, l.id, { otherDeductions: Math.max(0, round2d(l.other + delta)) }, `Named deduction ${input.remove ? 'removed' : 'changed'}: ${e.label}`, input.userId);
      if (!r.ok) throw new AbortTransaction<Result>(r);
    }
    await writeAudit(q, {
      actorType: 'USER', actorUserId: input.userId, action: input.remove ? 'PAYROLL_DEDUCTION_REMOVED' : 'PAYROLL_DEDUCTION_CHANGED', entityType: 'payroll_extra_deduction', entityId: String(input.id),
      oldValue: { label: e.label, amount: e.amount, employeeId: e.employee_id }, newValue: input.remove ? undefined : { amount: next },
    });
    return { ok: true };
  });
}
