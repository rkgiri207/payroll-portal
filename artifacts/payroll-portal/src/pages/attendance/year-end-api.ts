import { useQuery } from '@tanstack/react-query';
import { adminGet } from './api';

export type Blocker = { code: 'ALREADY_CLOSED' | 'NO_NEXT_YEAR' | 'NOT_ENDED' | 'PENDING_REQUESTS'; message: string; count?: number };

export interface YearEndLine {
  employeeId: number; employeeCode: string; employeeName: string; active: boolean;
  leaveTypeId: number; leaveType: string; balance: number; encash: number; carry: number; lapse: number; negative: boolean;
}
export interface TypeTotals { leaveType: string; employees: number; balance: number; encash: number; carry: number; lapse: number }
export interface YearRef { id: number; label: string; startDate: string; endDate: string }

export interface YearEndPreview {
  year: YearRef | null; nextYear: YearRef | null;
  closed: { closedAt: string; employees: number; entries: number; encashed: number; carried: number; lapsed: number } | null;
  blockers: Blocker[]; canClose: boolean; confirmPhrase: string | null;
  lines: YearEndLine[];
  totals: { employees: number; entries: number; encash: number; carry: number; lapse: number; negativeBalances: number; inactiveEmployees: number };
  byType: TypeTotals[];
}

export interface CloseResult { ok: true; employees: number; entries: number; encashed: number; carried: number; lapsed: number }

export const yearEndKeys = { year: (id: number) => ['leave', 'year-end', id] as const, all: ['leave', 'year-end'] as const };

export const useYearEnd = (yearId: number | null) =>
  useQuery({
    queryKey: yearEndKeys.year(yearId ?? 0),
    queryFn: () => adminGet<YearEndPreview>(`/leave/year-end/${yearId}`),
    enabled: yearId !== null,
    retry: false,
  });
