import { writeAudit } from '../attendance/auditStore';
import { AbortTransaction, withTransaction, type PoolLike, type Queryable } from '../attendance/db';
import { type IstParts } from '../attendance/time';
import { openDraft, upsertExtra } from './extraEarnings';
import { round2 } from './payrollCalc';

/**
 * A person's salary over time, and increments.
 *
 * A person's monthly gross is whatever it was from each month on (a row per change). A month always uses the salary that
 * applied in it, so working an old month out again never picks up a later increment. An increment is a new row from a
 * chosen month (usually June, the start of the academic year); if it is entered late, the difference for the months
 * already worked out can be added to a month's sheet as an "Increment arrears" earning.
 */

/** The ESI wage limit: a person whose monthly gross goes above it may no longer qualify. Shown as a warning only. */
export const ESI_LIMIT = 21_000;
export const BASE_MONTH = '2000-01-01';
export const ARREARS_LABEL = 'Increment arrears';

export interface HistoryRow { id: number; effectiveMonth: string; monthlyGross: number; note: string | null; base: boolean }

export async function listHistory(q: Queryable, employeeId: number): Promise<HistoryRow[]> {
  const { rows } = await q.query<{ id: number; effective_month: string; monthly_gross: number; note: string | null }>(
    `select id, to_char(effective_month, 'YYYY-MM-DD') as effective_month, monthly_gross::float8 as monthly_gross, note
       from employee_salary_history where employee_id = $1 order by effective_month desc`, [employeeId]);
  return rows.map(r => ({ id: r.id, effectiveMonth: r.effective_month.slice(0, 7), monthlyGross: r.monthly_gross, note: r.note, base: r.effective_month === BASE_MONTH }));
}

/** Month as 'YYYY-MM' to the first day of it, or null if it is not a real month. */
export function monthStartOf(value: unknown): string | null {
  const m = /^(\d{4})-(\d{2})$/.exec(typeof value === 'string' ? value : '');
  if (!m) return null;
  const month = Number(m[2]);
  return month >= 1 && month <= 12 ? `${m[1]}-${m[2]}-01` : null;
}

/** Whole months from one month to another: June 2026 to December 2026 is 6 (June to November). */
export function monthsBetween(fromMonth: string, toMonth: string): number {
  const f = Number(fromMonth.slice(0, 4)) * 12 + Number(fromMonth.slice(5, 7));
  const t = Number(toMonth.slice(0, 4)) * 12 + Number(toMonth.slice(5, 7));
  return t - f;
}

/** Round to the nearest 1, 10 or 100 rupees. */
export const roundTo = (value: number, step: number): number => Math.round(value / step) * step;

/**
 * Correct the salary in force today (a typing mistake, not a raise): the history row that applies to the current month
 * is changed, and a person with no history gets a first row. Raises go through `applyIncrement`.
 */
export async function setCurrentGross(q: Queryable, employeeId: number, gross: number, today: string): Promise<void> {
  const monthStart = `${today.slice(0, 7)}-01`;
  const current = await q.query<{ id: number }>(
    `select id from employee_salary_history where employee_id = $1 and effective_month <= $2::date order by effective_month desc limit 1`, [employeeId, monthStart]);
  if (current.rows[0]) await q.query(`update employee_salary_history set monthly_gross = $2 where id = $1`, [current.rows[0].id, gross]);
  else await q.query(`insert into employee_salary_history (employee_id, effective_month, monthly_gross, note) values ($1, $2::date, $3, 'First salary')`, [employeeId, BASE_MONTH, gross]);
}

// ── Increments ────────────────────────────────────────────────────────────────
export interface IncrementInput {
  employeeIds: number[]; mode: 'PERCENT' | 'NEW_AMOUNT'; value: number; effectiveMonth: string;
  round: 1 | 10 | 100; arrears: { month: number; year: number } | null; note: string | null;
}

export function validateIncrement(body: unknown): { ok: true; value: IncrementInput } | { ok: false; error: string } {
  if (typeof body !== 'object' || body === null) return { ok: false, error: 'Send the increment details' };
  const b = body as Record<string, unknown>;
  if (!Array.isArray(b.employeeIds) || b.employeeIds.length === 0) return { ok: false, error: 'Choose at least one person' };
  const ids = [...new Set(b.employeeIds.map(Number))];
  if (!ids.every(n => Number.isInteger(n) && n > 0)) return { ok: false, error: 'Choose people from the list' };
  if (ids.length > 300) return { ok: false, error: 'Choose at most 300 people at a time' };
  if (b.mode !== 'PERCENT' && b.mode !== 'NEW_AMOUNT') return { ok: false, error: 'Choose a percentage or a new salary' };
  if (typeof b.value !== 'number' || !Number.isFinite(b.value)) return { ok: false, error: 'Enter the percentage or the new salary' };
  if (b.mode === 'PERCENT' && (b.value <= 0 || b.value > 100)) return { ok: false, error: 'The percentage must be more than 0 and at most 100' };
  if (b.mode === 'NEW_AMOUNT' && (b.value <= 0 || b.value > 10_000_000)) return { ok: false, error: 'The new salary must be an amount of more than 0' };
  if (monthStartOf(b.effectiveMonth) === null) return { ok: false, error: 'Choose the month the increment starts from' };
  const step = b.round === undefined ? 10 : Number(b.round);
  if (step !== 1 && step !== 10 && step !== 100) return { ok: false, error: 'Round to the nearest 1, 10 or 100 rupees' };
  let arrears: IncrementInput['arrears'] = null;
  if (b.arrears !== undefined && b.arrears !== null) {
    const a = b.arrears as { month?: unknown; year?: unknown };
    if (!Number.isInteger(a.month) || (a.month as number) < 1 || (a.month as number) > 12 || !Number.isInteger(a.year) || (a.year as number) < 2000 || (a.year as number) > 2200) {
      return { ok: false, error: 'Choose the month the arrears are paid in' };
    }
    arrears = { month: a.month as number, year: a.year as number };
  }
  const note = typeof b.note === 'string' && b.note.trim() ? b.note.trim().slice(0, 200) : null;
  return { ok: true, value: { employeeIds: ids, mode: b.mode, value: b.value, effectiveMonth: b.effectiveMonth as string, round: step as 1 | 10 | 100, arrears, note } };
}

export interface IncrementRow {
  employeeId: number; employeeCode: string; employeeName: string; oldGross: number; newGross: number; change: number; arrears: number;
}
export interface IncrementPreview { blockers: string[]; warnings: string[]; rows: IncrementRow[]; totalArrears: number }

export async function previewIncrement(q: Queryable, input: IncrementInput, now: IstParts): Promise<IncrementPreview> {
  const from = monthStartOf(input.effectiveMonth)!;
  const blockers: string[] = [];
  const warnings: string[] = [];
  const nowMonth = `${now.workDate.slice(0, 7)}-01`;

  if (from < '2015-01-01') blockers.push('That month is too far back.');
  if (monthsBetween(nowMonth, from) > 24) blockers.push('That month is more than two years ahead.');

  const found = await q.query<{ id: number; employee_code: string; employee_name: string; status: string; gross: number | null; esi: boolean | null; has_setup: boolean }>(
    `select e.id, e.employee_code, e.employee_name, e.status::text as status, s.esi_applicable as esi, (s.employee_id is not null) as has_setup,
            coalesce((select h.monthly_gross from employee_salary_history h where h.employee_id = e.id and h.effective_month <= $2::date order by h.effective_month desc limit 1),
                     s.monthly_gross)::float8 as gross
       from employees e left join employee_salary_setup s on s.employee_id = e.id where e.id = any($1::int[]) order by e.employee_name`, [input.employeeIds, from]);
  if (found.rows.length !== input.employeeIds.length) blockers.push('Some of the chosen people were not found.');
  const noSalary = found.rows.filter(r => !r.has_setup || r.gross === null);
  if (noSalary.length > 0) blockers.push(`${noSalary.slice(0, 5).map(r => r.employee_name).join(', ')}${noSalary.length > 5 ? ' and more' : ''} ${noSalary.length === 1 ? 'has' : 'have'} no salary yet. Set their salary first.`);
  const inactive = found.rows.filter(r => r.status !== 'ACTIVE');
  if (inactive.length > 0) blockers.push(`${inactive.slice(0, 5).map(r => r.employee_name).join(', ')} ${inactive.length === 1 ? 'is' : 'are'} inactive.`);

  const months = input.arrears ? monthsBetween(input.effectiveMonth, `${input.arrears.year}-${String(input.arrears.month).padStart(2, '0')}`) : 0;
  const arrearsKey = input.arrears ? `${input.arrears.year}-${String(input.arrears.month).padStart(2, '0')}` : null;
  if (input.arrears && months < 1) blockers.push('The arrears month must be after the month the increment starts from.');

  const rows: IncrementRow[] = [];
  for (const r of found.rows.filter(x => x.has_setup && x.gross !== null && x.status === 'ACTIVE')) {
    const old = r.gross as number;
    const next = input.mode === 'PERCENT' ? roundTo(old * (1 + input.value / 100), input.round) : round2(input.value);
    const change = round2(next - old);
    rows.push({ employeeId: r.id, employeeCode: r.employee_code, employeeName: r.employee_name, oldGross: old, newGross: next, change, arrears: months >= 1 ? round2(change * months) : 0 });
    if (change === 0) blockers.push(`${r.employee_name}'s salary would not change.`);
    if (change < 0) warnings.push(`${r.employee_name}'s new salary is LOWER than now (${old} to ${next}).`);
    if (r.esi && next > ESI_LIMIT && old <= ESI_LIMIT) warnings.push(`${r.employee_name} goes above ₹${ESI_LIMIT.toLocaleString('en-IN')} a month, so ESI may no longer apply. ESI is still switched on for them: check it.`);
  }

  // Salary rows already there for the month, and later changes.
  const existing = await q.query<{ n: number }>(`select count(*)::int as n from employee_salary_history where employee_id = any($1::int[]) and effective_month = $2::date`, [input.employeeIds, from]);
  if ((existing.rows[0]?.n ?? 0) > 0) warnings.push(`${existing.rows[0]!.n} of them already have a salary starting that month. It is replaced.`);
  const later = await q.query<{ n: number }>(`select count(distinct employee_id)::int as n from employee_salary_history where employee_id = any($1::int[]) and effective_month > $2::date`, [input.employeeIds, from]);
  if ((later.rows[0]?.n ?? 0) > 0) warnings.push(`${later.rows[0]!.n} of them have a later salary change, which stays as it is. The arrears below ignore it.`);

  // Months that were already worked out with the old salary.
  const drafts = await q.query<{ pay_month: number; pay_year: number; status: string }>(
    `select pay_month, pay_year, status from payroll_drafts where status in ('DRAFT', 'FINALISED') and make_date(pay_year, pay_month, 1) >= $1::date order by pay_year, pay_month`, [from]);
  const finalised = drafts.rows.filter(d => d.status === 'FINALISED').map(d => `${d.pay_year}-${String(d.pay_month).padStart(2, '0')}`);
  const open = drafts.rows.filter(d => d.status === 'DRAFT').map(d => `${d.pay_year}-${String(d.pay_month).padStart(2, '0')}`);
  if (finalised.length > 0) warnings.push(`${finalised.join(', ')} ${finalised.length === 1 ? 'is' : 'are'} already finalised and will not change.${input.arrears ? '' : ' Tick "add the arrears" to pay the difference.'}`);
  if (open.length > 0) warnings.push(`The draft for ${open.join(', ')} still uses the old salary until you generate it again.`);

  // Where the arrears go: an open sheet that has these people on it.
  if (input.arrears && months >= 1) {
    const draft = await openDraft(q, input.arrears.month, input.arrears.year);
    if (!draft.ok) blockers.push(draft.error);
    else {
      const onSheet = await q.query<{ employee_id: number }>(`select employee_id from payroll_draft_lines where draft_id = $1 and employee_id = any($2::int[])`, [draft.draftId, input.employeeIds]);
      const here = new Set(onSheet.rows.map(r => r.employee_id));
      const off = rows.filter(r => !here.has(r.employeeId));
      if (off.length > 0) blockers.push(`${off.slice(0, 5).map(r => r.employeeName).join(', ')} ${off.length === 1 ? 'is' : 'are'} not on that month's sheet, so the arrears cannot be added there.`);
    }
    warnings.push(`The arrears are the monthly difference times ${months} full month${months === 1 ? '' : 's'} (${input.effectiveMonth} to the month before ${arrearsKey}), without any leave or late deductions. They are added to that month as "${ARREARS_LABEL}", and you can change the amount there.`);
  }
  if (rows.length === 0 && blockers.length === 0) blockers.push('Nobody can be given an increment.');
  return { blockers, warnings, rows, totalArrears: round2(rows.reduce((s, r) => s + r.arrears, 0)) };
}

export type IncrementResult = { ok: true; changed: number; arrearsAdded: number } | { ok: false; error: string; status: number; blockers?: string[]; warnings?: string[] };

export async function applyIncrement(pool: PoolLike, input: { change: IncrementInput; confirm: boolean; userId: number; now: IstParts }): Promise<IncrementResult> {
  return withTransaction<IncrementResult>(pool, async q => {
    await q.query(`select id from employees where id = any($1::int[]) for update`, [input.change.employeeIds]);
    const preview = await previewIncrement(q, input.change, input.now);
    if (preview.blockers.length > 0) throw new AbortTransaction<IncrementResult>({ ok: false, error: preview.blockers.join(' '), status: 409, blockers: preview.blockers });
    if (preview.warnings.length > 0 && !input.confirm) throw new AbortTransaction<IncrementResult>({ ok: false, error: 'Please read the warnings and confirm.', status: 409, warnings: preview.warnings });

    const from = monthStartOf(input.change.effectiveMonth)!;
    let arrearsAdded = 0;
    for (const r of preview.rows) {
      await q.query(
        `insert into employee_salary_history (employee_id, effective_month, monthly_gross, note, created_by) values ($1, $2::date, $3, $4, $5)
         on conflict (employee_id, effective_month) do update set monthly_gross = excluded.monthly_gross, note = excluded.note, created_by = excluded.created_by`,
        [r.employeeId, from, r.newGross, input.change.note, input.userId]);
      // The set-up row keeps the latest salary, for screens that list it.
      await q.query(
        `update employee_salary_setup set monthly_gross = (select h.monthly_gross from employee_salary_history h where h.employee_id = $1 order by h.effective_month desc limit 1),
                updated_at = now(), updated_by = $2 where employee_id = $1`, [r.employeeId, input.userId]);
      if (input.change.arrears && r.arrears > 0) {
        await upsertExtra(q, input.change.arrears.month, input.change.arrears.year, r.employeeId, ARREARS_LABEL, r.arrears, `Increment from ${input.change.effectiveMonth}`, input.userId);
        arrearsAdded += 1;
      }
      await writeAudit(q, {
        actorType: 'USER', actorUserId: input.userId, action: 'PAYROLL_INCREMENT', entityType: 'employee_salary_history', entityId: String(r.employeeId),
        oldValue: { monthlyGross: r.oldGross }, newValue: { monthlyGross: r.newGross, effectiveMonth: input.change.effectiveMonth, arrears: r.arrears },
        reason: input.change.note ?? undefined,
      });
    }
    return { ok: true, changed: preview.rows.length, arrearsAdded };
  });
}

/** The start of the academic year as a default month: the academic year that contains today, or June of this or last year. */
export async function defaultIncrementMonth(q: Queryable, today: string): Promise<string> {
  const { rows } = await q.query<{ start_date: string }>(
    `select to_char(start_date, 'YYYY-MM') as start_date from academic_years where $1::date between start_date and end_date order by start_date desc limit 1`, [today]);
  if (rows[0]) return rows[0].start_date;
  const year = Number(today.slice(0, 4));
  return `${Number(today.slice(5, 7)) >= 6 ? year : year - 1}-06`;
}



/** "This month and later months": make the gross on a sheet line the person's salary from that sheet's month. Earlier months keep their salary. */
export async function carryGrossForward(pool: PoolLike, lineId: number, userId: number): Promise<{ ok: true; changed: boolean } | { ok: false; error: string; status: number }> {
  return withTransaction(pool, async q => {
    const found = await q.query<{ employee_id: number; monthly_gross: string | number; pay_year: number; pay_month: number }>(
      `select l.employee_id, l.monthly_gross, d.pay_year, d.pay_month from payroll_draft_lines l join payroll_drafts d on d.id = l.draft_id where l.id = $1`, [lineId]);
    const r = found.rows[0];
    if (!r) return { ok: false as const, error: 'Line not found', status: 404 };
    const from = `${r.pay_year}-${String(r.pay_month).padStart(2, '0')}-01`;
    const gross = Number(r.monthly_gross);
    const before = await q.query<{ monthly_gross: string | number }>(
      `select monthly_gross from employee_salary_history where employee_id = $1 and effective_month <= $2::date order by effective_month desc limit 1`, [r.employee_id, from]);
    const old = before.rows[0] ? Number(before.rows[0].monthly_gross) : null;
    if (old === gross) return { ok: true as const, changed: false };
    await q.query(
      `insert into employee_salary_history (employee_id, effective_month, monthly_gross, note, created_by) values ($1, $2::date, $3, 'Changed on the payroll sheet', $4)
       on conflict (employee_id, effective_month) do update set monthly_gross = excluded.monthly_gross, note = excluded.note, created_by = excluded.created_by`,
      [r.employee_id, from, gross, userId]);
    await q.query(
      `update employee_salary_setup set monthly_gross = (select h.monthly_gross from employee_salary_history h where h.employee_id = $1 order by h.effective_month desc limit 1),
              updated_at = now(), updated_by = $2 where employee_id = $1`, [r.employee_id, userId]);
    await writeAudit(q, {
      actorType: 'USER', actorUserId: userId, action: 'PAYROLL_SALARY_FROM_SHEET', entityType: 'employee_salary_history', entityId: String(r.employee_id),
      oldValue: { monthlyGross: old }, newValue: { monthlyGross: gross, effectiveMonth: from },
    });
    return { ok: true as const, changed: true };
  });
}
