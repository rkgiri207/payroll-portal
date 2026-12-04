import type { Queryable } from '../attendance/db';
import { buildCbx, cbxFileName, cleanAccount, cleanIfsc, ifscProblemText, maskAccount, matchName, parseCbx, type CbxPayment, type MatchStatus } from './cbx';

/**
 * Bank details and the salary transfer file. Account numbers stay in the database and in the downloaded
 * file: every list, preview and audit entry carries only the last four digits.
 */

export interface BankRow { employeeId: number; employeeCode: string; employeeName: string; accountLast4: string | null; ifsc: string | null }

export async function listBank(q: Queryable): Promise<BankRow[]> {
  const { rows } = await q.query<{ id: number; employee_code: string; employee_name: string; last4: string | null; ifsc: string | null }>(
    `select e.id, e.employee_code, e.employee_name, right(b.account_number, 4) as last4, b.ifsc
       from employees e left join employee_bank_details b on b.employee_id = e.id
      where e.status = 'ACTIVE' or b.employee_id is not null
      order by e.employee_name, e.id`,
    [],
  );
  return rows.map(r => ({ employeeId: r.id, employeeCode: r.employee_code, employeeName: r.employee_name, accountLast4: r.last4, ifsc: r.ifsc }));
}

export function validateBank(body: unknown): { ok: true; account: string; ifsc: string } | { ok: false; error: string } {
  if (typeof body !== 'object' || body === null) return { ok: false, error: 'Send the bank details' };
  const b = body as Record<string, unknown>;
  const account = cleanAccount(b.accountNumber);
  if (!account) return { ok: false, error: 'The account number must be 5 to 20 digits' };
  const ifsc = cleanIfsc(b.ifsc);
  if (!ifsc) return { ok: false, error: ifscProblemText(b.ifsc) };
  return { ok: true, account, ifsc };
}

/** Save one person's bank details. Returns the old values (masked) for the audit log. */
export async function saveBank(q: Queryable, employeeId: number, account: string, ifsc: string, userId: number):
Promise<{ ok: true; old: { account: string; ifsc: string } | null; accountMasked: string } | { ok: false; error: string }> {
  const exists = await q.query(`select 1 from employees where id = $1`, [employeeId]);
  if (!exists.rows[0]) return { ok: false, error: 'Employee not found' };
  const before = await q.query<{ account_number: string; ifsc: string }>(`select account_number, ifsc from employee_bank_details where employee_id = $1`, [employeeId]);
  await q.query(
    `insert into employee_bank_details (employee_id, account_number, ifsc, updated_by) values ($1, $2, $3, $4)
     on conflict (employee_id) do update set account_number = excluded.account_number, ifsc = excluded.ifsc, updated_at = now(), updated_by = excluded.updated_by`,
    [employeeId, account, ifsc, userId],
  );
  const old = before.rows[0];
  return { ok: true, old: old ? { account: maskAccount(old.account_number), ifsc: old.ifsc } : null, accountMasked: maskAccount(account) };
}

// ── One-time import from an existing bank file ───────────────────────────────
export interface ImportPreviewRow {
  row: number; name: string; accountLast4: string | null; ifsc: string | null; problems: string[];
  status: MatchStatus | 'INVALID'; employeeId: number | null; candidates: number[];
}
export interface ImportPreview { rows: ImportPreviewRow[]; employees: { id: number; code: string; name: string; hasBank: boolean }[]; ready: number }

async function activeEmployees(q: Queryable): Promise<{ id: number; code: string; name: string; hasBank: boolean }[]> {
  const { rows } = await q.query<{ id: number; employee_code: string; employee_name: string; has_bank: boolean }>(
    `select e.id, e.employee_code, e.employee_name, (b.employee_id is not null) as has_bank
       from employees e left join employee_bank_details b on b.employee_id = e.id where e.status = 'ACTIVE' order by e.employee_name, e.id`, []);
  return rows.map(r => ({ id: r.id, code: r.employee_code, name: r.employee_name, hasBank: r.has_bank }));
}

/** Read the file and propose which employee each line belongs to. Writes nothing. */
export async function previewImport(q: Queryable, text: string): Promise<{ ok: true; preview: ImportPreview } | { ok: false; error: string }> {
  const parsed = parseCbx(text);
  if (!parsed.ok) return parsed;
  const employees = await activeEmployees(q);
  const people = employees.map(e => ({ id: e.id, name: e.name }));
  // A person may appear on only one line; if two lines suggest the same person, neither is pre-selected.
  const proposals = parsed.lines.map(l => ({ line: l, match: matchName(l.name, people) }));
  const claims = new Map<number, number>();
  for (const p of proposals) if (p.match.employeeId !== null) claims.set(p.match.employeeId, (claims.get(p.match.employeeId) ?? 0) + 1);

  const rows: ImportPreviewRow[] = proposals.map(({ line, match }) => {
    const invalid = line.problems.length > 0;
    const clash = match.employeeId !== null && (claims.get(match.employeeId) ?? 0) > 1;
    const status: ImportPreviewRow['status'] = invalid ? 'INVALID' : clash ? 'AMBIGUOUS' : match.status;
    return {
      row: line.row, name: line.name, accountLast4: line.account ? line.account.slice(-4) : null, ifsc: line.ifsc, problems: line.problems,
      status, employeeId: invalid || clash ? null : match.employeeId, candidates: match.candidates,
    };
  });
  return { ok: true, preview: { rows, employees, ready: rows.filter(r => r.employeeId !== null).length } };
}

/**
 * Save the lines a person has confirmed. `mapping` says which employee each line (by row number) belongs to;
 * the file is read again here and every rule is checked again, so nothing is trusted from the screen.
 */
export async function commitImport(q: Queryable, text: string, mapping: Record<string, unknown>, userId: number):
Promise<{ ok: true; saved: number; skipped: number; masked: { employeeId: number; account: string; ifsc: string }[] } | { ok: false; error: string }> {
  const parsed = parseCbx(text);
  if (!parsed.ok) return parsed;
  const byRow = new Map(parsed.lines.map(l => [l.row, l]));
  const chosen: { employeeId: number; account: string; ifsc: string }[] = [];
  const seen = new Set<number>();
  for (const [key, value] of Object.entries(mapping)) {
    const row = Number(key);
    if (value === null || value === undefined || value === '') continue;              // left unmatched on purpose
    const employeeId = Number(value);
    const line = byRow.get(row);
    if (!Number.isInteger(row) || !line) return { ok: false, error: `Line ${key} is not in the file` };
    if (!Number.isInteger(employeeId) || employeeId <= 0) return { ok: false, error: `Line ${row}: choose an employee` };
    if (line.problems.length > 0 || !line.account || !line.ifsc) return { ok: false, error: `Line ${row} has a problem and cannot be saved: ${line.problems.join('; ')}` };
    if (seen.has(employeeId)) return { ok: false, error: 'Two lines are matched to the same employee. Each person can have one bank account.' };
    seen.add(employeeId);
    chosen.push({ employeeId, account: line.account, ifsc: line.ifsc });
  }
  if (chosen.length === 0) return { ok: false, error: 'No line is matched to an employee yet' };

  const found = await q.query<{ id: number }>(`select id from employees where id = any($1::int[]) and status = 'ACTIVE'`, [chosen.map(c => c.employeeId)]);
  const valid = new Set(found.rows.map(r => r.id));
  const missing = chosen.find(c => !valid.has(c.employeeId));
  if (missing) return { ok: false, error: 'One of the chosen employees was not found or is inactive' };

  for (const c of chosen) {
    await q.query(
      `insert into employee_bank_details (employee_id, account_number, ifsc, updated_by) values ($1, $2, $3, $4)
       on conflict (employee_id) do update set account_number = excluded.account_number, ifsc = excluded.ifsc, updated_at = now(), updated_by = excluded.updated_by`,
      [c.employeeId, c.account, c.ifsc, userId],
    );
  }
  return { ok: true, saved: chosen.length, skipped: parsed.lines.length - chosen.length, masked: chosen.map(c => ({ employeeId: c.employeeId, account: maskAccount(c.account), ifsc: c.ifsc })) };
}

// ── The file for a payroll draft ─────────────────────────────────────────────
export interface CbxCheck {
  count: number; total: number;
  payable: { lineId: number; employeeCode: string; employeeName: string; amount: number; ifsc: string; accountLast4: string }[];
  missingBank: { employeeCode: string; employeeName: string; amount: number }[];
  notPayable: { employeeCode: string; employeeName: string; amount: number; reason: string }[];
}

interface PayRow { id: number; employee_code: string; employee_name: string; net: number; account_number: string | null; ifsc: string | null }

async function payRows(q: Queryable, draftId: number): Promise<{ status: string; rows: PayRow[] } | null> {
  const head = await q.query<{ status: string }>(`select status from payroll_drafts where id = $1`, [draftId]);
  if (!head.rows[0]) return null;
  const { rows } = await q.query<PayRow>(
    // "net" here is what is PAID: the net pay plus any extra earnings (bonus, incentive, arrears) for the month.
    `select l.id, l.employee_code, l.employee_name,
            (l.net + coalesce((select sum(x.amount) from payroll_extra_earnings x join payroll_drafts d on d.id = l.draft_id
                                where x.employee_id = l.employee_id and x.pay_month = d.pay_month and x.pay_year = d.pay_year), 0))::float8 as net,
            b.account_number, b.ifsc
       from payroll_draft_lines l left join employee_bank_details b on b.employee_id = l.employee_id
      where l.draft_id = $1 order by l.employee_name, l.id`, [draftId]);
  return { status: head.rows[0].status, rows };
}

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

/** Who would be in the file, and who would not, and why. Nothing is produced. */
export async function cbxCheck(q: Queryable, draftId: number): Promise<{ status: string; check: CbxCheck } | null> {
  const data = await payRows(q, draftId);
  if (!data) return null;
  const check: CbxCheck = { count: 0, total: 0, payable: [], missingBank: [], notPayable: [] };
  for (const r of data.rows) {
    if (r.net <= 0) check.notPayable.push({ employeeCode: r.employee_code, employeeName: r.employee_name, amount: r.net, reason: r.net === 0 ? 'Net pay is 0' : 'Net pay is negative' });
    else if (!r.account_number || !r.ifsc) check.missingBank.push({ employeeCode: r.employee_code, employeeName: r.employee_name, amount: r.net });
    else check.payable.push({ lineId: r.id, employeeCode: r.employee_code, employeeName: r.employee_name, amount: r.net, ifsc: r.ifsc, accountLast4: r.account_number.slice(-4) });
  }
  check.count = check.payable.length;
  check.total = round2(check.payable.reduce((s, p) => s + p.amount, 0));
  return { status: data.status, check };
}

/** The file itself. Everyone with a positive net and bank details is in it; the rest are counted, never silently dropped. */
export async function cbxFile(q: Queryable, draftId: number, dateIso: string):
Promise<{ status: string; name: string; content: string; count: number; total: number; left: number } | null> {
  const data = await payRows(q, draftId);
  if (!data) return null;
  const payments: CbxPayment[] = [];
  for (const r of data.rows) {
    if (r.net > 0 && r.account_number && r.ifsc) payments.push({ account: r.account_number, amount: r.net, name: r.employee_name, ifsc: r.ifsc });
  }
  return {
    status: data.status, name: cbxFileName(dateIso), content: buildCbx(payments, dateIso), count: payments.length,
    total: round2(payments.reduce((s, p) => s + p.amount, 0)), left: data.rows.length - payments.length,
  };
}
