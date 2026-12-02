import { writeAudit } from '../attendance/auditStore';
import { withTransaction, type PoolLike, type Queryable } from '../attendance/db';
import { EXPECTED_BASE, forDays } from '../attendance/expectedSql';
import { calculateLine, daysPayableFor, lateLopDays, round2, type CalcSettings, type LineInputs } from './payrollCalc';

/**
 * Reads and writes for the payroll calculator. It only ever reads employees, leave and attendance;
 * it writes only its own four tables (settings, salary set-up, drafts and draft lines).
 */

// ── Rules ─────────────────────────────────────────────────────────────────────
const SETTINGS_COLUMNS: Record<keyof CalcSettings, string> = {
  basicPct: 'basic_pct', daPct: 'da_pct', hraPct: 'hra_pct', otherPct: 'other_pct', standardDays: 'standard_days',
  pfEmployeeRate: 'pf_employee_rate', pfEmployerRate: 'pf_employer_rate', pfCap: 'pf_cap',
  esiEmployeeRate: 'esi_employee_rate', esiEmployerRate: 'esi_employer_rate',
  ptSlab1Upper: 'pt_slab1_upper', ptSlab2Upper: 'pt_slab2_upper', ptSlab2Amount: 'pt_slab2_amount', ptAboveAmount: 'pt_above_amount',
  latesPerDeduction: 'lates_per_deduction', lateDeductionDays: 'late_deduction_days',
};
const SETTING_KEYS = Object.keys(SETTINGS_COLUMNS) as (keyof CalcSettings)[];

export async function loadSettings(q: Queryable): Promise<CalcSettings> {
  const select = SETTING_KEYS.map(k => `${SETTINGS_COLUMNS[k]}::float8 as "${k}"`).join(', ');
  const { rows } = await q.query<CalcSettings>(`select ${select} from payroll_calc_settings where id = 1`, []);
  if (!rows[0]) throw new Error('The payroll rules are missing: apply migration 13');
  return rows[0];
}

const PCT_KEYS: (keyof CalcSettings)[] = ['basicPct', 'daPct', 'hraPct', 'otherPct', 'pfEmployeeRate', 'pfEmployerRate', 'esiEmployeeRate', 'esiEmployerRate'];
const MONEY_KEYS: (keyof CalcSettings)[] = ['pfCap', 'ptSlab1Upper', 'ptSlab2Upper', 'ptSlab2Amount', 'ptAboveAmount'];

/** Check a rules update. Anything not sent keeps its current value. */
export function validateSettings(body: unknown, current: CalcSettings): { ok: true; value: CalcSettings } | { ok: false; error: string } {
  if (typeof body !== 'object' || body === null) return { ok: false, error: 'Send the rules to change' };
  const input = body as Record<string, unknown>;
  const next: CalcSettings = { ...current };
  for (const key of SETTING_KEYS) {
    if (!(key in input)) continue;
    const value = input[key];
    if (typeof value !== 'number' || !Number.isFinite(value)) return { ok: false, error: `${key} must be a number` };
    next[key] = value;
  }
  for (const key of PCT_KEYS) if (next[key] < 0 || next[key] > 1) return { ok: false, error: `${key} must be between 0 and 1 (for example 0.12 for 12%)` };
  for (const key of MONEY_KEYS) if (next[key] < 0 || next[key] > 10_000_000) return { ok: false, error: `${key} must be an amount of 0 or more` };
  if (Math.round((next.basicPct + next.daPct + next.hraPct + next.otherPct) * 10_000) !== 10_000) return { ok: false, error: 'Basic, DA, HRA and Other must add up to 100%' };
  if (!(next.standardDays > 0 && next.standardDays <= 31)) return { ok: false, error: 'Standard days must be between 1 and 31' };
  if (next.ptSlab2Upper < next.ptSlab1Upper) return { ok: false, error: 'The second PT limit must not be below the first' };
  if (!Number.isInteger(next.latesPerDeduction) || next.latesPerDeduction < 0 || next.latesPerDeduction > 31) return { ok: false, error: 'Lates per deduction must be a whole number from 0 to 31 (0 switches the late rule off)' };
  if (next.lateDeductionDays < 0 || next.lateDeductionDays > 31) return { ok: false, error: 'Days deducted for lates must be between 0 and 31' };
  return { ok: true, value: next };
}

export async function saveSettings(q: Queryable, value: CalcSettings, userId: number): Promise<void> {
  const sets = SETTING_KEYS.map((k, i) => `${SETTINGS_COLUMNS[k]} = $${i + 1}`).join(', ');
  await q.query(
    `update payroll_calc_settings set ${sets}, updated_at = now(), updated_by = $${SETTING_KEYS.length + 1} where id = 1`,
    [...SETTING_KEYS.map(k => value[k]), userId],
  );
}

// ── Salary set-up ────────────────────────────────────────────────────────────
export interface SalaryRow {
  employeeId: number; employeeCode: string; employeeName: string; branch: string | null; status: string;
  monthlyGross: number | null; pfApplicable: boolean | null; esiApplicable: boolean | null;
}

export async function listSalary(q: Queryable): Promise<SalaryRow[]> {
  const { rows } = await q.query<{
    id: number; employee_code: string; employee_name: string; branch: string | null; status: string;
    monthly_gross: number | null; pf_applicable: boolean | null; esi_applicable: boolean | null;
  }>(
    `select e.id, e.employee_code, e.employee_name, e.branch, e.status::text as status,
            s.monthly_gross::float8 as monthly_gross, s.pf_applicable, s.esi_applicable
       from employees e left join employee_salary_setup s on s.employee_id = e.id
      where e.status = 'ACTIVE' or s.employee_id is not null
      order by e.employee_name, e.id`,
    [],
  );
  return rows.map(r => ({
    employeeId: r.id, employeeCode: r.employee_code, employeeName: r.employee_name, branch: r.branch, status: r.status,
    monthlyGross: r.monthly_gross, pfApplicable: r.pf_applicable, esiApplicable: r.esi_applicable,
  }));
}

export interface SalaryInput { monthlyGross: number; pfApplicable: boolean; esiApplicable: boolean }

export function validateSalary(body: unknown): { ok: true; value: SalaryInput } | { ok: false; error: string } {
  if (typeof body !== 'object' || body === null) return { ok: false, error: 'Send the salary details' };
  const b = body as Record<string, unknown>;
  if (typeof b.monthlyGross !== 'number' || !Number.isFinite(b.monthlyGross) || b.monthlyGross < 0 || b.monthlyGross > 10_000_000) {
    return { ok: false, error: 'Monthly gross must be an amount of 0 or more' };
  }
  if (typeof b.pfApplicable !== 'boolean' || typeof b.esiApplicable !== 'boolean') return { ok: false, error: 'Say whether PF and ESI apply (yes or no)' };
  return { ok: true, value: { monthlyGross: round2(b.monthlyGross), pfApplicable: b.pfApplicable, esiApplicable: b.esiApplicable } };
}

export async function saveSalary(q: Queryable, employeeId: number, v: SalaryInput, userId: number): Promise<{ ok: true; old: SalaryInput | null } | { ok: false; error: string }> {
  const exists = await q.query(`select 1 from employees where id = $1`, [employeeId]);
  if (!exists.rows[0]) return { ok: false, error: 'Employee not found' };
  const before = await q.query<{ monthly_gross: number; pf_applicable: boolean; esi_applicable: boolean }>(
    `select monthly_gross::float8 as monthly_gross, pf_applicable, esi_applicable from employee_salary_setup where employee_id = $1`, [employeeId]);
  await q.query(
    `insert into employee_salary_setup (employee_id, monthly_gross, pf_applicable, esi_applicable, updated_by)
     values ($1, $2, $3, $4, $5)
     on conflict (employee_id) do update set monthly_gross = excluded.monthly_gross, pf_applicable = excluded.pf_applicable,
       esi_applicable = excluded.esi_applicable, updated_at = now(), updated_by = excluded.updated_by`,
    [employeeId, v.monthlyGross, v.pfApplicable, v.esiApplicable, userId],
  );
  const old = before.rows[0];
  return { ok: true, old: old ? { monthlyGross: old.monthly_gross, pfApplicable: old.pf_applicable, esiApplicable: old.esi_applicable } : null };
}

// ── The draft sheet ──────────────────────────────────────────────────────────
export interface ChainStep { step: number; title: string; detail: string }
export interface Skipped { employeeCode: string; employeeName: string; reason: string }

export interface DraftLine {
  id: number; employeeId: number; employeeCode: string; employeeName: string; branch: string | null;
  monthlyGross: number; daysPayable: number; workingDays: number; leaveLopDays: number; lateCount: number; lateLopDays: number; lopDays: number;
  pfApplicable: boolean; esiApplicable: boolean; otherDeductions: number;
  basic: number; da: number; hra: number; otherEarnings: number; gross: number;
  pfEmployee: number; pfEmployer: number; esiEmployee: number; esiEmployer: number; pt: number; lop: number; net: number;
  editedFields: string[]; warnings: string[];
}

export interface DraftHeader {
  id: number; payMonth: number; payYear: number; status: string; createdAt: string; finalisedAt: string | null; finalisedRunId: number | null;
  chainLog: ChainStep[]; skipped: Skipped[]; settings: CalcSettings;
}

export type DraftTotals = Record<'monthlyGross' | 'gross' | 'pfEmployee' | 'pfEmployer' | 'esiEmployee' | 'esiEmployer' | 'pt' | 'lop' | 'otherDeductions' | 'net', number> & { people: number };

export function totalsOf(lines: DraftLine[]): DraftTotals {
  const sum = (pick: (l: DraftLine) => number) => round2(lines.reduce((s, l) => s + pick(l), 0));
  return {
    people: lines.length, monthlyGross: sum(l => l.monthlyGross), gross: sum(l => l.gross), pfEmployee: sum(l => l.pfEmployee),
    pfEmployer: sum(l => l.pfEmployer), esiEmployee: sum(l => l.esiEmployee), esiEmployer: sum(l => l.esiEmployer),
    pt: sum(l => l.pt), lop: sum(l => l.lop), otherDeductions: sum(l => l.otherDeductions), net: sum(l => l.net),
  };
}

const monthEnd = (year: number, month: number): string =>
  `${year}-${String(month).padStart(2, '0')}-${String(new Date(Date.UTC(year, month, 0)).getUTCDate()).padStart(2, '0')}`;
const monthStart = (year: number, month: number): string => `${year}-${String(month).padStart(2, '0')}-01`;
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export const monthName = (month: number, year: number): string => `${MONTH_NAMES[month - 1] ?? month} ${year}`;

export function validateMonth(month: unknown, year: unknown): { ok: true; month: number; year: number } | { ok: false; error: string } {
  if (!Number.isInteger(month) || !Number.isInteger(year) || (month as number) < 1 || (month as number) > 12 || (year as number) < 2000 || (year as number) > 2200) {
    return { ok: false, error: 'Choose a month and a year' };
  }
  return { ok: true, month: month as number, year: year as number };
}

interface EmployeeFact {
  id: number; employee_code: string; employee_name: string; branch: string | null; joining_date: string | null;
  monthly_gross: number; pf_applicable: boolean; esi_applicable: boolean;
}

/** Working days in the month for each person, from the same calendar rules as the dashboard (leave not considered). */
async function workingDaysByEmployee(q: Queryable, from: string, to: string): Promise<Map<number, number>> {
  const { rows } = await q.query<{ employee_id: number; n: number }>(
    `with days as (select g::date as d, extract(dow from g)::smallint as wd from generate_series($1::date, $2::date, interval '1 day') g)
     select a.employee_id, count(distinct days.d)::int as n
       from days
       join attendance_employees ae on true
       join employees e on e.id = ae.employee_id
       join employee_campus_assignments a on a.employee_id = ae.employee_id
       join campuses c on c.id = a.campus_id and c.is_active
      where ${forDays(EXPECTED_BASE, 'days.d', 'days.wd')}
      group by a.employee_id`,
    [from, to],
  );
  return new Map(rows.map(r => [r.employee_id, r.n]));
}

export type GenerateResult = { ok: true; draftId: number } | { ok: false; error: string };

/**
 * The chain: rules → people → working days → unpaid leave → lates → pay → checks. Each step writes one line
 * of the log shown on the dashboard. A new draft replaces the month's open draft; a finalised month is refused.
 */
export async function generateDraft(pool: PoolLike, input: { month: number; year: number; userId: number }): Promise<GenerateResult> {
  const { month, year, userId } = input;
  const from = monthStart(year, month);
  const to = monthEnd(year, month);

  return withTransaction(pool, async (q): Promise<GenerateResult> => {
    const done = await q.query(`select 1 from payroll_drafts where pay_month = $1 and pay_year = $2 and status = 'FINALISED' limit 1`, [month, year]);
    if (done.rows[0]) return { ok: false, error: `${monthName(month, year)} has already been finalised. A finalised month is never recalculated.` };

    const log: ChainStep[] = [];
    const add = (title: string, detail: string) => { log.push({ step: log.length + 1, title, detail }); };

    const settings = await loadSettings(q);
    add('Read the payroll rules', `Basic ${settings.basicPct * 100}%, DA ${settings.daPct * 100}%, HRA ${settings.hraPct * 100}%, other ${settings.otherPct * 100}%; ${settings.standardDays} standard days; PF ${settings.pfEmployeeRate * 100}% capped at ${settings.pfCap}; ESI ${settings.esiEmployeeRate * 100}% + ${settings.esiEmployerRate * 100}%.`);

    const people = await q.query<EmployeeFact>(
      `select e.id, e.employee_code, e.employee_name, e.branch, e.joining_date::text as joining_date,
              s.monthly_gross::float8 as monthly_gross, s.pf_applicable, s.esi_applicable
         from employees e join employee_salary_setup s on s.employee_id = e.id
        where e.status = 'ACTIVE' order by e.employee_name, e.id`, [],
    );
    const unset = await q.query<{ employee_code: string; employee_name: string }>(
      `select e.employee_code, e.employee_name from employees e
        where e.status = 'ACTIVE' and not exists (select 1 from employee_salary_setup s where s.employee_id = e.id) order by e.employee_name`, [],
    );
    const skipped: Skipped[] = unset.rows.map(r => ({ employeeCode: r.employee_code, employeeName: r.employee_name, reason: 'No salary set-up yet' }));

    const included: { fact: EmployeeFact; daysPayable: number }[] = [];
    for (const fact of people.rows) {
      const days = daysPayableFor(fact.joining_date, year, month, settings.standardDays);
      if (days === null) skipped.push({ employeeCode: fact.employee_code, employeeName: fact.employee_name, reason: 'Joins after this month' });
      else included.push({ fact, daysPayable: days });
    }
    add('Find who is paid', `${included.length} active people with a salary set-up${skipped.length ? `; ${skipped.length} left out (see the list below the sheet)` : ''}.`);

    const working = await workingDaysByEmployee(q, from, to);
    const fallback = Math.max(0, ...working.values());
    const noCalendar = included.filter(i => !working.has(i.fact.id)).length;
    add('Count working days', `From the school calendar: ${fallback} working days at most this month${noCalendar ? `. ${noCalendar} people have no campus or attendance set-up, so ${fallback} was used for them (flagged on the sheet)` : ''}.`);

    const lop = await q.query<{ employee_id: number; d: number }>(
      `select employee_id, sum(lop_days)::float8 as d from leave_requests
        where status = 'APPROVED' and start_date between $1::date and $2::date group by employee_id`, [from, to],
    );
    const lopBy = new Map(lop.rows.map(r => [r.employee_id, r.d]));
    add('Add up unpaid leave', `${[...lopBy.values()].filter(v => v > 0).length} people have approved unpaid leave (${round2([...lopBy.values()].reduce((s, v) => s + v, 0))} days in all). Only approved leave counts; a day with no check-in is never deducted.`);

    const lates = await q.query<{ employee_id: number; n: number }>(
      `select employee_id, count(*)::int as n from attendance_events
        where event_type = 'IN' and punctuality = 'LATE' and is_valid and review_status <> 'REJECTED'
          and work_date between $1::date and $2::date group by employee_id`, [from, to],
    );
    const latesBy = new Map(lates.rows.map(r => [r.employee_id, r.n]));
    add('Apply the late rule', settings.latesPerDeduction > 0 && settings.lateDeductionDays > 0
      ? `Every ${settings.latesPerDeduction} valid lates cost ${settings.lateDeductionDays} day. ${[...latesBy.entries()].filter(([, n]) => lateLopDays(n, settings) > 0).length} people are affected.`
      : 'The late rule is switched off in the settings.');

    const lines = included.map(({ fact, daysPayable }) => {
      const workingDays = working.get(fact.id) ?? fallback;
      const leaveLop = round2(lopBy.get(fact.id) ?? 0);
      const lateCount = latesBy.get(fact.id) ?? 0;
      const lateLop = lateLopDays(lateCount, settings);
      const inputs: LineInputs = {
        monthlyGross: fact.monthly_gross, daysPayable, workingDays, lopDays: round2(leaveLop + lateLop),
        pfApplicable: fact.pf_applicable, esiApplicable: fact.esi_applicable, otherDeductions: 0,
      };
      const amounts = calculateLine(inputs, settings);
      const warnings = [...amounts.warnings];
      if (!working.has(fact.id)) warnings.push('No campus or attendance set-up: working days are an assumption');
      if (daysPayable !== settings.standardDays) warnings.push(`Joined this month: ${daysPayable} days payable`);
      return { fact, inputs, amounts, leaveLop, lateCount, lateLop, warnings };
    });
    const totals = round2(lines.reduce((s, l) => s + l.amounts.net, 0));
    add('Work out pay, PF, ESI, PT and net', `${lines.length} people worked out. Total net pay ${totals.toFixed(2)}.`);

    const warned = lines.filter(l => l.warnings.length > 0).length;
    add('Check the results', warned ? `${warned} lines have a note; open them to review.` : 'No problems found.');

    // Replace this month's open draft.
    await q.query(`delete from payroll_drafts where pay_month = $1 and pay_year = $2 and status = 'DRAFT'`, [month, year]);
    const header = await q.query<{ id: number }>(
      `insert into payroll_drafts (pay_month, pay_year, settings_snapshot, chain_log, skipped, created_by)
       values ($1, $2, $3::jsonb, $4::jsonb, $5::jsonb, $6) returning id`,
      [month, year, JSON.stringify(settings), JSON.stringify(log), JSON.stringify(skipped), userId],
    );
    const draftId = header.rows[0]!.id;
    for (const l of lines) {
      await q.query(
        `insert into payroll_draft_lines
           (draft_id, employee_id, employee_code, employee_name, branch, monthly_gross, days_payable, working_days,
            leave_lop_days, late_count, late_lop_days, lop_days, pf_applicable, esi_applicable, other_deductions,
            basic, da, hra, other_earnings, gross, pf_employee, pf_employer, esi_employee, esi_employer, pt, lop, net, warnings)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28)`,
        [
          draftId, l.fact.id, l.fact.employee_code, l.fact.employee_name, l.fact.branch, l.fact.monthly_gross, l.inputs.daysPayable, l.inputs.workingDays,
          l.leaveLop, l.lateCount, l.lateLop, l.inputs.lopDays, l.inputs.pfApplicable, l.inputs.esiApplicable, 0,
          l.amounts.basic, l.amounts.da, l.amounts.hra, l.amounts.otherEarnings, l.amounts.gross, l.amounts.pfEmployee, l.amounts.pfEmployer,
          l.amounts.esiEmployee, l.amounts.esiEmployer, l.amounts.pt, l.amounts.lop, l.amounts.net, l.warnings,
        ],
      );
    }
    await writeAudit(q, {
      actorType: 'USER', actorUserId: userId, action: 'PAYROLL_DRAFT_GENERATED', entityType: 'payroll_draft', entityId: String(draftId),
      newValue: { month, year, people: lines.length, skipped: skipped.length },
    });
    return { ok: true, draftId };
  });
}

const LINE_SELECT = `id, employee_id, employee_code, employee_name, branch, monthly_gross::float8 as monthly_gross, days_payable::float8 as days_payable,
  working_days, leave_lop_days::float8 as leave_lop_days, late_count, late_lop_days::float8 as late_lop_days, lop_days::float8 as lop_days,
  pf_applicable, esi_applicable, other_deductions::float8 as other_deductions, basic::float8 as basic, da::float8 as da, hra::float8 as hra,
  other_earnings::float8 as other_earnings, gross::float8 as gross, pf_employee::float8 as pf_employee, pf_employer::float8 as pf_employer,
  esi_employee::float8 as esi_employee, esi_employer::float8 as esi_employer, pt::float8 as pt, lop::float8 as lop, net::float8 as net,
  edited_fields, warnings`;

type LineRow = {
  id: number; employee_id: number; employee_code: string; employee_name: string; branch: string | null; monthly_gross: number; days_payable: number;
  working_days: number; leave_lop_days: number; late_count: number; late_lop_days: number; lop_days: number; pf_applicable: boolean; esi_applicable: boolean;
  other_deductions: number; basic: number; da: number; hra: number; other_earnings: number; gross: number; pf_employee: number; pf_employer: number;
  esi_employee: number; esi_employer: number; pt: number; lop: number; net: number; edited_fields: string[]; warnings: string[];
};

const toLine = (r: LineRow): DraftLine => ({
  id: r.id, employeeId: r.employee_id, employeeCode: r.employee_code, employeeName: r.employee_name, branch: r.branch,
  monthlyGross: r.monthly_gross, daysPayable: r.days_payable, workingDays: r.working_days, leaveLopDays: r.leave_lop_days, lateCount: r.late_count,
  lateLopDays: r.late_lop_days, lopDays: r.lop_days, pfApplicable: r.pf_applicable, esiApplicable: r.esi_applicable, otherDeductions: r.other_deductions,
  basic: r.basic, da: r.da, hra: r.hra, otherEarnings: r.other_earnings, gross: r.gross, pfEmployee: r.pf_employee, pfEmployer: r.pf_employer,
  esiEmployee: r.esi_employee, esiEmployer: r.esi_employer, pt: r.pt, lop: r.lop, net: r.net, editedFields: r.edited_fields, warnings: r.warnings,
});

type HeaderRow = {
  id: number; pay_month: number; pay_year: number; status: string; created_at: string; finalised_at: string | null; finalised_run_id: number | null;
  chain_log: ChainStep[]; skipped: Skipped[]; settings_snapshot: CalcSettings;
};
const toHeader = (r: HeaderRow): DraftHeader => ({
  id: r.id, payMonth: r.pay_month, payYear: r.pay_year, status: r.status, createdAt: r.created_at, finalisedAt: r.finalised_at,
  finalisedRunId: r.finalised_run_id, chainLog: r.chain_log, skipped: r.skipped, settings: r.settings_snapshot,
});
const HEADER_SELECT = `id, pay_month, pay_year, status, to_char(created_at at time zone 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI') as created_at,
  to_char(finalised_at at time zone 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI') as finalised_at, finalised_run_id, chain_log, skipped, settings_snapshot`;

export interface DraftView { draft: DraftHeader; lines: DraftLine[]; totals: DraftTotals }

export async function getDraft(q: Queryable, draftId: number): Promise<DraftView | null> {
  const head = await q.query<HeaderRow>(`select ${HEADER_SELECT} from payroll_drafts where id = $1`, [draftId]);
  if (!head.rows[0]) return null;
  const lines = await q.query<LineRow>(`select ${LINE_SELECT} from payroll_draft_lines where draft_id = $1 order by employee_name, id`, [draftId]);
  const mapped = lines.rows.map(toLine);
  return { draft: toHeader(head.rows[0]), lines: mapped, totals: totalsOf(mapped) };
}

/** The drafts, newest first, for the month picker. */
export async function listDrafts(q: Queryable): Promise<{ id: number; payMonth: number; payYear: number; status: string; createdAt: string }[]> {
  const { rows } = await q.query<{ id: number; pay_month: number; pay_year: number; status: string; created_at: string }>(
    `select id, pay_month, pay_year, status, to_char(created_at at time zone 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI') as created_at
       from payroll_drafts where status <> 'DISCARDED' order by pay_year desc, pay_month desc, id desc limit 36`, [],
  );
  return rows.map(r => ({ id: r.id, payMonth: r.pay_month, payYear: r.pay_year, status: r.status, createdAt: r.created_at }));
}

// ── Corrections ──────────────────────────────────────────────────────────────
export interface LinePatch {
  monthlyGross?: number; daysPayable?: number; workingDays?: number; lopDays?: number;
  pfApplicable?: boolean; esiApplicable?: boolean; otherDeductions?: number;
}
const PATCH_FIELDS: Record<keyof LinePatch, 'number' | 'boolean'> = {
  monthlyGross: 'number', daysPayable: 'number', workingDays: 'number', lopDays: 'number',
  pfApplicable: 'boolean', esiApplicable: 'boolean', otherDeductions: 'number',
};

export function validatePatch(body: unknown): { ok: true; value: LinePatch; reason: string | null } | { ok: false; error: string } {
  if (typeof body !== 'object' || body === null) return { ok: false, error: 'Send the corrections' };
  const b = body as Record<string, unknown>;
  const value: LinePatch = {};
  for (const [key, kind] of Object.entries(PATCH_FIELDS) as [keyof LinePatch, 'number' | 'boolean'][]) {
    if (!(key in b)) continue;
    const v = b[key];
    if (kind === 'boolean') {
      if (typeof v !== 'boolean') return { ok: false, error: `${key} must be yes or no` };
      (value as Record<string, unknown>)[key] = v;
    } else {
      if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 10_000_000) return { ok: false, error: `${key} must be a number of 0 or more` };
      (value as Record<string, unknown>)[key] = v;
    }
  }
  if (value.daysPayable !== undefined && value.daysPayable > 31) return { ok: false, error: 'Days payable cannot be more than 31' };
  if (value.workingDays !== undefined && (!Number.isInteger(value.workingDays) || value.workingDays > 31)) return { ok: false, error: 'Working days must be a whole number up to 31' };
  if (value.lopDays !== undefined && value.lopDays > 31) return { ok: false, error: 'LOP days cannot be more than 31' };
  if (Object.keys(value).length === 0) return { ok: false, error: 'Nothing to change' };
  const reason = typeof b.reason === 'string' && b.reason.trim() ? b.reason.trim().slice(0, 300) : null;
  return { ok: true, value, reason };
}

export type UpdateResult = { ok: true; line: DraftLine; totals: DraftTotals } | { ok: false; error: string; status: number };

/** Correct a line's inputs. The amounts are always worked out again from the inputs, so a sheet can never disagree with itself. */
export async function updateLine(pool: PoolLike, lineId: number, patch: LinePatch, reason: string | null, userId: number): Promise<UpdateResult> {
  return withTransaction(pool, async (q): Promise<UpdateResult> => {
    const found = await q.query<LineRow & { draft_id: number }>(
      `select ${LINE_SELECT}, draft_id from payroll_draft_lines where id = $1 for update`, [lineId],
    );
    const row = found.rows[0];
    if (!row) return { ok: false, error: 'Line not found', status: 404 };
    const head = await q.query<{ status: string; snapshot: CalcSettings }>(
      `select status, settings_snapshot as snapshot from payroll_drafts where id = $1`, [row.draft_id],
    );
    if (head.rows[0]?.status !== 'DRAFT') return { ok: false, error: 'This sheet is no longer a draft, so it cannot be edited', status: 409 };
    const snapshot = head.rows[0].snapshot;

    const before = toLine(row);
    const inputs: LineInputs = {
      monthlyGross: patch.monthlyGross ?? before.monthlyGross, daysPayable: patch.daysPayable ?? before.daysPayable,
      workingDays: patch.workingDays ?? before.workingDays, lopDays: patch.lopDays ?? before.lopDays,
      pfApplicable: patch.pfApplicable ?? before.pfApplicable, esiApplicable: patch.esiApplicable ?? before.esiApplicable,
      otherDeductions: patch.otherDeductions ?? before.otherDeductions,
    };
    const a = calculateLine(inputs, snapshot);
    const changed = (Object.keys(patch) as (keyof LinePatch)[]).filter(k => patch[k] !== before[k]);
    const edited = [...new Set([...before.editedFields, ...changed])];
    const warnings = [...a.warnings, ...before.warnings.filter(w => w.startsWith('No campus') || w.startsWith('Joined this month'))];

    await q.query(
      `update payroll_draft_lines set monthly_gross = $2, days_payable = $3, working_days = $4, lop_days = $5, pf_applicable = $6, esi_applicable = $7,
         other_deductions = $8, basic = $9, da = $10, hra = $11, other_earnings = $12, gross = $13, pf_employee = $14, pf_employer = $15,
         esi_employee = $16, esi_employer = $17, pt = $18, lop = $19, net = $20, edited_fields = $21, warnings = $22, updated_at = now()
       where id = $1`,
      [lineId, inputs.monthlyGross, inputs.daysPayable, inputs.workingDays, inputs.lopDays, inputs.pfApplicable, inputs.esiApplicable,
        inputs.otherDeductions, a.basic, a.da, a.hra, a.otherEarnings, a.gross, a.pfEmployee, a.pfEmployer, a.esiEmployee, a.esiEmployer,
        a.pt, a.lop, a.net, edited, warnings],
    );
    const old: Record<string, unknown> = {}; const next: Record<string, unknown> = {};
    for (const k of changed) { old[k] = before[k]; next[k] = patch[k]; }
    old.net = before.net; next.net = a.net;
    await writeAudit(q, {
      actorType: 'USER', actorUserId: userId, action: 'PAYROLL_DRAFT_LINE_EDITED', entityType: 'payroll_draft_line', entityId: String(lineId),
      oldValue: old, newValue: next, reason,
    });
    const view = await getDraft(q, row.draft_id);
    const line = view!.lines.find(l => l.id === lineId)!;
    return { ok: true, line, totals: view!.totals };
  });
}

export async function discardDraft(q: Queryable, draftId: number, userId: number): Promise<{ ok: true } | { ok: false; error: string; status: number }> {
  const found = await q.query<{ status: string }>(`select status from payroll_drafts where id = $1 for update`, [draftId]);
  if (!found.rows[0]) return { ok: false, error: 'Draft not found', status: 404 };
  if (found.rows[0].status !== 'DRAFT') return { ok: false, error: 'Only an open draft can be discarded', status: 409 };
  await q.query(`update payroll_drafts set status = 'DISCARDED' where id = $1`, [draftId]);
  await writeAudit(q, { actorType: 'USER', actorUserId: userId, action: 'PAYROLL_DRAFT_DISCARDED', entityType: 'payroll_draft', entityId: String(draftId) });
  return { ok: true };
}
