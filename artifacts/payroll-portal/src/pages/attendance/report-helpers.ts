import { dayMonth } from './dashboard-stats';
import { monthName } from './holiday-helpers';
import { shiftMonth } from './leave-calendar';
import type { CellStatus, OnLeaveRow, RegisterCell, RegisterDay } from './report-api';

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

// ── The daily attendance register ────────────────────────────────────────────
/** The letter in a day's box: P, L, V, O or N, with a half mark when part of the day is approved leave. */
export const cellText = (c: RegisterCell): string => (c.status === null ? '' : `${c.status === 'O' ? '\u00b7' : c.status}${c.halfLeave ? '\u00bd' : ''}`);

export const CELL_CLASS: Record<CellStatus, string> = {
  P: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
  L: 'bg-amber-500/25 text-amber-800 dark:text-amber-300',
  V: 'bg-sky-500/20 text-sky-800 dark:text-sky-300',
  N: 'bg-red-500/15 text-red-700 dark:text-red-300',
  O: 'text-muted-foreground/60',
};

export const STATUS_WORDS: Record<CellStatus, string> = { P: 'Checked in on time', L: 'Checked in late', V: 'On approved leave', N: 'Expected, no check-in', O: 'Not a working day' };

const WEEKDAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** What a box says when you hover over it or use a screen reader: the day, the status and the times. */
export function cellTitle(c: RegisterCell, d: RegisterDay): string {
  const head = `${WEEKDAY[d.weekday]} ${d.date.slice(8, 10)}`;
  if (c.status === null) return `${head}: still to come`;
  const parts = [STATUS_WORDS[c.status]];
  if (c.status === 'L' && c.lateMinutes) parts.push(`${c.lateMinutes} minutes late`);
  if (c.inTime) parts.push(`in ${c.inTime}`);
  if (c.inTime) parts.push(c.outTime ? `out ${c.outTime}` : 'no check-out');
  if (c.halfLeave) parts.push('half a day of approved leave');
  if (c.status === 'O' && d.notice) parts.push(d.notice.name);
  return `${head}: ${parts.join(', ')}`;
}
