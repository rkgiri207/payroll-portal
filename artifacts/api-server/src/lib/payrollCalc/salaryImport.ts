import * as XLSX from 'xlsx';
import type { Queryable } from '../attendance/db';
import { istParts } from '../attendance/time';
import { round2 } from './payrollCalc';
import { setCurrentGross } from './salaryHistory';

/**
 * Reads salary set-up from an Excel sheet laid out like the payroll workbook: a header row with
 * "Employee ID", "Monthly Gross", "PF Applicable (Y/N)" and "ESI Applicable (Y/N)". Other columns
 * (names, formulas, bank details) are ignored and never read into the result.
 */

export const MAX_IMPORT_BYTES = 5_000_000;
export const MAX_IMPORT_ROWS = 2000;

export interface ImportedRow { row: number; code: string; monthlyGross: number | null; pf: boolean | null; esi: boolean | null }
export type ParseOutcome = { ok: true; rows: ImportedRow[]; sheet: string } | { ok: false; error: string };

const clean = (value: unknown): string => String(value ?? '').trim().toLowerCase().replace(/\s+/g, ' ');

/** "Y", "yes", "true", "1" mean yes; "N", "no", "false", "0" mean no; anything else is unknown. */
export function yesNo(value: unknown): boolean | null {
  const v = clean(value);
  if (['y', 'yes', 'true', '1'].includes(v)) return true;
  if (['n', 'no', 'false', '0'].includes(v)) return false;
  return null;
}

/** A money cell: a number, or text like "20,000" or "₹ 20000". Anything else is null. */
export function moneyValue(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const text = String(value ?? '').replace(/[₹,\s]/g, '').replace(/^rs\.?/i, '');
  if (!/^\d+(\.\d+)?$/.test(text)) return null;
  return Number(text);
}

export function parseSalaryWorkbook(buffer: Buffer): ParseOutcome {
  if (buffer.length === 0) return { ok: false, error: 'The file is empty' };
  if (buffer.length > MAX_IMPORT_BYTES) return { ok: false, error: 'The file is too large' };
  let workbook: XLSX.WorkBook;
  try { workbook = XLSX.read(buffer, { type: 'buffer' }); } catch { return { ok: false, error: 'That does not look like an Excel file' }; }

  for (const name of workbook.SheetNames) {
    const sheet = workbook.Sheets[name];
    if (!sheet) continue;
    const grid = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, raw: true, defval: null });
    const headerIndex = grid.findIndex(r => r.some(c => clean(c) === 'employee id') && r.some(c => clean(c) === 'monthly gross'));
    if (headerIndex < 0) continue;
    const header = grid[headerIndex]!.map(clean);
    const col = (test: (h: string) => boolean) => header.findIndex(test);
    const idCol = col(h => h === 'employee id');
    const grossCol = col(h => h === 'monthly gross');
    const pfCol = col(h => h.startsWith('pf applicable'));
    const esiCol = col(h => h.startsWith('esi applicable'));
    if (pfCol < 0 || esiCol < 0) return { ok: false, error: 'The sheet needs "PF Applicable (Y/N)" and "ESI Applicable (Y/N)" columns too' };

    const rows: ImportedRow[] = [];
    for (let i = headerIndex + 1; i < grid.length; i += 1) {
      const r = grid[i]!;
      const code = String(r[idCol] ?? '').trim();
      if (!code) continue;
      rows.push({ row: i + 1, code, monthlyGross: moneyValue(r[grossCol]), pf: yesNo(r[pfCol]), esi: yesNo(r[esiCol]) });
      if (rows.length > MAX_IMPORT_ROWS) return { ok: false, error: `Too many rows (the limit is ${MAX_IMPORT_ROWS})` };
    }
    if (rows.length === 0) return { ok: false, error: 'No employee rows were found under the header' };
    return { ok: true, rows, sheet: name };
  }
  return { ok: false, error: 'No sheet has "Employee ID" and "Monthly Gross" columns' };
}

export type RowStatus = 'READY' | 'UNKNOWN_CODE' | 'INACTIVE' | 'BAD_GROSS' | 'BAD_FLAG' | 'DUPLICATE';
export interface MatchedRow extends ImportedRow { status: RowStatus; employeeId: number | null; employeeName: string | null; problem: string | null }

const PROBLEMS: Record<Exclude<RowStatus, 'READY'>, string> = {
  UNKNOWN_CODE: 'No employee has this code in the app yet',
  INACTIVE: 'This employee is inactive',
  BAD_GROSS: 'Monthly gross is missing or not a valid amount',
  BAD_FLAG: 'PF and ESI must each be Y or N',
  DUPLICATE: 'This code appears more than once in the file',
};

/** Match each row to an employee by code. Nothing is written. */
export async function matchRows(q: Queryable, rows: ImportedRow[]): Promise<MatchedRow[]> {
  const codes = [...new Set(rows.map(r => r.code))];
  const found = codes.length === 0 ? { rows: [] } : await q.query<{ id: number; employee_code: string; employee_name: string; status: string }>(
    `select id, employee_code, employee_name, status::text as status from employees where employee_code = any($1::text[])`, [codes],
  );
  const byCode = new Map(found.rows.map(e => [e.employee_code, e]));
  const seen = new Set<string>();
  return rows.map(r => {
    const e = byCode.get(r.code);
    let status: RowStatus = 'READY';
    if (seen.has(r.code)) status = 'DUPLICATE';
    else if (!e) status = 'UNKNOWN_CODE';
    else if (e.status !== 'ACTIVE') status = 'INACTIVE';
    else if (r.monthlyGross === null || r.monthlyGross > 10_000_000) status = 'BAD_GROSS';
    else if (r.pf === null || r.esi === null) status = 'BAD_FLAG';
    seen.add(r.code);
    return { ...r, status, employeeId: e?.id ?? null, employeeName: e?.employee_name ?? null, problem: status === 'READY' ? null : PROBLEMS[status] };
  });
}

/** Save the READY rows. Returns how many were saved and how many were left out. */
export async function commitRows(q: Queryable, matched: MatchedRow[], userId: number): Promise<{ saved: number; skipped: number }> {
  let saved = 0;
  for (const r of matched) {
    if (r.status !== 'READY' || r.employeeId === null) continue;
    await q.query(
      `insert into employee_salary_setup (employee_id, monthly_gross, pf_applicable, esi_applicable, updated_by)
       values ($1, $2, $3, $4, $5)
       on conflict (employee_id) do update set monthly_gross = excluded.monthly_gross, pf_applicable = excluded.pf_applicable,
         esi_applicable = excluded.esi_applicable, updated_at = now(), updated_by = excluded.updated_by`,
      [r.employeeId, round2(r.monthlyGross!), r.pf, r.esi, userId],
    );
    await setCurrentGross(q, r.employeeId, round2(r.monthlyGross!), istParts(new Date()).workDate);
    saved += 1;
  }
  return { saved, skipped: matched.length - saved };
}
