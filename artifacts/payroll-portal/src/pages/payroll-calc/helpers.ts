import type { CalcSettings, DraftLine, ImportRow, LinePatch } from './api';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

export const monthLabel = (month: number, year: number): string => `${MONTHS[month - 1] ?? month} ${year}`;

/** Rupees with two decimals and Indian digit grouping: 1,23,456.70 */
export function rupees(value: number): string {
  return new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value);
}

/** Days without a pointless ".0": 13, 0.5, 1.5 */
export const daysText = (value: number): string => String(Math.round(value * 100) / 100);

/** The month before today, which is the month people normally pay. Returns month 1-12 and the year. */
export function previousMonth(today: Date): { month: number; year: number } {
  const month = today.getMonth();            // 0-11, so this is already "last month" in 1-12 terms
  return month === 0 ? { month: 12, year: today.getFullYear() - 1 } : { month, year: today.getFullYear() };
}

/** The years offered in the month picker: this year and the two before. */
export const yearChoices = (today: Date): number[] => [today.getFullYear(), today.getFullYear() - 1, today.getFullYear() - 2];

// ── Rules: stored as fractions (0.12), shown and typed as percentages (12) ─────
export const PERCENT_FIELDS = ['basicPct', 'daPct', 'hraPct', 'otherPct', 'pfEmployeeRate', 'pfEmployerRate', 'esiEmployeeRate', 'esiEmployerRate'] as const;

export function toForm(settings: CalcSettings): Record<keyof CalcSettings, string> {
  const out = {} as Record<keyof CalcSettings, string>;
  for (const key of Object.keys(settings) as (keyof CalcSettings)[]) {
    const value = (PERCENT_FIELDS as readonly string[]).includes(key) ? Math.round(settings[key] * 100 * 10_000) / 10_000 : settings[key];
    out[key] = String(value);
  }
  return out;
}

/** Turn the typed form back into numbers for the server, or say what is wrong. */
export function fromForm(form: Record<keyof CalcSettings, string>): { ok: true; value: CalcSettings } | { ok: false; error: string } {
  const value = {} as CalcSettings;
  for (const key of Object.keys(form) as (keyof CalcSettings)[]) {
    const text = form[key].trim();
    if (text === '' || !Number.isFinite(Number(text))) return { ok: false, error: `${LABELS[key]} must be a number` };
    value[key] = (PERCENT_FIELDS as readonly string[]).includes(key) ? Math.round(Number(text) * 100) / 10_000 : Number(text);
  }
  const split = Math.round((value.basicPct + value.daPct + value.hraPct + value.otherPct) * 10_000);
  if (split !== 10_000) return { ok: false, error: `Basic, DA, HRA and Other add up to ${split / 100}%. They must add up to 100%.` };
  return { ok: true, value };
}

export const LABELS: Record<keyof CalcSettings, string> = {
  basicPct: 'Basic (% of gross)', daPct: 'DA (% of gross)', hraPct: 'HRA (% of gross)', otherPct: 'Other / travel (% of gross)',
  standardDays: 'Standard days in a month', pfEmployeeRate: 'Employee PF (%)', pfEmployerRate: 'Employer PF (%)', pfCap: 'PF wage ceiling per month (₹)',
  esiEmployeeRate: 'Employee ESI (%)', esiEmployerRate: 'Employer ESI (%)',
  esiCeiling: 'ESI applies up to wages of (₹)', esiCeilingPwd: 'ESI ceiling for a person with a disability (₹)', esiExemptDailyWage: 'No employee ESI at or below a daily wage of (₹)',
  ptSlab1Upper: 'No PT up to (₹)', ptSlab2Upper: 'Middle PT slab up to (₹)', ptSlab2Amount: 'PT in the middle slab (₹)', ptAboveAmount: 'PT above the middle slab (₹)',
  latesPerDeduction: 'Lates that cost pay (0 = no late rule)', lateDeductionDays: 'Days of pay lost for that many lates',
};

// ── Corrections ────────────────────────────────────────────────────────────────
export interface EditForm { monthlyGross: string; daysPayable: string; workingDays: string; lopDays: string; otherDeductions: string; pfApplicable: boolean; esiApplicable: boolean; pwd: boolean; esiContinue: boolean; reason: string }

export const editFormOf = (l: DraftLine): EditForm => ({
  monthlyGross: String(l.monthlyGross), daysPayable: String(l.daysPayable), workingDays: String(l.workingDays), lopDays: String(l.lopDays),
  otherDeductions: String(l.otherDeductions), pfApplicable: l.pfApplicable, esiApplicable: l.esiApplicable, pwd: l.pwd, esiContinue: l.esiContinue, reason: '',
});

/** Only what changed is sent. Returns an error text for a value that is not a number. */
export function patchFromForm(form: EditForm, line: DraftLine): { ok: true; patch: LinePatch } | { ok: false; error: string } {
  const patch: LinePatch = {};
  const numbers: ['monthlyGross' | 'daysPayable' | 'workingDays' | 'lopDays' | 'otherDeductions', string][] = [
    ['monthlyGross', 'Monthly CTC'], ['daysPayable', 'Days payable'], ['workingDays', 'Working days'], ['lopDays', 'LOP days'], ['otherDeductions', 'Other deductions'],
  ];
  for (const [key, label] of numbers) {
    const text = String(form[key]).trim();
    const n = Number(text);
    if (text === '' || !Number.isFinite(n) || n < 0) return { ok: false, error: `${label} must be a number of 0 or more` };
    if (n !== line[key]) (patch as Record<string, number>)[key] = n;
  }
  if (form.pfApplicable !== line.pfApplicable) patch.pfApplicable = form.pfApplicable;
  if (form.esiApplicable !== line.esiApplicable) patch.esiApplicable = form.esiApplicable;
  if (form.pwd !== line.pwd) patch.pwd = form.pwd;
  if (form.esiContinue !== line.esiContinue) patch.esiContinue = form.esiContinue;
  if (Object.keys(patch).length === 0) return { ok: false, error: 'Nothing was changed' };
  if (form.reason.trim()) patch.reason = form.reason.trim();
  return { ok: true, patch };
}

/** Which fields of a line an admin changed, in plain words. */
export const EDITED_WORDS: Record<string, string> = {
  monthlyGross: 'monthly gross', daysPayable: 'days payable', workingDays: 'working days', lopDays: 'LOP days',
  pfApplicable: 'PF', esiApplicable: 'ESI', pwd: 'person with a disability', esiContinue: 'ESI continuing', otherDeductions: 'other deductions',
};
export const editedText = (fields: string[]): string => fields.map(f => EDITED_WORDS[f] ?? f).join(', ');

// ── Import preview ─────────────────────────────────────────────────────────────
export const IMPORT_STATUS_WORDS: Record<ImportRow['status'], string> = {
  READY: 'Ready', UNKNOWN_CODE: 'Unknown code', INACTIVE: 'Inactive', BAD_GROSS: 'Bad amount', BAD_FLAG: 'Bad Y/N', DUPLICATE: 'Duplicate',
};

/** Read a chosen file as base64 text (without the "data:...;base64," prefix). */
export function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('The file could not be read'));
    reader.onload = () => {
      const text = String(reader.result ?? '');
      const comma = text.indexOf(',');
      resolve(comma >= 0 ? text.slice(comma + 1) : text);
    };
    reader.readAsDataURL(file);
  });
}

// ── Bank details ───────────────────────────────────────────────────────────────
/** 5 to 20 digits; spaces and hyphens are ignored. */
export const accountProblem = (raw: string): string | null =>
  /^[0-9]{5,20}$/.test(raw.replace(/[\s-]/g, '')) ? null : 'The account number must be 5 to 20 digits';

/** Eleven characters: four letters (the bank), a zero, then six letters or digits. Any bank's code is fine. */
export function ifscProblem(raw: string): string | null {
  const code = raw.trim().toUpperCase();
  if (/^[A-Z]{4}0[A-Z0-9]{6}$/.test(code)) return null;
  const rule = 'An IFSC code has 11 characters: four letters for the bank, a zero, then six letters or digits, for example SBIN0001234.';
  if (code.length !== 11) return `This code has ${code.length} characters, but an IFSC code has 11. ${rule}`;
  if (!/^[A-Z]{4}/.test(code)) return `The first four characters must be letters (the bank's code). ${rule}`;
  if (code[4] !== '0') return `The fifth character must be the digit zero. ${rule}`;
  return `The last six characters must be letters or digits only. ${rule}`;
}

export const maskedAccount = (last4: string | null): string => (last4 ? `XXXX${last4}` : '—');

export const BANK_STATUS_WORDS: Record<'MATCHED' | 'SUGGESTED' | 'AMBIGUOUS' | 'UNMATCHED' | 'INVALID', string> = {
  MATCHED: 'Matched', SUGGESTED: 'Check this match', AMBIGUOUS: 'Choose one', UNMATCHED: 'Not found', INVALID: 'Problem',
};

/** The mapping the server needs: line number to employee id, or null for a line to skip. */
export function bankMapping(choices: Record<number, string>): Record<string, number | null> {
  const out: Record<string, number | null> = {};
  for (const [row, value] of Object.entries(choices)) out[row] = value === '' || value === undefined ? null : Number(value);
  return out;
}

/** Employees chosen for more than one line, which the server would refuse. */
export function duplicateChoices(choices: Record<number, string>): number[] {
  const seen = new Set<string>(); const dup = new Set<number>();
  for (const value of Object.values(choices)) {
    if (!value) continue;
    if (seen.has(value)) dup.add(Number(value)); else seen.add(value);
  }
  return [...dup];
}

// ── Bank details from an Excel sheet ───────────────────────────────────────────
export const BANK_EXCEL_WORDS: Record<'READY' | 'CHECK' | 'INVALID' | 'UNKNOWN_CODE' | 'INACTIVE' | 'DUPLICATE', string> = {
  READY: 'Ready', CHECK: 'Check the name', INVALID: 'Problem', UNKNOWN_CODE: 'Unknown code', INACTIVE: 'Inactive', DUPLICATE: 'Duplicate',
};

/** How many rows would be saved: the ready ones, plus the "check the name" ones the person has ticked. */
export const excelSaveCount = (rows: { row: number; status: string }[], confirmed: Set<number>): number =>
  rows.filter(r => r.status === 'READY' || (r.status === 'CHECK' && confirmed.has(r.row))).length;

// ── Extra earnings ─────────────────────────────────────────────────────────────
export const EARNING_SUGGESTIONS = ['Bonus', 'Incentive', 'Arrears', 'Diwali bonus', 'Allowance'];
export const DEDUCTION_SUGGESTIONS = ['Salary advance', 'Fine', 'Loan recovery', 'Damage recovery', 'Other'];

/** The amount each ticked person gets: the same figure for everyone, then any person's own figure on top. */
export function earningAmounts(
  ids: number[], sameAmount: string, own: Record<number, string>,
): { ok: true; amounts: { employeeId: number; amount: number }[] } | { ok: false; error: string } {
  const amounts: { employeeId: number; amount: number }[] = [];
  for (const employeeId of ids) {
    const text = (own[employeeId] ?? sameAmount).trim();
    const n = Number(text);
    if (text === '' || !Number.isFinite(n) || n <= 0) return { ok: false, error: 'Every person needs an amount of more than 0.' };
    amounts.push({ employeeId, amount: Math.round(n * 100) / 100 });
  }
  return { ok: true, amounts };
}

/** What a person is paid: net pay plus the extras. */
export const payableOf = (l: { net: number; payable?: number }): number => l.payable ?? l.net;

export const extrasSummary = (extras: { label: string; amount: number }[] | undefined): string =>
  (extras ?? []).map(e => `${e.label} ₹${rupees(e.amount)}`).join(', ');

// ── Increments ─────────────────────────────────────────────────────────────────
export interface IncrementForm { mode: 'PERCENT' | 'NEW_AMOUNT'; value: string; month: string; round: string; arrears: boolean; arrearsMonth: number; arrearsYear: number; note: string }

export function incrementBody(f: IncrementForm, employeeIds: number[]): { ok: true; body: Record<string, unknown> } | { ok: false; error: string } {
  const value = Number(f.value);
  if (f.value.trim() === '' || !Number.isFinite(value) || value <= 0) return { ok: false, error: f.mode === 'PERCENT' ? 'Enter the percentage, for example 8' : 'Enter the new monthly salary' };
  if (!/^\d{4}-\d{2}$/.test(f.month)) return { ok: false, error: 'Choose the month the increment starts from' };
  return { ok: true, body: {
    employeeIds, mode: f.mode, value, effectiveMonth: f.month, round: Number(f.round),
    arrears: f.arrears ? { month: f.arrearsMonth, year: f.arrearsYear } : null, note: f.note.trim() || null,
  } };
}

export const monthInput = (month: number, year: number): string => `${year}-${String(month).padStart(2, '0')}`;

/** "2026-06" as "June 2026". */
export function monthWords(value: string): string {
  const [y, m] = value.split('-').map(Number);
  return y && m ? monthLabel(m, y) : value;
}

export const extrasTotal = (extras: { amount: number }[] | undefined): number =>
  Math.round((extras ?? []).reduce((s, e) => s + e.amount, 0) * 100) / 100;

/** A date such as 2026-11-03 as "Tue 3 Nov", for the list of absent days. */
export function shortDate(iso: string): string {
  const d = new Date(`${iso}T12:00:00Z`);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
}
