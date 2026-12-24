import { writeAudit } from '../attendance/auditStore';
import { withTransaction, AbortTransaction, type PoolLike, type Queryable } from '../attendance/db';
import { validateIndianMobile } from '../mobileValidator';
import { calculateLine, round2, type CalcSettings } from './payrollCalc';
import { monthName, type DraftLine } from './payrollCalcStore';
import { extrasTotal, listExtras } from './extraEarnings';
import { listDeductions } from './deductionList';

/**
 * Finalise: turn an open draft into an ordinary payroll run, in exactly the shape an Excel upload produces,
 * so Payroll History, payslips and WhatsApp sending work on it unchanged. This file only INSERTS a new run and
 * its records (and marks the draft finalised). It never reads or edits payslip code and never touches an existing run.
 *
 * The fourth earning is stored as "Travel Allowance" in additional_components, which is what the upload does with
 * that column of the school's workbook; the payslip then shows it directly after HRA.
 */

export const TRAVEL_LABEL = 'Travel Allowance';

/** What the wage slip shows beyond the ordinary columns. Stored on the record so the slip never has to re-work anything. */
export interface PayslipCalc {
  monthlyCtc: number;
  workingDays: number; daysPayable: number; lopDays: number;
  rate: { basic: number; da: number; hra: number; other: number; gross: number };
  earned: { basic: number; da: number; hra: number; other: number; gross: number };
  statWages: number; allowancesAboveHalf: number; employerPf: number; employerEsi: number; costToCompany: number;
  pfPct: number; esiPct: number; employerEsiPct: number;
  bankAccount: string | null; ifsc: string | null;
  /** Named parts of "Other deductions", printed one per row on the wage slip. */
  deductions?: { label: string; amount: number }[];
}

export const maskAccount = (account: string | null | undefined): string | null => {
  const digits = (account ?? '').trim();
  if (!digits) return null;
  return digits.length <= 4 ? digits : `${'X'.repeat(digits.length - 4)}${digits.slice(-4)}`;
};

/**
 * Work the wage-slip figures for one line by running the calculation again with the sheet's own rules and inputs.
 * If that does not reproduce the stored net pay (a sheet from older rules), return null and the plain payslip is used.
 */
export function payslipCalcFor(l: DraftLine, settings: CalcSettings, bank: { account: string | null; ifsc: string | null }): PayslipCalc | null {
  const a = calculateLine({
    monthlyGross: l.monthlyGross, daysPayable: l.daysPayable, workingDays: l.workingDays, lopDays: l.lopDays,
    pfApplicable: l.pfApplicable, esiApplicable: l.esiApplicable, pwd: l.pwd, esiContinue: l.esiContinue, otherDeductions: l.otherDeductions,
  }, settings);
  if (round2(a.net) !== round2(l.net) || round2(a.gross) !== round2(l.gross)) return null;
  const employerPf = a.pfEmployer; const employerEsi = a.esiEmployer;
  return {
    monthlyCtc: l.monthlyGross, workingDays: l.workingDays, daysPayable: a.daysPresent, lopDays: l.workingDays > 0 ? l.workingDays - a.daysPresent : 0,
    rate: { basic: a.basic, da: a.da, hra: a.hra, other: a.otherEarnings, gross: a.gross },
    earned: { basic: a.earnedBasic, da: a.earnedDa, hra: a.earnedHra, other: a.earnedOther, gross: a.earnedGross },
    statWages: a.statWages, allowancesAboveHalf: Math.max(0, a.earnedHra + a.earnedOther - 0.5 * a.earnedGross),
    employerPf, employerEsi, costToCompany: round2(a.earnedGross + employerPf + employerEsi),
    pfPct: round2(settings.pfEmployeeRate * 100), esiPct: round2(settings.esiEmployeeRate * 100), employerEsiPct: round2(settings.esiEmployerRate * 100),
    bankAccount: maskAccount(bank.account), ifsc: bank.ifsc,
    ...((l.deductions ?? []).length > 0 ? { deductions: (l.deductions ?? []).map(d => ({ label: d.label, amount: d.amount })) } : {}),
  };
}

const money = (n: number): string => round2(n).toFixed(2);

/** The values of one payroll record, as the database stores them. */
export interface RecordValues {
  employeeCode: string; employeeName: string; mobileNumber: string | null; email: string | null; designation: string | null; branch: string | null;
  joiningDate: string | null;
  basic: string; da: string; hra: string; otherEarnings: string | null; grossSalary: string;
  pfEmployee: string; pfEmployer: string | null; esiEmployee: string; esiEmployer: string | null; pt: string; lop: string; otherDeductions: string; netSalary: string;
  additionalComponents: Record<string, string>;
  payslipCalc: PayslipCalc | null;
}

export interface EmployeeFacts { designation: string | null; email: string | null; mobile: string | null; joiningDate: string | null }

export function recordFromLine(l: DraftLine, e: EmployeeFacts, calc: PayslipCalc | null = null): RecordValues {
  const mobile = validateIndianMobile(e.mobile ?? '');
  return {
    employeeCode: l.employeeCode, employeeName: l.employeeName, mobileNumber: mobile.valid ? mobile.normalized : null,
    email: e.email?.trim() || null, designation: e.designation?.trim() || null, branch: l.branch, joiningDate: e.joiningDate,
    basic: money(l.basic), da: money(l.da), hra: money(l.hra), otherEarnings: null, grossSalary: money(l.gross),
    // The employer's PF and ESI are part of the CTC, not taken from the employee, so the payslip does not list them as deductions.
    pfEmployee: money(l.pfEmployee), pfEmployer: null, esiEmployee: money(l.esiEmployee), esiEmployer: null,
    pt: money(l.pt), lop: money(l.lop), otherDeductions: money(l.otherDeductions), netSalary: money(l.net),
    // Bonus, incentive, arrears and so on: the payslip prints these as 'added after net pay'; the net itself is unchanged.
    additionalComponents: { [TRAVEL_LABEL]: money(l.otherEarnings), ...Object.fromEntries((l.extras ?? []).map(x => [x.label, money(x.amount)])) },
    payslipCalc: calc,
  };
}

/** The run's totals, worked out the way an upload does: deductions are the employee's PF and ESI, PT, LOP and other deductions. */
export function runTotals(lines: DraftLine[]): { totalGross: string; totalDeductions: string; totalNet: string } {
  let gross = 0; let deductions = 0; let net = 0;
  for (const l of lines) {
    gross += l.gross; net += l.net;
    deductions += l.pfEmployee + l.esiEmployee + l.pt + l.lop + l.otherDeductions;
  }
  return { totalGross: money(gross), totalDeductions: money(deductions), totalNet: money(net) };
}

export interface FinaliseCheck {
  canFinalise: boolean; problems: string[]; notes: string[];
  people: number; totalNet: string; month: number; year: number;
}

interface Loaded { draft: { id: number; month: number; year: number; status: string; settings: CalcSettings | null }; lines: DraftLine[] }

async function load(q: Queryable, draftId: number, lock: boolean): Promise<Loaded | null> {
  const head = await q.query<{ id: number; pay_month: number; pay_year: number; status: string; settings_snapshot: CalcSettings | null }>(
    `select id, pay_month, pay_year, status, settings_snapshot from payroll_drafts where id = $1${lock ? ' for update' : ''}`, [draftId]);
  const d = head.rows[0];
  if (!d) return null;
  const { rows } = await q.query<{
    id: number; employee_id: number; employee_code: string; employee_name: string; branch: string | null;
    basic: number; da: number; hra: number; other_earnings: number; gross: number; pf_employee: number; pf_employer: number;
    esi_employee: number; esi_employer: number; pt: number; lop: number; other_deductions: number; net: number; warnings: string[];
    monthly_gross: number; days_payable: number; working_days: number; lop_days: number; pf_applicable: boolean; esi_applicable: boolean; pwd: boolean; esi_continue: boolean;
  }>(
    `select id, employee_id, employee_code, employee_name, branch, basic::float8 as basic, da::float8 as da, hra::float8 as hra,
            other_earnings::float8 as other_earnings, gross::float8 as gross, pf_employee::float8 as pf_employee, pf_employer::float8 as pf_employer,
            esi_employee::float8 as esi_employee, esi_employer::float8 as esi_employer, pt::float8 as pt, lop::float8 as lop,
            other_deductions::float8 as other_deductions, net::float8 as net, warnings,
            monthly_gross::float8 as monthly_gross, days_payable::float8 as days_payable, working_days, lop_days::float8 as lop_days, pf_applicable, esi_applicable, pwd, esi_continue
       from payroll_draft_lines where draft_id = $1 order by employee_name, id`, [draftId]);
  const lines = rows.map(r => ({
    id: r.id, employeeId: r.employee_id, employeeCode: r.employee_code, employeeName: r.employee_name, branch: r.branch,
    basic: r.basic, da: r.da, hra: r.hra, otherEarnings: r.other_earnings, gross: r.gross, pfEmployee: r.pf_employee, pfEmployer: r.pf_employer,
    esiEmployee: r.esi_employee, esiEmployer: r.esi_employer, pt: r.pt, lop: r.lop, otherDeductions: r.other_deductions, net: r.net, warnings: r.warnings,
    monthlyGross: r.monthly_gross, daysPayable: r.days_payable, workingDays: r.working_days, lopDays: r.lop_days,
    pfApplicable: r.pf_applicable, esiApplicable: r.esi_applicable, pwd: r.pwd, esiContinue: r.esi_continue,
  })) as unknown as DraftLine[];
  const extras = await listExtras(q, d.pay_month, d.pay_year);
  for (const l of lines) l.extras = extras.filter(x => x.employeeId === l.employeeId);
  const deductions = await listDeductions(q, d.pay_month, d.pay_year);
  for (const l of lines) l.deductions = deductions.filter(x => x.employeeId === l.employeeId);
  return { draft: { id: d.id, month: d.pay_month, year: d.pay_year, status: d.status, settings: d.settings_snapshot }, lines };
}

/** What would stop this draft from being finalised, and what to know first. Writes nothing. */
async function assess(q: Queryable, data: Loaded): Promise<FinaliseCheck> {
  const { draft, lines } = data;
  const problems: string[] = [];
  const notes: string[] = [];
  const label = monthName(draft.month, draft.year);
  if (draft.status !== 'DRAFT') problems.push(draft.status === 'FINALISED' ? `${label} has already been finalised.` : 'This draft was discarded.');
  if (lines.length === 0) problems.push('The sheet has nobody on it.');
  const negative = lines.filter(l => l.net < 0);
  if (negative.length > 0) problems.push(`Net pay is negative for ${negative.slice(0, 5).map(l => `${l.employeeName} (${l.employeeCode})`).join(', ')}${negative.length > 5 ? ` and ${negative.length - 5} more` : ''}. Correct these first.`);

  const existing = await q.query<{ id: number; status: string }>(
    `select id, status::text as status from payroll_runs where payroll_month = $1 and payroll_year = $2 and status <> 'CANCELLED' order by id limit 1`,
    [draft.month, draft.year]);
  if (existing.rows[0]) problems.push(`A payroll run for ${label} already exists (status ${existing.rows[0].status}). Finalising never replaces a run: cancel that run first if it is wrong.`);

  const noMobile = lines.length === 0 ? 0 : (await q.query<{ n: number }>(
    `select count(*)::int as n from employees where id = any($1::int[]) and nullif(btrim(coalesce(mobile_number, '')), '') is null`, [lines.map(l => l.employeeId)])).rows[0]!.n;
  if (noMobile > 0) notes.push(`${noMobile} ${noMobile === 1 ? 'person has' : 'people have'} no mobile number, so their payslip cannot be sent on WhatsApp.`);
  const withExtras = lines.filter(l => (l.extras ?? []).length > 0);
  if (withExtras.length > 0) notes.push(`${withExtras.length} ${withExtras.length === 1 ? 'person has' : 'people have'} extra earnings (${round2(withExtras.reduce((s, l) => s + extrasTotal(l.extras ?? []), 0)).toFixed(2)} in all). They are shown on the payslip as added after net pay, and the net pay itself is not changed.`);
  const warned = lines.filter(l => l.warnings.length > 0).length;
  if (warned > 0) notes.push(`${warned} lines still carry a note on the sheet.`);
  const totals = runTotals(lines);
  return { canFinalise: problems.length === 0, problems, notes, people: lines.length, totalNet: totals.totalNet, month: draft.month, year: draft.year };
}

export async function finaliseCheck(q: Queryable, draftId: number): Promise<FinaliseCheck | null> {
  const data = await load(q, draftId, false);
  return data ? assess(q, data) : null;
}

export type FinaliseResult =
  | { ok: true; runId: number; people: number; month: number; year: number; totals: { totalGross: string; totalDeductions: string; totalNet: string } }
  | { ok: false; error: string; status: number };

/**
 * One transaction: lock the draft, check everything again, insert the run and its records, mark the draft finalised.
 * If anything is wrong nothing is written.
 */
export async function finaliseDraft(pool: PoolLike, input: { draftId: number; userId: number }): Promise<FinaliseResult> {
  return withTransaction<FinaliseResult>(pool, async q => {
    const data = await load(q, input.draftId, true);
    if (!data) throw new AbortTransaction<FinaliseResult>({ ok: false, error: 'Draft not found', status: 404 });
    const check = await assess(q, data);
    if (!check.canFinalise) throw new AbortTransaction<FinaliseResult>({ ok: false, error: check.problems.join(' '), status: 409 });

    const { draft, lines } = data;
    const facts = await q.query<{ id: number; designation: string | null; email: string | null; mobile_number: string | null; joining_date: string | null }>(
      `select id, designation, email, mobile_number, joining_date::text as joining_date from employees where id = any($1::int[])`, [lines.map(l => l.employeeId)]);
    const byId = new Map(facts.rows.map(f => [f.id, f]));
    const banks = await q.query<{ employee_id: number; account_number: string; ifsc: string }>(
      `select employee_id, account_number, ifsc from employee_bank_details where employee_id = any($1::int[])`, [lines.map(l => l.employeeId)]);
    const bankById = new Map(banks.rows.map(b => [b.employee_id, b]));
    const totals = runTotals(lines);

    const run = await q.query<{ id: number }>(
      `insert into payroll_runs (payroll_month, payroll_year, original_file_name, file_storage_path, uploaded_by, employee_count, total_gross, total_deductions, total_net, status)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'IMPORTED') returning id`,
      [draft.month, draft.year, `Payroll calculator - ${monthName(draft.month, draft.year)}`, `calculator/draft-${draft.id}`, input.userId, lines.length,
        totals.totalGross, totals.totalDeductions, totals.totalNet],
    );
    const runId = run.rows[0]!.id;

    for (const l of lines) {
      const f = byId.get(l.employeeId);
      const v = recordFromLine(l, { designation: f?.designation ?? null, email: f?.email ?? null, mobile: f?.mobile_number ?? null, joiningDate: f?.joining_date ?? null },
        draft.settings && 'esiCeiling' in draft.settings ? payslipCalcFor(l, draft.settings, { account: bankById.get(l.employeeId)?.account_number ?? null, ifsc: bankById.get(l.employeeId)?.ifsc ?? null }) : null);
      await q.query(
        `insert into payroll_records
           (payroll_run_id, employee_id, employee_code, employee_name, mobile_number, email, designation, branch, joining_date,
            basic, da, hra, other_earnings, gross_salary, pf_employee, pf_employer, esi_employee, esi_employer, pt, lop, other_deductions, net_salary, additional_components, payslip_calc)
         values ($1, null, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22::jsonb, $23::jsonb)`,
        [runId, v.employeeCode, v.employeeName, v.mobileNumber, v.email, v.designation, v.branch, v.joiningDate, v.basic, v.da, v.hra, v.otherEarnings,
          v.grossSalary, v.pfEmployee, v.pfEmployer, v.esiEmployee, v.esiEmployer, v.pt, v.lop, v.otherDeductions, v.netSalary, JSON.stringify(v.additionalComponents), v.payslipCalc ? JSON.stringify(v.payslipCalc) : null],
      );
    }
    await q.query(`update payroll_drafts set status = 'FINALISED', finalised_at = now(), finalised_run_id = $2 where id = $1`, [draft.id, runId]);
    await writeAudit(q, {
      actorType: 'USER', actorUserId: input.userId, action: 'PAYROLL_DRAFT_FINALISED', entityType: 'payroll_draft', entityId: String(draft.id),
      newValue: { runId, month: draft.month, year: draft.year, people: lines.length, totalNet: totals.totalNet },
    });
    return { ok: true, runId, people: lines.length, month: draft.month, year: draft.year, totals };
  });
}
