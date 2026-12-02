import type { Queryable } from './db';

/**
 * The people in the most recent payroll run, offered to the Add employee screen so the Director does not have
 * to retype them. This only READS payroll: nothing here changes a payroll record, an employee or a payslip.
 */

export interface PayrollPerson {
  employeeCode: string;
  employeeName: string;
  designation: string | null;
  branch: string | null;
  mobileNumber: string | null;
  /** The code is already in the employee list, so adding again would be refused. */
  alreadyAdded: boolean;
  /** The active campus whose name equals the payroll branch name, when exactly one does. */
  suggestedCampusId: number | null;
}

export interface PayrollPeopleResult {
  run: { id: number; month: number; year: number } | null;
  people: PayrollPerson[];
}

/** Compare names ignoring case, extra spaces and punctuation, so "Main  Campus." equals "main campus". */
export function normaliseName(value: string | null | undefined): string {
  return (value ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

/** The one active campus matching the branch name, or null if none or more than one matches. */
export function suggestCampus(branch: string | null, campuses: { id: number; name: string }[]): number | null {
  const wanted = normaliseName(branch);
  if (!wanted) return null;
  const matches = campuses.filter(c => normaliseName(c.name) === wanted);
  return matches.length === 1 ? matches[0]!.id : null;
}

interface RecordRow {
  employee_code: string; employee_name: string; designation: string | null; branch: string | null; mobile_number: string | null;
}

export async function listPayrollPeople(db: Queryable): Promise<PayrollPeopleResult> {
  const runs = await db.query<{ id: number; payroll_month: number; payroll_year: number }>(
    `select id, payroll_month, payroll_year from payroll_runs
      where status <> 'CANCELLED'
      order by payroll_year desc, payroll_month desc, id desc limit 1`,
    [],
  );
  const run = runs.rows[0];
  if (!run) return { run: null, people: [] };

  const records = await db.query<RecordRow>(
    `select distinct on (btrim(employee_code))
            btrim(employee_code) as employee_code, btrim(employee_name) as employee_name,
            nullif(btrim(designation), '') as designation, nullif(btrim(branch), '') as branch,
            nullif(btrim(mobile_number), '') as mobile_number
       from payroll_records
      where payroll_run_id = $1 and btrim(employee_code) <> ''
      order by btrim(employee_code), id`,
    [run.id],
  );
  const codes = records.rows.map(r => r.employee_code);
  const existing = codes.length === 0 ? { rows: [] as { employee_code: string }[] } : await db.query<{ employee_code: string }>(
    `select employee_code from employees where employee_code = any($1::text[])`, [codes],
  );
  const taken = new Set(existing.rows.map(r => r.employee_code));
  const campuses = await db.query<{ id: number; name: string }>(`select id, name from campuses where is_active order by id`, []);

  const people = records.rows
    .map(r => ({
      employeeCode: r.employee_code, employeeName: r.employee_name, designation: r.designation, branch: r.branch,
      mobileNumber: r.mobile_number, alreadyAdded: taken.has(r.employee_code),
      suggestedCampusId: suggestCampus(r.branch, campuses.rows),
    }))
    .sort((a, b) => a.employeeName.localeCompare(b.employeeName, undefined, { sensitivity: 'base' }));
  return { run: { id: run.id, month: run.payroll_month, year: run.payroll_year }, people };
}
