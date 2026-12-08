import { useQuery } from '@tanstack/react-query';
import { adminGet } from './api';

export type LeaveStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED';
export type DayMode = 'FULL' | 'FIRST_HALF' | 'SECOND_HALF';

export interface LeaveRequest {
  id: string; status: LeaveStatus; employeeId: number; employeeCode: string; employeeName: string;
  leaveTypeId: number; leaveTypeName: string; academicYearId: number; academicYearLabel: string;
  campusId: number; campusName: string; startDate: string; endDate: string; dayMode: DayMode; reason: string;
  totalDays: number; paidDays: number; lopDays: number; submittedVia: 'WHATSAPP_LINK' | 'MANUAL';
  submittedAt: string; decidedVia: string | null; decidedAt: string | null; decisionNote: string | null;
  cancelledBy: string | null; cancelReason: string | null;
  /** Pending only: what approving now would cost. */
  ifApproved?: RequestDetail['ifApproved'];
  /** Approved with days without pay only: whether they can now be paid. */
  recalculation?: Recalculation;
  /** Pending and approved only: the available paid leave, and whether the type may be changed. */
  changeState?: { available: number; canChange: boolean; why: string | null };
  /** Pending only: the running balance after this person's earlier pending requests. */
  forecast?: {
    earlierDays: number; earlierDate: string | null; remaining: number; leftAfter: number | null;
    paidDays: number | null; lopDays: number | null;
  };
  /** The Director's reason, when this was entered over the campus limit. */
  overLimit?: string;
  /** The latest change of leave type, if there was one. `auto`: paid days were used on approval. */
  typeChange?: { from: string; to: string; at: string; reason: string; auto?: boolean };
}

export interface TypeOption {
  typeId: number; name: string; tracksBalance: boolean; balance: number; paidDays: number; lopDays: number; balanceAfter: number; why: string | null;
}

export type Recalculation =
  | { possible: true; paidDays: number; lopDays: number; extraDays: number; balance: number; balanceAfter: number }
  | { possible: false; why: string };

export type StatusCounts = Record<LeaveStatus, number>;

export interface RequestDetail {
  request: LeaveRequest;
  days: { date: string; fraction: number; campusName: string }[];
  /** What approving would do right now. null once the request is no longer pending. */
  ifApproved: { ok: true; paidDays: number; lopDays: number; balance: number; usable?: number; paidFrom?: { typeId: number; name: string } } | { ok: false; balance: number; message: string } | null;
}

export interface Preview {
  ok: true;
  plan: { days: { date: string; campusId: number; fraction: number }[]; totalDays: number; paidDays: number; lopDays: number; campusId: number };
  yearLabel: string; leaveType: string; availableBalance: number;
}

export interface FullDates {
  cap: number;
  full: { date: string; campusName: string; people: { name: string; status: 'PENDING' | 'APPROVED' }[] }[];
}

export const requestKeys = {
  all: ['leave', 'requests'] as const,
  list: (status: string, yearId: number | null) => ['leave', 'requests', 'list', status, yearId] as const,
  detail: (id: string) => ['leave', 'requests', 'detail', id] as const,
};

export const useLeaveRequests = (status: LeaveStatus | 'ALL', yearId: number | null) =>
  useQuery({
    queryKey: requestKeys.list(status, yearId),
    queryFn: () => {
      const params = new URLSearchParams();
      if (status !== 'ALL') params.set('status', status);
      if (yearId !== null) params.set('yearId', String(yearId));
      return adminGet<{ requests: LeaveRequest[]; counts: StatusCounts }>(`/leave/requests?${params}`);
    },
    refetchInterval: 30_000, // a new request from WhatsApp appears without a refresh
    retry: false,
  });

export const useRequestDetail = (id: string | null) =>
  useQuery({
    queryKey: requestKeys.detail(id ?? ''),
    queryFn: () => adminGet<RequestDetail>(`/leave/requests/${id}`),
    enabled: id !== null,
    retry: false,
  });
