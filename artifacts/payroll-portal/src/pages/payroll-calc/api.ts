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
  ptSlab1Upper: number; ptSlab2Upper: number; ptSlab2Amount: number; ptAboveAmount: number;
  latesPerDeduction: number; lateDeductionDays: number;
}

export interface SalaryRow {
  employeeId: number; employeeCode: string; employeeName: string; branch: string | null; status: string;
  monthlyGross: number | null; pfApplicable: boolean | null; esiApplicable: boolean | null;
}

export interface ImportRow {
  row: number; code: string; monthlyGross: number | null; pf: boolean | null; esi: boolean | null;
  status: 'READY' | 'UNKNOWN_CODE' | 'INACTIVE' | 'BAD_GROSS' | 'BAD_FLAG' | 'DUPLICATE'; employeeId: number | null; employeeName: string | null; problem: string | null;
}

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
export interface DraftView { draft: DraftHeader; lines: DraftLine[]; totals: DraftTotals }
export interface DraftListItem { id: number; payMonth: number; payYear: number; status: string; createdAt: string }

export interface LinePatch {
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
