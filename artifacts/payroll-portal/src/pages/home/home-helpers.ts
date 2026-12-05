import type { FeedEvent, UnmarkedEmployee } from '../attendance/api';

/** What the home page shows, worked out from data the app already has. Pure, so each rule is easy to check. */

export type AttentionTone = 'hot' | 'warm' | 'calm';
export interface AttentionItem { key: string; count: number; label: string; href: string; action: string; tone: AttentionTone }

export interface AttentionInput {
  pendingLeave?: number; pendingPermission?: number; pendingReview?: number; failedReplies?: number; bankMissing?: number | null; draftOpen?: boolean | null;
  openExceptions?: number;
}

/** Only things waiting for someone to act. Undefined means "this person cannot see it", so it is left out. */
export function attentionItems(i: AttentionInput): AttentionItem[] {
  const rows: AttentionItem[] = [];
  const add = (key: string, count: number | undefined | null, label: string, href: string, action: string, tone: AttentionTone) => {
    if (count !== undefined && count !== null && count > 0) rows.push({ key, count, label, href, action, tone });
  };
  add('leave', i.pendingLeave, i.pendingLeave === 1 ? 'Leave request to approve' : 'Leave requests to approve', '/leave/requests', 'Open requests', 'warm');
  add('permission', i.pendingPermission, i.pendingPermission === 1 ? 'Permission request' : 'Permission requests', '/leave/requests', 'Open requests', 'warm');
  add('review', i.pendingReview, 'Attendance to review', '/attendance', 'Review', 'calm');
  add('exceptions', i.openExceptions, i.openExceptions === 1 ? 'Open exception' : 'Open exceptions', '/attendance', 'Review', 'calm');
  add('replies', i.failedReplies, i.failedReplies === 1 ? 'WhatsApp reply failed' : 'WhatsApp replies failed', '/attendance/messages', 'See messages', 'hot');
  add('bank', i.bankMissing, i.bankMissing === 1 ? 'Person without bank details' : 'People without bank details', '/payroll-calc', 'Fix in the calculator', 'warm');
  if (i.draftOpen) rows.push({ key: 'draft', count: 1, label: 'Payroll sheet still a draft', href: '/payroll-calc', action: 'Continue', tone: 'calm' });
  return rows;
}

export interface CampusPeople { late: { id: number; name: string; at: string; minutes: number | null }[]; unmarked: { id: number; name: string; code: string }[] }

/** Who is late and who has not checked in, for one campus. Only the first check-in of the day counts. */
export function campusPeople(campusName: string, feed: FeedEvent[], unmarked: UnmarkedEmployee[]): CampusPeople {
  const seen = new Set<number>();
  const late: CampusPeople['late'] = [];
  for (const e of [...feed].sort((a, b) => a.serverTs.localeCompare(b.serverTs))) {
    if (e.eventType !== 'IN' || e.campusName !== campusName || seen.has(e.employeeId)) continue;
    seen.add(e.employeeId);
    if (e.punctuality === 'LATE') late.push({ id: e.employeeId, name: e.employeeName, at: e.serverTs, minutes: e.lateMinutes });
  }
  return {
    late,
    unmarked: unmarked.filter(u => u.campusName === campusName).map(u => ({ id: u.employeeId, name: u.employeeName, code: u.employeeCode })),
  };
}

export function greeting(hour: number): string {
  if (hour < 12) return 'Good morning';
  if (hour < 17) return 'Good afternoon';
  return 'Good evening';
}

export type PayrollStep = 'SETUP' | 'MAKE' | 'CHECK' | 'BANK' | 'FINAL';
export const PAYROLL_STEPS: { key: PayrollStep; label: string }[] = [
  { key: 'SETUP', label: 'Salaries set' }, { key: 'MAKE', label: 'Sheet made' }, { key: 'CHECK', label: 'Check the sheet' }, { key: 'BANK', label: 'Bank file' }, { key: 'FINAL', label: 'Finalise' },
];

/** Where the month's payroll stands: no sheet yet, a draft being checked, or finalised. */
export function payrollStepIndex(draft: { status: string } | null | undefined, salariesSet: boolean): number {
  if (draft?.status === 'FINALISED') return 5;
  if (draft) return 2; // the sheet exists; the person is checking it
  return salariesSet ? 1 : 0;
}
