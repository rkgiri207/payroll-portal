import type { MonthDay } from './api';
import { checkInRate, rateTone, type Tone } from './dashboard-stats';
import { shiftMonth } from './leave-calendar';

/** The month-at-a-glance view: what each day shows, and the month's totals. Pure, so every rule is easy to check. */

export interface DayCell {
  /** A day nobody was expected on (a holiday, a weekly off, no shift): shown as "Off". */
  off: boolean;
  /** The check-in rate, or null when nobody was expected. */
  rate: number | null;
  tone: Tone;
}

export function dayCell(d: Pick<MonthDay, 'expected' | 'present' | 'onLeave'>): DayCell {
  const rate = checkInRate({ expected: d.expected, present: Math.min(d.present, d.expected) });
  const off = d.expected === 0 && d.present === 0 && d.onLeave === 0;
  return { off, rate, tone: off ? 'neutral' : rateTone(rate) };
}

export interface MonthTotals {
  /** Days with somebody expected. */
  workingDays: number;
  /** Of everyone expected across the month, the share who checked in. null when nobody was expected. */
  averageRate: number | null;
  lateArrivals: number;
  /** Person-days of approved full-day leave. */
  leaveDays: number;
  /** Person-days expected but with no check-in so far. Not absences: a person decides. */
  noCheckIn: number;
}

export function monthTotals(days: MonthDay[]): MonthTotals {
  const working = days.filter(d => d.expected > 0);
  const expected = working.reduce((s, d) => s + d.expected, 0);
  const came = working.reduce((s, d) => s + Math.min(d.present, d.expected), 0);
  return {
    workingDays: working.length,
    averageRate: expected === 0 ? null : Math.round((came / expected) * 100),
    lateArrivals: days.reduce((s, d) => s + d.late, 0),
    leaveDays: days.reduce((s, d) => s + d.onLeave, 0),
    noCheckIn: days.reduce((s, d) => s + d.unmarked, 0),
  };
}

/** Can the month before / after be shown? Months before the first are allowed; the future is not. */
export const canGoForward = (month: string, today: string): boolean => shiftMonth(month, 1) <= today.slice(0, 7);

/** Step a date by days in India-independent calendar terms ("2026-03-01" - 1 = "2026-02-28"). */
export function stepDate(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
