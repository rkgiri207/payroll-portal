import * as XLSX from 'xlsx';
import type { Queryable } from '../attendance/db';
import { cleanAccount, cleanIfsc, ifscProblemText, maskAccount, matchName } from './cbx';

/**
 * Bank details from an Excel sheet. The sheet needs a header row with an Employee ID, an Account Number and an IFSC
 * column (an Employee Name column is optional and is only used to catch a mistyped code). People are matched by
 * Employee ID. Nothing here logs or returns a full account number: previews carry the last four digits only.
 */

export const MAX_BANK_XLSX_BYTES = 5_000_000;
const MAX_ROWS = 2000;

export interface BankSheetRow { row: number; code: string; account: string | null; ifsc: string | null; sheetName: string | null; problems: string[] }
export type BankParse = { ok: true; rows: BankSheetRow[]; sheet: string } | { ok: false; error: string };

const clean = (value: unknown): string => String(value ?? '').toLowerCase().replace(/[. ]/g, ' ').replace(/\s+/g, ' ').trim();

const ID_HEADERS = new Set(['employee id', 'employee code', 'emp id', 'emp code', 'employee no', 'employee number', 'staff id', 'staff code']);
const NAME_HEADERS = new Set(['employee name', 'name', 'beneficiary name', 'staff name']);
const isAccountHeader = (h: string): boolean => h.includes('account') || h.includes('a/c') || /(^| )acc( |$)/.test(h);
const isIfscHeader = (h: string): boolean => h.includes('ifsc');

const EXCEL_DAMAGE = 'Excel has changed this account number so it can no longer be read exactly (for example 5.01E+13). Format the column as Text, type the number again, and import again.';

/** One account cell: text kept as typed, or a whole number that Excel kept exactly. Anything Excel mangled is refused. */
export function accountFromCell(value: unknown): { account: string | null; problem: string | null } {
  if (value === null || value === undefined || String(value).trim() === '') return { account: null, problem: 'The account number is missing.' };
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value >= 1e15 || value < 0) return { account: null, problem: EXCEL_DAMAGE };
    const account = cleanAccount(String(value));
    return account ? { account, problem: null } : { account: null, problem: 'The account number must be 5 to 20 digits.' };
  }
  const text = String(value).trim();
  if (/^[0-9.]+e[+-]?[0-9]+$/i.test(text.replace(/\s/g, ''))) return { account: null, problem: EXCEL_DAMAGE };
  const account = cleanAccount(text);
  return account ? { account, problem: null } : { account: null, problem: 'The account number must be 5 to 20 digits.' };
}

export function parseBankWorkbook(buffer: Buffer): BankParse {
  if (buffer.length === 0) return { ok: false, error: 'The file is empty' };
  if (buffer.length > MAX_BANK_XLSX_BYTES) return { ok: false, error: 'The file is too large' };
  let workbook: XLSX.WorkBook;
  try { workbook = XLSX.read(buffer, { type: 'buffer' }); } catch { return { ok: false, error: 'That does not look like an Excel file' }; }

  for (const name of workbook.SheetNames) {
    const sheet = workbook.Sheets[name];
    if (!sheet) continue;
    const grid = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, raw: true, defval: null });
    const headerIndex = grid.slice(0, 30).findIndex(r => {
      const h = r.map(clean);
      return h.some(x => ID_HEADERS.has(x)) && h.some(isAccountHeader) && h.some(isIfscHeader);
    });
    if (headerIndex < 0) continue;
    const header = grid[headerIndex]!.map(clean);
    const idCol = header.findIndex(h => ID_HEADERS.has(h));
    const accountCol = header.findIndex(isAccountHeader);
    const ifscCol = header.findIndex(isIfscHeader);
    const nameCol = header.findIndex(h => NAME_HEADERS.has(h));

    const rows: BankSheetRow[] = [];
    for (let i = headerIndex + 1; i < grid.length; i += 1) {
      const r = grid[i]!;
      const code = String(r[idCol] ?? '').trim();
      const blank = !code && [accountCol, ifscCol].every(c => r[c] === null || String(r[c]).trim() === '');
      if (blank) continue;
      const problems: string[] = [];
      if (!code) problems.push('The Employee ID is missing.');
      const acc = accountFromCell(r[accountCol]);
      if (acc.problem) problems.push(acc.problem);
      const rawIfsc = r[ifscCol];
      const ifsc = cleanIfsc(rawIfsc);
      if (!ifsc) problems.push(String(rawIfsc ?? '').trim() === '' ? 'The IFSC code is missing.' : ifscProblemText(rawIfsc));
      rows.push({
        row: i + 1, code, account: acc.account, ifsc, problems,
        sheetName: nameCol >= 0 && String(r[nameCol] ?? '').trim() ? String(r[nameCol]).trim() : null,
      });
      if (rows.length > MAX_ROWS) return { ok: false, error: `Too many rows (the limit is ${MAX_ROWS})` };
    }
    if (rows.length === 0) return { ok: false, error: 'No rows were found under the header' };
    return { ok: true, rows, sheet: name };
  }
  return { ok: false, error: 'No sheet has a header row with Employee ID, Account Number and IFSC columns' };
}

export type BankRowStatus = 'READY' | 'CHECK' | 'INVALID' | 'UNKNOWN_CODE' | 'INACTIVE' | 'DUPLICATE';
export interface BankMatchedRow {
  row: number; code: string; status: BankRowStatus; problem: string | null; employeeId: number | null; employeeName: string | null;
  sheetName: string | null; accountLast4: string | null; ifsc: string | null; replaces: boolean;
  /** Full values for saving. Never sent to the screen. */
  account: string | null;
}

/** Match the rows to employees by Employee ID. Writes nothing. */
export async function matchBankRows(q: Queryable, rows: BankSheetRow[]): Promise<BankMatchedRow[]> {
  const codes = [...new Set(rows.map(r => r.code).filter(Boolean))];
  const found = codes.length === 0 ? { rows: [] } : await q.query<{ id: number; employee_code: string; employee_name: string; status: string; has_bank: boolean }>(
    `select e.id, e.employee_code, e.employee_name, e.status::text as status, (b.employee_id is not null) as has_bank
       from employees e left join employee_bank_details b on b.employee_id = e.id where e.employee_code = any($1::text[])`, [codes]);
  const byCode = new Map(found.rows.map(e => [e.employee_code, e]));
  const seen = new Set<string>();
  return rows.map(r => {
    const e = byCode.get(r.code);
    let status: BankRowStatus = 'READY';
    let problem: string | null = null;
    if (r.problems.length > 0) { status = 'INVALID'; problem = r.problems[0]!; }
    else if (seen.has(r.code)) { status = 'DUPLICATE'; problem = 'This Employee ID appears more than once in the sheet.'; }
    else if (!e) { status = 'UNKNOWN_CODE'; problem = 'No employee has this code in the app.'; }
    else if (e.status !== 'ACTIVE') { status = 'INACTIVE'; problem = 'This employee is inactive.'; }
    else if (r.sheetName && matchName(r.sheetName, [{ id: e.id, name: e.employee_name }]).status === 'UNMATCHED') {
      status = 'CHECK'; problem = `The name in the sheet (${r.sheetName}) is different from the name in the app (${e.employee_name}). Check the Employee ID.`;
    }
    if (r.code) seen.add(r.code);
    return {
      row: r.row, code: r.code, status, problem, employeeId: e?.id ?? null, employeeName: e?.employee_name ?? null, sheetName: r.sheetName,
      accountLast4: r.account ? r.account.slice(-4) : null, ifsc: r.ifsc, replaces: Boolean(e?.has_bank), account: r.account,
    };
  });
}

/** What the screen may see: everything except the full account number. */
export const publicRow = ({ account: _account, ...rest }: BankMatchedRow) => rest;

/** Save the READY rows, and the CHECK rows a person has confirmed by row number. */
export async function commitBankRows(
  q: Queryable, matched: BankMatchedRow[], confirmedRows: number[], userId: number,
): Promise<{ saved: number; skipped: number; masked: { employeeId: number; account: string; ifsc: string }[] }> {
  const confirmed = new Set(confirmedRows);
  const masked: { employeeId: number; account: string; ifsc: string }[] = [];
  for (const r of matched) {
    const allowed = r.status === 'READY' || (r.status === 'CHECK' && confirmed.has(r.row));
    if (!allowed || r.employeeId === null || !r.account || !r.ifsc) continue;
    await q.query(
      `insert into employee_bank_details (employee_id, account_number, ifsc, updated_by) values ($1, $2, $3, $4)
       on conflict (employee_id) do update set account_number = excluded.account_number, ifsc = excluded.ifsc, updated_at = now(), updated_by = excluded.updated_by`,
      [r.employeeId, r.account, r.ifsc, userId]);
    masked.push({ employeeId: r.employeeId, account: maskAccount(r.account), ifsc: r.ifsc });
  }
  return { saved: masked.length, skipped: matched.length - masked.length, masked };
}
