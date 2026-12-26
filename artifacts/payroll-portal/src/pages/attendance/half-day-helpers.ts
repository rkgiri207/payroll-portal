import type { Shift } from './api';

export interface HalfDayPlan { campusId: number; campusName: string; groupId: number; groupName: string; weekdays: number[]; dates: string[]; normal: string | null }
export interface HalfDayPreview { blockers: string[]; warnings: string[]; plans: HalfDayPlan[]; people: number }

const toMinutes = (t: string): number => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const toTime = (m: number): string => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

/** A day later than a 'YYYY-MM-DD' date (the dialog starts on tomorrow, since today's timings have usually begun). */
export function nextDay(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

/** The times to start from: the login, grace of the shift in use, and a logout halfway through the day (to the nearest 5 minutes). */
export function halfDayDefaults(current: Pick<Shift, 'loginTime' | 'logoutTime' | 'graceMinutes'> | null): { loginTime: string; logoutTime: string; graceMinutes: string } {
  if (!current) return { loginTime: '09:00', logoutTime: '12:30', graceMinutes: '10' };
  const mid = Math.round((toMinutes(current.loginTime) + toMinutes(current.logoutTime)) / 2 / 5) * 5;
  return { loginTime: current.loginTime.slice(0, 5), logoutTime: toTime(mid), graceMinutes: String(current.graceMinutes) };
}

export function halfDayBody(form: { campusIds: number[]; startDate: string; endDate: string; loginTime: string; logoutTime: string; graceMinutes: string }) {
  return { campusIds: form.campusIds, startDate: form.startDate, endDate: form.endDate || form.startDate, loginTime: form.loginTime, logoutTime: form.logoutTime, graceMinutes: form.graceMinutes };
}

/** What the "Starts on" cell shows: a half-day entry has dates, not just a start. */
export const startsText = (s: Pick<Shift, 'effectiveFrom' | 'endDate' | 'halfDay'>): string =>
  s.halfDay && s.endDate && s.endDate !== s.effectiveFrom ? `${s.effectiveFrom} to ${s.endDate}` : s.effectiveFrom;
