import { useQuery } from '@tanstack/react-query';
import { adminGet } from './api';

/** The leave and attendance reports: what the server sends, and the hooks that fetch it. */

export interface RegisterRow {
  employeeId: number; employeeCode: string; employeeName: string; active: boolean; campusName: string | null;
  leaveTypeId: number; leaveType: string;
  opening: number; credited: number; adjustments: number; taken: number; lop: number; encashed: number; lapsed: number; carriedOut: number; closing: number;
}
export interface RegisterTotals { leaveType: string; employees: number; opening: number; credited: number; adjustments: number; taken: number; lop: number; encashed: number; lapsed: number; carriedOut: number; closing: number }
export interface RegisterReport {
  year: { id: number; label: string; startDate: string; endDate: string }; rows: RegisterRow[]; totals: RegisterTotals[]; truncated: boolean;
}

export interface MonthlyRow {
  employeeId: number; employeeCode: string; employeeName: string; active: boolean; campusName: string | null;
  daysCheckedIn: number; lateDays: number; missingCheckOut: number; leaveDays: number; unpaidLeaveDays: number; permissions: number;
}
export interface MonthlyReport { month: string; from: string; to: string; rows: MonthlyRow[]; truncated: boolean }

export interface OnLeaveRow {
  employeeId: number; employeeCode: string; employeeName: string; campusName: string; leaveType: string; status: 'APPROVED' | 'PENDING';
  dayMode: 'FULL' | 'FIRST_HALF' | 'SECOND_HALF'; startDate: string; endDate: string; totalDays: number; daysInRange: number;
}
export interface OnLeaveReport { from: string; to: string; includePending: boolean; rows: OnLeaveRow[]; truncated: boolean }

export type CellStatus = 'P' | 'L' | 'V' | 'O' | 'N';
export interface RegisterCell { status: CellStatus | null; inTime: string | null; outTime: string | null; lateMinutes: number | null; halfLeave: boolean }
export interface AttendanceRegisterRow {
  employeeId: number; employeeCode: string; employeeName: string; active: boolean; campusName: string | null;
  cells: RegisterCell[];
  totals: { present: number; late: number; leaveDays: number; noCheckIn: number; missingCheckOut: number };
}
export interface RegisterDay { date: string; day: number; weekday: number; notice: { kind: string; name: string } | null; future: boolean }
export interface AttendanceRegister { month: string; from: string; to: string; days: RegisterDay[]; rows: AttendanceRegisterRow[]; truncated: boolean }

export type Params = Record<string, string | number | boolean | null | undefined>;

/** "?a=1&b=x" from the filters that have a value; empty filters are left out. */
export function queryString(params: Params): string {
  const parts = Object.entries(params)
    .filter(([, v]) => v !== null && v !== undefined && v !== '' && v !== false)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v === true ? '1' : String(v))}`);
  return parts.length === 0 ? '' : `?${parts.join('&')}`;
}

export const reportKeys = { all: ['leave', 'reports'] as const, one: (name: string, params: Params) => ['leave', 'reports', name, params] as const };

export const useReport = <T,>(name: 'register' | 'monthly' | 'on-leave' | 'attendance-register', params: Params | null) =>
  useQuery({
    queryKey: reportKeys.one(name, params ?? {}),
    queryFn: () => adminGet<T>(`/leave/reports/${name}${queryString(params ?? {})}`),
    enabled: params !== null,
    retry: false,
  });
