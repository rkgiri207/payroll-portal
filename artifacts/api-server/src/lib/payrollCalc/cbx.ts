/**
 * The CBX salary transfer file, as pure functions (no database, no clock).
 *
 * One line per person, 28 comma-separated fields, no header and no footer, Windows line breaks (CRLF), copied from
 * the bank file the school already uploads:
 *
 *   field  1  "N"                  transaction type
 *   field  3  account number       field 4  amount (paise only when there are any)
 *   field  5  beneficiary name     field 14 "SALARY"
 *   field 23  payment date dd/mm/yyyy      field 25 IFSC code      (all other fields empty)
 *
 * Account numbers are private. Nothing here logs them, and `maskAccount` is what screens and audit entries show.
 */

export const CBX_FIELDS = 28;
const COL = { type: 0, account: 2, amount: 3, name: 4, narration: 13, date: 22, ifsc: 24 } as const;

export interface CbxPayment { account: string; amount: number; name: string; ifsc: string }

/** Only the last four digits are ever shown. */
export const maskAccount = (account: string): string => `XXXX${account.slice(-4)}`;

/** Digits only, 5 to 20 long. Spaces and hyphens typed between digits are ignored. */
export function cleanAccount(raw: unknown): string | null {
  const text = String(raw ?? '').replace(/[\s-]/g, '');
  return /^[0-9]{5,20}$/.test(text) ? text : null;
}

/** Four capital letters, a zero, then six letters or digits (for example HDFC0000099). Typed in any case. */
export function cleanIfsc(raw: unknown): string | null {
  const text = String(raw ?? '').trim().toUpperCase();
  return /^[A-Z]{4}0[A-Z0-9]{6}$/.test(text) ? text : null;
}

/** Says what is wrong with an IFSC code, in plain words. Any bank's code is accepted; the rule is only its shape. */
export function ifscProblemText(raw: unknown): string {
  const code = String(raw ?? '').trim().toUpperCase();
  const rule = 'An IFSC code has 11 characters: four letters for the bank, a zero, then six letters or digits, for example SBIN0001234.';
  if (code.length !== 11) return `This code has ${code.length} characters, but an IFSC code has 11. ${rule}`;
  if (!/^[A-Z]{4}/.test(code)) return `The first four characters must be letters (the bank's code). ${rule}`;
  if (code[4] !== '0') return `The fifth character must be the digit zero. ${rule}`;
  return `The last six characters must be letters or digits only. ${rule}`;
}

/** A name safe to put in a comma-separated line: no commas, quotes or line breaks, single spaces, trimmed. */
export const cleanName = (name: string): string => name.replace(/[",\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();

/** 12930 stays 12930; 15602.7 becomes 15602.70. */
export function formatAmount(amount: number): string {
  const paise = Math.round(amount * 100);
  return paise % 100 === 0 ? String(paise / 100) : (paise / 100).toFixed(2);
}

/** 2026-12-02 becomes 02/12/2026. */
export function bankDate(iso: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!match) throw new Error(`Invalid date: ${iso}`);
  return `${match[3]}/${match[2]}/${match[1]}`;
}

/** CBX_02122026.txt for 2 December 2026. */
export function cbxFileName(iso: string): string {
  return `CBX_${bankDate(iso).replace(/\//g, '')}.txt`;
}

export function cbxLine(p: CbxPayment, iso: string): string {
  const fields = new Array<string>(CBX_FIELDS).fill('');
  fields[COL.type] = 'N';
  fields[COL.account] = p.account;
  fields[COL.amount] = formatAmount(p.amount);
  fields[COL.name] = cleanName(p.name);
  fields[COL.narration] = 'SALARY';
  fields[COL.date] = bankDate(iso);
  fields[COL.ifsc] = p.ifsc;
  return fields.join(',');
}

/** The whole file: every line ends with CRLF, like the school's existing file. */
export function buildCbx(payments: CbxPayment[], iso: string): string {
  return payments.map(p => `${cbxLine(p, iso)}\r\n`).join('');
}

// ── Reading an existing file (to fill in bank details once) ─────────────────────
export interface ParsedLine { row: number; account: string | null; ifsc: string | null; name: string; problems: string[] }

export function parseCbx(text: string): { ok: true; lines: ParsedLine[] } | { ok: false; error: string } {
  if (text.length > 2_000_000) return { ok: false, error: 'The file is too large' };
  const lines: ParsedLine[] = [];
  text.split(/\r?\n/).forEach((raw, index) => {
    if (!raw.trim()) return;
    const f = raw.split(',');
    const problems: string[] = [];
    if (f.length < CBX_FIELDS) problems.push(`This line has ${f.length} fields, not ${CBX_FIELDS}`);
    const account = cleanAccount(f[COL.account]);
    const ifsc = cleanIfsc(f[COL.ifsc]);
    if (!account) problems.push('The account number is not valid');
    if (!ifsc) problems.push('The IFSC code is not valid');
    const name = cleanName(f[COL.name] ?? '');
    if (!name) problems.push('The name is empty');
    lines.push({ row: index + 1, account, ifsc, name, problems });
  });
  if (lines.length === 0) return { ok: false, error: 'The file has no lines' };
  if (lines.length > 5000) return { ok: false, error: 'Too many lines' };
  return { ok: true, lines };
}

// ── Matching the names in that file to employees ───────────────────────────────
/** Lower case, letters and digits only, split into words: "Y. Sudha  Sravanthi" -> ["y","sudha","sravanthi"]. */
export const nameWords = (name: string): string[] => name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim().split(' ').filter(Boolean);

export type MatchStatus = 'MATCHED' | 'SUGGESTED' | 'AMBIGUOUS' | 'UNMATCHED';
export interface Match { status: MatchStatus; employeeId: number | null; candidates: number[] }

/**
 * MATCHED: exactly one employee has the same words in the same order.
 * SUGGESTED: exactly one has the same words in a different order ("Harika T" and "T Harika").
 * AMBIGUOUS: more than one employee fits, so a person must choose. UNMATCHED: none fits.
 */
export function matchName(name: string, employees: { id: number; name: string }[]): Match {
  const words = nameWords(name);
  if (words.length === 0) return { status: 'UNMATCHED', employeeId: null, candidates: [] };
  const exact = employees.filter(e => nameWords(e.name).join(' ') === words.join(' '));
  if (exact.length === 1) return { status: 'MATCHED', employeeId: exact[0]!.id, candidates: [exact[0]!.id] };
  if (exact.length > 1) return { status: 'AMBIGUOUS', employeeId: null, candidates: exact.map(e => e.id) };
  const sorted = [...words].sort().join(' ');
  const loose = employees.filter(e => [...nameWords(e.name)].sort().join(' ') === sorted);
  if (loose.length === 1) return { status: 'SUGGESTED', employeeId: loose[0]!.id, candidates: [loose[0]!.id] };
  if (loose.length > 1) return { status: 'AMBIGUOUS', employeeId: null, candidates: loose.map(e => e.id) };
  return { status: 'UNMATCHED', employeeId: null, candidates: [] };
}
