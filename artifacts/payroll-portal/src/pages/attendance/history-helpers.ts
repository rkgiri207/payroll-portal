import type { DayHistory, MonthStats } from './api';
import { shiftMonth } from './leave-calendar';

/** The rules behind the employee history screen. Pure, so every rule is easy to check. */

/** The Director can correct attendance this many days back, the same limit the server enforces. */
export const CORRECTION_DAYS = 62;

export const stepDays = (date: string, days: number): string => {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

export const withinCorrectionWindow = (date: string, today: string): boolean => date <= today && date >= stepDays(today, -CORRECTION_DAYS);

/** The months a dropdown offers: this month and the 23 before it, newest first. */
export function historyMonths(today: string, count = 24): string[] {
  const current = today.slice(0, 7);
  return Array.from({ length: count }, (_, i) => shiftMonth(current, -i));
}

export type DayAction = 'ADD_IN' | 'ADD_OUT' | 'CORRECT_IN' | 'CORRECT_OUT' | 'CANCEL_IN' | 'CANCEL_OUT';

/**
 * What the Director can do about a day, within the correction window: add the check-in that is missing,
 * add the check-out that is missing, or cancel a record that is wrong (a check-in only once its check-out is gone).
 */
export function dayActions(day: Pick<DayHistory, 'date' | 'future' | 'status' | 'inEventId' | 'outEventId'>, today: string, isDirector: boolean): DayAction[] {
  if (!isDirector || day.future || !withinCorrectionWindow(day.date, today)) return [];
  const out: DayAction[] = [];
  if (!day.inEventId && day.status === 'N') out.push('ADD_IN');
  if (day.inEventId && !day.outEventId) out.push('ADD_OUT');
  if (day.inEventId) out.push('CORRECT_IN');
  if (day.outEventId) out.push('CORRECT_OUT');
  if (day.outEventId) out.push('CANCEL_OUT');
  else if (day.inEventId) out.push('CANCEL_IN');
  return out;
}

export interface StatCard { key: string; label: string; value: string; hint?: string; tone?: 'good' | 'warn' | 'bad' | 'info' }

const days = (n: number) => String(Number(n.toFixed(2)));

/** The cards at the top of the history, in the order the Director reads them. */
export function statCards(s: MonthStats): StatCard[] {
  return [
    { key: 'percent', label: 'Attendance', value: s.attendancePercent === null ? '-' : `${s.attendancePercent}%`, hint: 'of the days expected so far', tone: s.attendancePercent === null ? undefined : s.attendancePercent >= 90 ? 'good' : s.attendancePercent >= 60 ? 'warn' : 'bad' },
    { key: 'working', label: 'Working days', value: String(s.workingDays), hint: 'in the month' },
    { key: 'present', label: 'Present', value: String(s.presentDays), hint: 'days checked in', tone: 'good' },
    { key: 'ontime', label: 'On time', value: String(s.onTimeDays), hint: 'arrivals' },
    { key: 'late', label: 'Late', value: String(s.lateDays), hint: 'arrivals', tone: s.lateDays > 0 ? 'warn' : undefined },
    { key: 'leave', label: 'Approved leave', value: days(s.approvedLeaveDays), hint: s.unpaidLeaveDays > 0 ? `${days(s.unpaidLeaveDays)} of an unpaid type` : 'days', tone: 'info' },
    { key: 'lop', label: 'Without pay', value: days(s.lopDays), hint: 'days beyond the balance' },
    { key: 'nocheckin', label: 'No check-in', value: String(s.noCheckInDays), hint: 'expected days, not an absence', tone: s.noCheckInDays > 0 ? 'warn' : undefined },
    { key: 'missingout', label: 'Missing check-out', value: String(s.missingCheckOuts), hint: 'to review', tone: s.missingCheckOuts > 0 ? 'warn' : undefined },
    { key: 'average', label: 'Average check-in', value: s.averageCheckIn ?? '-', hint: 'India time' },
    { key: 'permissions', label: 'Permissions', value: String(s.permissionCount), hint: 'approved' },
  ];
}

export const ENTRY_TEXT: Record<string, string> = { OPENING: 'Opening balance', CREDIT: 'Credit', DEDUCTION: 'Leave taken', REVERSAL: 'Leave given back', ADJUSTMENT: 'Adjustment', CARRY_FORWARD: 'Carried forward', LAPSE: 'Lapsed', ENCASHMENT: 'Encashed' };

export const SOURCE_WORDS: Record<string, string> = { WHATSAPP_LINK: 'WhatsApp link', MANUAL: 'Entered by the Director' };
export const LOCATION_WORDS: Record<string, string> = { PASSED: 'Verified', MANUAL: 'Entered by hand' };
