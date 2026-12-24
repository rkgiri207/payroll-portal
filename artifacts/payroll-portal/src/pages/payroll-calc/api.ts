import { useQuery } from '@tanstack/react-query';

/** Calls the payroll calculator API (/api/payroll-calc/*). Error replies become readable messages. */
export class CalcApiError extends Error {
  constructor(message: string, readonly status: number) { super(message); this.name = 'CalcApiError'; }
}

async function request<T>(path: string, method: string, body?: unknown): Promise<T> {
  const response = await fetch(`/api/payroll-calc${path}`, {
    method, credentials: 'include',
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = (await response.json().catch(() => null)) as { error?: unknown } | null;
  if (!response.ok) throw new CalcApiError(typeof data?.error === 'string' ? data.error : 'Something went wrong. Please try again.', response.status);
  return data as T;
}
export const calcGet = <T,>(path: string) => request<T>(path, 'GET');
export const calcPost = <T,>(path: string, body: unknown) => request<T>(path, 'POST', body);
export const calcPut = <T,>(path: string, body: unknown) => request<T>(path, 'PUT', body);
export const calcPatch = <T,>(path: string, body: unknown) => request<T>(path, 'PATCH', body);

// ── Types (mirror the server's replies) ───────────────────────────────────────
export interface CalcSettings {
  basicPct: number; daPct: number; hraPct: number; otherPct: number; standardDays: number;
  pfEmployeeRate: number; pfEmployerRate: number; pfCap: number; esiEmployeeRate: number; esiEmployerRate: number;
  esiCeiling: number; esiCeilingPwd: number; esiExemptDailyWage: number;
  ptSlab1Upper: number; ptSlab2Upper: number; ptSlab2Amount: number; ptAboveAmount: number;
  latesPerDeduction: number; lateDeductionDays: number;
}

export interface SalaryRow {
  employeeId: number; employeeCode: string; employeeName: string; branch: string | null; status: string;
  monthlyGross: number | null; pfApplicable: boolean | null; esiApplicable: boolean | null; pwd?: boolean | null; esiContinue?: boolean | null; lastWorkingDay?: string | null;
}

export interface ImportRow {
  row: number; code: string; monthlyGross: number | null; pf: boolean | null; esi: boolean | null;
  status: 'READY' | 'UNKNOWN_CODE' | 'INACTIVE' | 'BAD_GROSS' | 'BAD_FLAG' | 'DUPLICATE'; employeeId: number | null; employeeName: string | null; problem: string | null;
}

export interface ChainStep { step: number; title: string; detail: string }
export interface Skipped { employeeCode: string; employeeName: string; reason: string; employeeId?: number; removed?: boolean }

export interface DraftLine {
  id: number; employeeId: number; employeeCode: string; employeeName: string; branch: string | null;
  monthlyGross: number; daysPayable: number; workingDays: number; leaveLopDays: number; permissionLopDays?: number; lateCount: number; lateLopDays: number; lopDays: number;
  pfApplicable: boolean; esiApplicable: boolean; pwd: boolean; esiContinue: boolean; otherDeductions: number;
  /** Working days with no check-in and no leave, which dates, and the wages PF and ESI were worked on. */
  absentDays: number; absentDates: string[]; statWages: number;
  basic: number; da: number; hra: number; otherEarnings: number; gross: number;
  pfEmployee: number; pfEmployer: number; esiEmployee: number; esiEmployer: number; pt: number; lop: number; net: number;
  editedFields: string[]; warnings: string[];
  /** Bonus, incentive, arrears and so on for the month, paid on top of the net pay. */
  extras?: ExtraView[]; payable?: number;
  /** The named parts of "Other deductions". */
  deductions?: ExtraView[];
}
export interface DraftHeader {
  id: number; payMonth: number; payYear: number; status: string; createdAt: string; finalisedAt: string | null; finalisedRunId: number | null;
  chainLog: ChainStep[]; skipped: Skipped[]; settings: CalcSettings;
}
export type DraftTotals = Record<'monthlyGross' | 'gross' | 'pfEmployee' | 'pfEmployer' | 'esiEmployee' | 'esiEmployer' | 'pt' | 'lop' | 'otherDeductions' | 'net', number> & { people: number; extras?: number; payable?: number };
export interface DraftView { draft: DraftHeader; lines: DraftLine[]; totals: DraftTotals }
export interface DraftListItem { id: number; payMonth: number; payYear: number; status: string; createdAt: string }

export interface LinePatch {
  pwd?: boolean; esiContinue?: boolean;
  monthlyGross?: number; daysPayable?: number; workingDays?: number; lopDays?: number;
  pfApplicable?: boolean; esiApplicable?: boolean; otherDeductions?: number; reason?: string;
}

export const calcKeys = {
  me: ['payroll-calc', 'me'] as const,
  settings: ['payroll-calc', 'settings'] as const,
  salary: ['payroll-calc', 'salary'] as const,
  drafts: ['payroll-calc', 'drafts'] as const,
  draft: (id: number) => ['payroll-calc', 'draft', id] as const,
};

/** Who may use the calculator. An error (no access) means the menu item stays hidden. */
export const useCalcMe = () =>
  useQuery({ queryKey: calcKeys.me, queryFn: () => calcGet<{ role: 'DIRECTOR' | 'ADMIN' }>('/me'), retry: false, staleTime: 60_000 });

export const errorText = (error: unknown): string =>
  error instanceof Error ? error.message : 'Something went wrong. Please try again.';

// ── Bank details and the transfer file ─────────────────────────────────────────
export interface BankRow { employeeId: number; employeeCode: string; employeeName: string; accountLast4: string | null; ifsc: string | null }

export interface BankImportRow {
  row: number; name: string; accountLast4: string | null; ifsc: string | null; problems: string[];
  status: 'MATCHED' | 'SUGGESTED' | 'AMBIGUOUS' | 'UNMATCHED' | 'INVALID'; employeeId: number | null; candidates: number[];
}
export interface BankImportPreview { rows: BankImportRow[]; employees: { id: number; code: string; name: string; hasBank: boolean }[]; ready: number }

export interface CbxCheck {
  count: number; total: number;
  payable: { lineId: number; employeeCode: string; employeeName: string; amount: number; ifsc: string; accountLast4: string }[];
  missingBank: { employeeCode: string; employeeName: string; amount: number }[];
  notPayable: { employeeCode: string; employeeName: string; amount: number; reason: string }[];
}

export interface FinaliseCheck {
  canFinalise: boolean; problems: string[]; notes: string[]; people: number; totalNet: string; month: number; year: number;
}

export const bankKeys = {
  bank: ['payroll-calc', 'bank'] as const,
  cbx: (draftId: number) => ['payroll-calc', 'cbx', draftId] as const,
};

/** Download a file from the calculator API and hand it to the browser. Returns the file's name. */
export async function calcDownload(path: string, fallbackName: string): Promise<string> {
  const response = await fetch(`/api/payroll-calc${path}`, { method: 'GET', credentials: 'include' });
  if (!response.ok) {
    const data = (await response.json().catch(() => null)) as { error?: unknown } | null;
    throw new CalcApiError(typeof data?.error === 'string' ? data.error : 'The file could not be created. Please try again.', response.status);
  }
  const name = /filename="([^"]+)"/.exec(response.headers.get('Content-Disposition') ?? '')?.[1] ?? fallbackName;
  const url = URL.createObjectURL(await response.blob());
  try {
    const link = document.createElement('a');
    link.href = url; link.download = name;
    document.body.appendChild(link); link.click(); link.remove();
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }
  return name;
}

// ── Bank details from an Excel sheet ───────────────────────────────────────────
export type BankExcelStatus = 'READY' | 'CHECK' | 'INVALID' | 'UNKNOWN_CODE' | 'INACTIVE' | 'DUPLICATE';
export interface BankExcelRow {
  row: number; code: string; status: BankExcelStatus; problem: string | null; employeeId: number | null; employeeName: string | null;
  sheetName: string | null; accountLast4: string | null; ifsc: string | null; replaces: boolean;
}
export interface BankExcelPreview { sheet: string; rows: BankExcelRow[]; ready: number; toCheck: number }

// ── Extra earnings, the employee panel, increments ─────────────────────────────
export interface ExtraView { id: number; employeeId: number; label: string; amount: number; note: string | null }

export interface HistoryRow { id: number; effectiveMonth: string; monthlyGross: number; note: string | null; base: boolean }

export interface EmployeePanel {
  lineId: number; draftStatus: string; month: number; year: number;
  employee: { id: number; code: string; name: string; designation: string | null; branch: string | null; mobile: string | null; email: string | null; joiningDate: string | null; status: string };
  salary: { monthlyGross: number | null; pfApplicable: boolean | null; esiApplicable: boolean | null; lastWorkingDay: string | null; history: HistoryRow[] };
  bank: { accountLast4: string | null; ifsc: string | null } | null;
  shift: string | null;
  extras: ExtraView[];
  /** Named parts of this month's "Other deductions" (same shape as an extra earning). */
  deductions: ExtraView[];
}

export interface IncrementRow { employeeId: number; employeeCode: string; employeeName: string; oldGross: number; newGross: number; change: number; arrears: number }
export interface IncrementPreview { blockers: string[]; warnings: string[]; rows: IncrementRow[]; totalArrears: number }

export const panelKeys = {
  panel: (lineId: number) => ['payroll-calc', 'panel', lineId] as const,
  defaultMonth: ['payroll-calc', 'increment-default-month'] as const,
};
