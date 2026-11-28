import { dayMonth } from './dashboard-stats';
import { monthName } from './holiday-helpers';
import { shiftMonth } from './leave-calendar';
import type { OnLeaveRow } from './report-api';

/** Small rules behind the reports screen. Pure, so they are easy to check. */

export const MAX_RANGE_DAYS = 366;

const MS_PER_DAY = 86_400_000;
export const daysBetween = (from: string, to: string): number =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / MS_PER_DAY) + 1;

/** Why a pair of dates cannot be used, or null when they are fine. */
export function rangeProblem(from: string, to: string): string | null {
  if (!from || !to) return 'Choose both dates.';
  if (to < from) return 'The last date is before the first date.';
  if (daysBetween(from, to) > MAX_RANGE_DAYS) return `Choose at most ${MAX_RANGE_DAYS} days at a time.`;
  return null;
}

/** The academic year running on a date, else the newest. */
export function defaultYearId(years: { id: number; startDate: string; endDate: string }[], today: string): number | null {
  return (years.find(y => y.startDate <= today && today <= y.endDate) ?? years[0])?.id ?? null;
}

/** The month before today's, which is usually the one being reported on. In January that is December of last year. */
export const previousMonth = (today: string): string => shiftMonth(today.slice(0, 7), -1);

/** First and last day of today's month: a sensible starting period for the leave list. */
export function thisMonthRange(today: string): { from: string; to: string } {
  const last = new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)), 0)).getUTCDate();
  return { from: `${today.slice(0, 7)}-01`, to: `${today.slice(0, 7)}-${String(last).padStart(2, '0')}` };
}

/** The months a dropdown offers: the academic year's months, so the viewer never types a date. */
export { yearMonths } from './holiday-helpers';
export const monthText = (month: string): string => monthName(month);

export const DAY_MODE_TEXT: Record<OnLeaveRow['dayMode'], string> = { FULL: 'Full day', FIRST_HALF: 'First half', SECOND_HALF: 'Second half' };

export const leaveRangeText = (start: string, end: string): string => (start === end ? dayMonth(start) : `${dayMonth(start)} to ${dayMonth(end)}`);

/** "1 row" / "12 rows". */
export const rowsText = (n: number): string => `${n} row${n === 1 ? '' : 's'}`;
