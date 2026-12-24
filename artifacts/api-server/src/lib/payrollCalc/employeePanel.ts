import { writeAudit } from '../attendance/auditStore';
import { AbortTransaction, withTransaction, type PoolLike, type Queryable } from '../attendance/db';
import { maskPhone } from '../attendance/webhookSecurity';
import { validateIndianMobile } from '../mobileValidator';
import { listDeductions, type DeductionView } from './deductionList';
import { listExtras, type ExtraView } from './extraEarnings';
import { listHistory, type HistoryRow } from './salaryHistory';

/**
 * Everything about one person, for the pencil on the payroll sheet: details, salary and its history, bank (last four
 * digits only, Director only), last working day and this month's extra earnings. Editing the details changes the shared
 * employee record, and the person's line on an open sheet, but never a payslip that has already been made.
 */

export interface EmployeePanel {
  lineId: number; draftStatus: string; month: number; year: number;
  employee: { id: number; code: string; name: string; designation: string | null; branch: string | null; mobile: string | null; email: string | null; joiningDate: string | null; status: string };
  salary: { monthlyGross: number | null; pfApplicable: boolean | null; esiApplicable: boolean | null; pwd: boolean | null; esiContinue: boolean | null; lastWorkingDay: string | null; history: HistoryRow[] };
  bank: { accountLast4: string | null; ifsc: string | null } | null;
  shift: string | null;
  extras: ExtraView[];
  /** Named parts of this month's "Other deductions". */
  deductions: DeductionView[];
}

export async function getPanel(q: Queryable, lineId: number, includeBank: boolean): Promise<EmployeePanel | null> {
  const row = await q.query<{
    employee_id: number; status: string; pay_month: number; pay_year: number;
  }>(`select l.employee_id, d.status, d.pay_month, d.pay_year from payroll_draft_lines l join payroll_drafts d on d.id = l.draft_id where l.id = $1`, [lineId]);
  const l = row.rows[0];
  if (!l) return null;
  const e = await q.query<{
    id: number; employee_code: string; employee_name: string; designation: string | null; branch: string | null; mobile_number: string | null;
    email: string | null; joining_date: string | null; status: string; gross: number | null; pf: boolean | null; esi: boolean | null; pwd: boolean | null; esi_continue: boolean | null; last_day: string | null;
    last4: string | null; ifsc: string | null; shift_name: string | null;
  }>(
    `select e.id, e.employee_code, e.employee_name, e.designation, e.branch, e.mobile_number, e.email, e.joining_date::text as joining_date, e.status::text as status,
            coalesce((select h.monthly_gross from employee_salary_history h where h.employee_id = e.id and h.effective_month <= make_date($2::int, $3::int, 1)
                       order by h.effective_month desc limit 1), s.monthly_gross)::float8 as gross,
            s.pf_applicable as pf, s.esi_applicable as esi, s.pwd, s.esi_continue, s.last_working_day::text as last_day,
            right(b.account_number, 4) as last4, b.ifsc,
            (select g.name from employee_campus_assignments a join shift_groups g on g.campus_id = a.campus_id and g.is_default
              where a.employee_id = e.id and a.kind = 'PRIMARY' and a.start_date <= make_date($2::int, $3::int, 1) and (a.end_date is null or a.end_date >= make_date($2::int, $3::int, 1))
              order by a.start_date desc limit 1) as shift_name
       from employees e left join employee_salary_setup s on s.employee_id = e.id left join employee_bank_details b on b.employee_id = e.id
      where e.id = $1`, [l.employee_id, l.pay_year, l.pay_month]);
  const x = e.rows[0];
  if (!x) return null;
  const extras = (await listExtras(q, l.pay_month, l.pay_year)).filter(item => item.employeeId === l.employee_id);
  const deductions = (await listDeductions(q, l.pay_month, l.pay_year)).filter(item => item.employeeId === l.employee_id);
  return {
    lineId, draftStatus: l.status, month: l.pay_month, year: l.pay_year,
    employee: { id: x.id, code: x.employee_code, name: x.employee_name, designation: x.designation, branch: x.branch, mobile: x.mobile_number, email: x.email, joiningDate: x.joining_date, status: x.status },
    salary: { monthlyGross: x.gross, pfApplicable: x.pf, esiApplicable: x.esi, pwd: x.pwd, esiContinue: x.esi_continue, lastWorkingDay: x.last_day, history: await listHistory(q, l.employee_id) },
    bank: includeBank ? { accountLast4: x.last4, ifsc: x.ifsc } : null,
    shift: x.shift_name, extras, deductions,
  };
}

// ── Editing the details ───────────────────────────────────────────────────────
export interface DetailsPatch {
  employeeName?: string; designation?: string | null; branch?: string | null; mobileNumber?: string | null; email?: string | null; joiningDate?: string | null;
}

const trimOrNull = (v: unknown, max: number): { ok: true; value: string | null } | { ok: false } => {
  if (v === null || v === undefined) return { ok: true, value: null };
  if (typeof v !== 'string') return { ok: false };
  const t = v.replace(/\s+/g, ' ').trim();
  return t.length > max ? { ok: false } : { ok: true, value: t || null };
};

export function validateDetails(body: unknown, today: string): { ok: true; value: DetailsPatch } | { ok: false; error: string } {
  if (typeof body !== 'object' || body === null) return { ok: false, error: 'Send the details to change' };
  const b = body as Record<string, unknown>;
  const out: DetailsPatch = {};
  if ('employeeName' in b) {
    const name = trimOrNull(b.employeeName, 120);
    if (!name.ok || !name.value) return { ok: false, error: 'The name is required and can be at most 120 letters' };
    out.employeeName = name.value;
  }
  for (const key of ['designation', 'branch'] as const) {
    if (!(key in b)) continue;
    const v = trimOrNull(b[key], 120);
    if (!v.ok) return { ok: false, error: `The ${key} can be at most 120 letters` };
    out[key] = v.value;
  }
  if ('mobileNumber' in b) {
    const raw = typeof b.mobileNumber === 'string' ? b.mobileNumber.trim() : '';
    if (!raw) out.mobileNumber = null;
    else {
      const m = validateIndianMobile(raw);
      if (!m.valid || !m.normalized) return { ok: false, error: 'The mobile number must be a 10-digit Indian mobile number' };
      out.mobileNumber = m.normalized;
    }
  }
  if ('email' in b) {
    const e = trimOrNull(b.email, 200);
    if (!e.ok) return { ok: false, error: 'The email is too long' };
    if (e.value && !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(e.value)) return { ok: false, error: 'That email does not look right' };
    out.email = e.value;
  }
  if ('joiningDate' in b) {
    const d = typeof b.joiningDate === 'string' ? b.joiningDate.trim() : '';
    if (!d) out.joiningDate = null;
    else {
      const valid = /^\d{4}-\d{2}-\d{2}$/.test(d) && new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) === d;
      if (!valid || d < '1980-01-01' || d > `${Number(today.slice(0, 4)) + 1}-12-31`) return { ok: false, error: 'The joining date must be a real date like 2024-06-03' };
      out.joiningDate = d;
    }
  }
  if (Object.keys(out).length === 0) return { ok: false, error: 'Nothing to change' };
  return { ok: true, value: out };
}

export type PanelResult = { ok: true; changed: string[] } | { ok: false; error: string; status: number };

export async function updateDetails(pool: PoolLike, input: { lineId: number; patch: DetailsPatch; userId: number }): Promise<PanelResult> {
  return withTransaction<PanelResult>(pool, async q => {
    const row = await q.query<{ employee_id: number; draft_id: number; status: string }>(
      `select l.employee_id, l.draft_id, d.status from payroll_draft_lines l join payroll_drafts d on d.id = l.draft_id where l.id = $1 for update of l`, [input.lineId]);
    const l = row.rows[0];
    if (!l) throw new AbortTransaction<PanelResult>({ ok: false, error: 'Line not found', status: 404 });
    if (l.status !== 'DRAFT') throw new AbortTransaction<PanelResult>({ ok: false, error: 'This sheet is no longer a draft. The details can be changed from the attendance employee screen.', status: 409 });
    const cur = await q.query<{ employee_name: string; designation: string | null; branch: string | null; mobile_number: string | null; email: string | null; joining_date: string | null }>(
      `select employee_name, designation, branch, mobile_number, email, joining_date::text as joining_date from employees where id = $1 for update`, [l.employee_id]);
    const before = cur.rows[0]!;
    const p = input.patch;
    const next = {
      employee_name: p.employeeName ?? before.employee_name,
      designation: 'designation' in p ? p.designation ?? null : before.designation,
      branch: 'branch' in p ? p.branch ?? null : before.branch,
      mobile_number: 'mobileNumber' in p ? p.mobileNumber ?? null : before.mobile_number,
      email: 'email' in p ? p.email ?? null : before.email,
      joining_date: 'joiningDate' in p ? p.joiningDate ?? null : before.joining_date,
    };
    const changed = (Object.keys(next) as (keyof typeof next)[]).filter(k => next[k] !== before[k]);
    if (changed.length === 0) throw new AbortTransaction<PanelResult>({ ok: false, error: 'Nothing was changed', status: 409 });
    await q.query(
      `update employees set employee_name = $2, designation = $3, branch = $4, mobile_number = $5, email = $6, joining_date = $7::date where id = $1`,
      [l.employee_id, next.employee_name, next.designation, next.branch, next.mobile_number, next.email, next.joining_date]);
    // The open sheet shows the name and branch as they are now.
    await q.query(`update payroll_draft_lines set employee_name = $2, branch = $3, updated_at = now() where employee_id = $1 and draft_id in (select id from payroll_drafts where status = 'DRAFT')`,
      [l.employee_id, next.employee_name, next.branch]);
    const show = (k: keyof typeof next, v: string | null) => (k === 'mobile_number' && v ? maskPhone(`91${v}`) : v);
    const old: Record<string, unknown> = {}; const fresh: Record<string, unknown> = {};
    for (const k of changed) { old[k] = show(k, before[k]); fresh[k] = show(k, next[k]); }
    await writeAudit(q, {
      actorType: 'USER', actorUserId: input.userId, action: 'PAYROLL_EMPLOYEE_DETAILS_CHANGED', entityType: 'employee', entityId: String(l.employee_id), oldValue: old, newValue: fresh,
    });
    return { ok: true, changed };
  });
}

/** The last day someone is paid for. Empty clears it. Needs a salary set-up. */
export async function setLastWorkingDay(q: Queryable, employeeId: number, date: string | null, userId: number): Promise<PanelResult> {
  const cur = await q.query<{ last_working_day: string | null }>(`select last_working_day::text as last_working_day from employee_salary_setup where employee_id = $1 for update`, [employeeId]);
  if (!cur.rows[0]) return { ok: false, error: 'This person has no salary set-up, so there is nothing to stop.', status: 404 };
  if (date !== null && (!/^\d{4}-\d{2}-\d{2}$/.test(date) || new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) !== date)) {
    return { ok: false, error: 'The last working day must be a real date like 2026-12-31', status: 400 };
  }
  await q.query(`update employee_salary_setup set last_working_day = $2::date, updated_at = now(), updated_by = $3 where employee_id = $1`, [employeeId, date, userId]);
  await writeAudit(q, {
    actorType: 'USER', actorUserId: userId, action: date ? 'PAYROLL_STOP_PAYING' : 'PAYROLL_RESUME_PAYING', entityType: 'employee_salary_setup', entityId: String(employeeId),
    oldValue: { lastWorkingDay: cur.rows[0].last_working_day }, newValue: { lastWorkingDay: date },
  });
  return { ok: true, changed: ['last_working_day'] };
}
