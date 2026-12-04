import { writeAudit } from '../attendance/auditStore';
import { AbortTransaction, withTransaction, type PoolLike, type Queryable } from '../attendance/db';
import { round2 } from './payrollCalc';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const monthName = (month: number, year: number): string => `${MONTHS[month - 1] ?? month} ${year}`;

/**
 * Extra earnings: a bonus, an incentive, arrears or anything else, for one person in one pay month. They are paid ON TOP
 * of the net pay (the payslip prints them as "added after net pay") and carry no PF, ESI or PT. They are kept by month and
 * person, not inside the sheet, so generating the month again keeps them.
 */

export interface ExtraView { id: number; employeeId: number; label: string; amount: number; note: string | null }

/** The name used for the fourth salary component, which the payslip prints as an ordinary earning after HRA. */
const RESERVED = ['travel allowance'];

export function validateLabel(raw: unknown): { ok: true; label: string } | { ok: false; error: string } {
  const label = typeof raw === 'string' ? raw.replace(/\s+/g, ' ').trim() : '';
  if (!label) return { ok: false, error: 'Give the earning a name, for example Bonus' };
  if (label.length > 40) return { ok: false, error: 'The name can be at most 40 letters' };
  if (/[<>]/.test(label)) return { ok: false, error: 'The name cannot contain < or >' };
  if (RESERVED.includes(label.toLowerCase())) return { ok: false, error: `"${label}" is already part of the salary. Use another name.` };
  return { ok: true, label };
}

export function validateAmount(raw: unknown): { ok: true; amount: number } | { ok: false; error: string } {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return { ok: false, error: 'The amount must be a number' };
  const amount = round2(raw);
  if (amount <= 0) return { ok: false, error: 'The amount must be more than 0' };
  if (amount > 10_000_000) return { ok: false, error: 'The amount is too large' };
  return { ok: true, amount };
}

export async function listExtras(q: Queryable, month: number, year: number): Promise<ExtraView[]> {
  const { rows } = await q.query<{ id: number; employee_id: number; label: string; amount: number; note: string | null }>(
    `select id, employee_id, label, amount::float8 as amount, note from payroll_extra_earnings where pay_month = $1 and pay_year = $2 order by id`, [month, year]);
  return rows.map(r => ({ id: r.id, employeeId: r.employee_id, label: r.label, amount: r.amount, note: r.note }));
}

export const extrasTotal = (extras: ExtraView[]): number => round2(extras.reduce((s, e) => s + e.amount, 0));

export interface AddExtrasInput {
  month: number; year: number; label: string; note: string | null;
  /** Each person's amount. */
  amounts: { employeeId: number; amount: number }[];
}

export function validateAddExtras(body: unknown): { ok: true; value: AddExtrasInput } | { ok: false; error: string } {
  if (typeof body !== 'object' || body === null) return { ok: false, error: 'Send the earning details' };
  const b = body as Record<string, unknown>;
  if (!Number.isInteger(b.month) || (b.month as number) < 1 || (b.month as number) > 12 || !Number.isInteger(b.year) || (b.year as number) < 2000 || (b.year as number) > 2200) {
    return { ok: false, error: 'Choose a month and a year' };
  }
  const label = validateLabel(b.label);
  if (!label.ok) return label;
  if (!Array.isArray(b.amounts) || b.amounts.length === 0) return { ok: false, error: 'Choose at least one person' };
  if (b.amounts.length > 300) return { ok: false, error: 'Choose at most 300 people at a time' };
  const seen = new Set<number>();
  const amounts: AddExtrasInput['amounts'] = [];
  for (const item of b.amounts as unknown[]) {
    const row = item as { employeeId?: unknown; amount?: unknown };
    if (!Number.isInteger(row?.employeeId) || (row.employeeId as number) < 1) return { ok: false, error: 'Choose people from the list' };
    if (seen.has(row.employeeId as number)) return { ok: false, error: 'A person is listed twice' };
    seen.add(row.employeeId as number);
    const amount = validateAmount(row.amount);
    if (!amount.ok) return amount;
    amounts.push({ employeeId: row.employeeId as number, amount: amount.amount });
  }
  const note = typeof b.note === 'string' && b.note.trim() ? b.note.trim().slice(0, 200) : null;
  return { ok: true, value: { month: b.month as number, year: b.year as number, label: label.label, note, amounts } };
}

export type ExtraResult<T = object> = ({ ok: true } & T) | { ok: false; error: string; status: number };

/** The month's open draft, or why extras cannot be changed. */
export async function openDraft(q: Queryable, month: number, year: number): Promise<{ ok: true; draftId: number } | { ok: false; error: string; status: number }> {
  const rows = await q.query<{ id: number; status: string }>(
    `select id, status from payroll_drafts where pay_month = $1 and pay_year = $2 and status in ('DRAFT', 'FINALISED') order by (status = 'DRAFT') desc limit 1`, [month, year]);
  const d = rows.rows[0];
  if (!d) return { ok: false, error: `Generate the ${monthName(month, year)} payroll first, then add earnings to it.`, status: 409 };
  if (d.status !== 'DRAFT') return { ok: false, error: `${monthName(month, year)} has been finalised, so earnings can no longer be added or changed.`, status: 409 };
  return { ok: true, draftId: d.id };
}

/** Save one earning for a person and month. Returns true when it replaced an earning of the same name. */
export async function upsertExtra(
  q: Queryable, month: number, year: number, employeeId: number, label: string, amount: number, note: string | null, userId: number,
): Promise<boolean> {
  label = label.replace(/\s+/g, ' ').trim();
  const existed = await q.query(
    `select 1 from payroll_extra_earnings where pay_month = $1 and pay_year = $2 and employee_id = $3 and lower(btrim(label)) = lower($4)`, [month, year, employeeId, label]);
  await q.query(
    `insert into payroll_extra_earnings (pay_month, pay_year, employee_id, label, amount, note, created_by) values ($1, $2, $3, $4, $5, $6, $7)
     on conflict (pay_year, pay_month, employee_id, lower(btrim(label))) do update set amount = excluded.amount, note = excluded.note, created_by = excluded.created_by`,
    [month, year, employeeId, label, amount, note, userId]);
  return Boolean(existed.rows[0]);
}

/** Add the same named earning to several people. An earning that already exists for that person and name is replaced. */
export async function addExtras(pool: PoolLike, input: AddExtrasInput, userId: number): Promise<ExtraResult<{ added: number; replaced: number; total: number }>> {
  return withTransaction<ExtraResult<{ added: number; replaced: number; total: number }>>(pool, async q => {
    const draft = await openDraft(q, input.month, input.year);
    if (!draft.ok) throw new AbortTransaction<ExtraResult<{ added: number; replaced: number; total: number }>>(draft);
    const ids = input.amounts.map(a => a.employeeId);
    const onSheet = await q.query<{ employee_id: number }>(`select employee_id from payroll_draft_lines where draft_id = $1 and employee_id = any($2::int[])`, [draft.draftId, ids]);
    const here = new Set(onSheet.rows.map(r => r.employee_id));
    const missing = ids.filter(id => !here.has(id));
    if (missing.length > 0) {
      const names = await q.query<{ employee_name: string }>(`select employee_name from employees where id = any($1::int[]) order by employee_name`, [missing]);
      throw new AbortTransaction<ExtraResult<{ added: number; replaced: number; total: number }>>({
        ok: false, status: 409, error: `${names.rows.slice(0, 5).map(n => n.employee_name).join(', ')}${names.rows.length > 5 ? ' and more' : ''} ${names.rows.length === 1 ? 'is' : 'are'} not on this month's sheet.`,
      });
    }
    let added = 0; let replaced = 0;
    for (const a of input.amounts) {
      if (await upsertExtra(q, input.month, input.year, a.employeeId, input.label, a.amount, input.note, userId)) replaced += 1; else added += 1;
    }
    const total = round2(input.amounts.reduce((s, a) => s + a.amount, 0));
    await writeAudit(q, {
      actorType: 'USER', actorUserId: userId, action: 'PAYROLL_EXTRA_ADDED', entityType: 'payroll_draft', entityId: String(draft.draftId),
      newValue: { label: input.label, people: input.amounts.length, replaced, total },
    });
    return { ok: true, added, replaced, total };
  });
}

/** Change or remove one earning, while the month is still open. */
export async function changeExtra(
  pool: PoolLike, input: { id: number; userId: number; remove: boolean; amount?: number; note?: string | null },
): Promise<ExtraResult> {
  return withTransaction<ExtraResult>(pool, async q => {
    const row = await q.query<{ pay_month: number; pay_year: number; employee_id: number; label: string; amount: number }>(
      `select pay_month, pay_year, employee_id, label, amount::float8 as amount from payroll_extra_earnings where id = $1 for update`, [input.id]);
    const e = row.rows[0];
    if (!e) throw new AbortTransaction<ExtraResult>({ ok: false, error: 'Earning not found', status: 404 });
    const draft = await openDraft(q, e.pay_month, e.pay_year);
    if (!draft.ok) throw new AbortTransaction<ExtraResult>(draft);
    if (input.remove) await q.query(`delete from payroll_extra_earnings where id = $1`, [input.id]);
    else await q.query(`update payroll_extra_earnings set amount = coalesce($2, amount), note = case when $3::boolean then $4 else note end where id = $1`,
      [input.id, input.amount ?? null, input.note !== undefined, input.note ?? null]);
    await writeAudit(q, {
      actorType: 'USER', actorUserId: input.userId, action: input.remove ? 'PAYROLL_EXTRA_REMOVED' : 'PAYROLL_EXTRA_CHANGED', entityType: 'payroll_extra_earning', entityId: String(input.id),
      oldValue: { label: e.label, amount: e.amount, employeeId: e.employee_id }, newValue: input.remove ? undefined : { amount: input.amount ?? e.amount },
    });
    return { ok: true };
  });
}
