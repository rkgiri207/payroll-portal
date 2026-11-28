import type { HolidayKind, MonthRow } from './leave-api';

export const KIND_LABELS: Record<HolidayKind, string> = {
  HOLIDAY: 'Holiday',
  VACATION: 'Vacation',
  WEEKLY_OFF: 'Weekly off',
  OPTIONAL: 'Optional',
  SPECIAL_WORKING_DAY: 'Special working day',
};

export const KIND_HELP: Record<HolidayKind, string> = {
  HOLIDAY: 'Closed for all staff.',
  VACATION: 'School vacation. Staff marked "reports during vacations" still work.',
  WEEKLY_OFF: 'An extra weekly off such as a second Saturday. Closed for all staff.',
  OPTIONAL: 'For information only. Never closes a day.',
  SPECIAL_WORKING_DAY: 'A normally-off day (such as a Sunday) that is worked.',
};

// A fixed list of short month names, the same as the WhatsApp messages use. The browser's own
// formatting varies (British English writes "Sept"), which would make a screen disagree with a message.
const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAY = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', weekday: 'short' });
const MONTH = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', month: 'long', year: 'numeric' });

// Dates are plain YYYY-MM-DD text; parsing them as UTC keeps every time zone on the same day.
const utc = (date: string) => new Date(`${date}T00:00:00Z`);

export const formatDay = (date: string) => `${date.slice(8, 10)} ${SHORT_MONTHS[Number(date.slice(5, 7)) - 1]} ${date.slice(0, 4)}`;
export const weekdayName = (date: string) => WEEKDAY.format(utc(date));
export const monthName = (month: string) => MONTH.format(utc(`${month}-01`));

/** "02 Oct 2026" for one day, "12 Oct 2026 to 21 Oct 2026" for a range. */
export function formatRange(start: string, end: string): string {
  return start === end ? formatDay(start) : `${formatDay(start)} to ${formatDay(end)}`;
}

/** Weekday for a single day; for a range, both end weekdays ("Mon to Wed"). */
export function weekdayRange(start: string, end: string): string {
  return start === end ? weekdayName(start) : `${weekdayName(start)} to ${weekdayName(end)}`;
}

/** What the confirm step should warn about, in plain words. Empty when everything checks out. */
export function mismatchSummary(months: MonthRow[]): string[] {
  return months
    .filter(m => m.matches === false)
    .map(m => `${monthName(m.month)}: ${m.workingDays} working days here, ${m.printed} on the official calendar`);
}

export const totalWorkingDays = (months: MonthRow[]) => months.reduce((sum, m) => sum + m.workingDays, 0);

// ── Filtering the list of dates ───────────────────────────────────────────────
export interface HolidayFilters { month: string; kind: string; status: string; search: string }
export const NO_FILTERS: HolidayFilters = { month: 'all', kind: 'all', status: 'all', search: '' };

type Filterable = { name: string; kind: string; status: string; startDate: string; endDate: string };

/** Does any day of the entry fall in this month ("2026-07")? A long vacation matches every month it touches. */
export const touchesMonth = (h: Pick<Filterable, 'startDate' | 'endDate'>, month: string): boolean =>
  h.startDate.slice(0, 7) <= month && month <= h.endDate.slice(0, 7);

export function filterHolidays<T extends Filterable>(items: T[], f: HolidayFilters): T[] {
  const term = f.search.trim().toLowerCase();
  return items.filter(h =>
    (f.month === 'all' || touchesMonth(h, f.month)) &&
    (f.kind === 'all' || h.kind === f.kind) &&
    (f.status === 'all' || h.status === f.status) &&
    (term === '' || h.name.toLowerCase().includes(term)));
}

export const filtersActive = (f: HolidayFilters): boolean =>
  f.month !== 'all' || f.kind !== 'all' || f.status !== 'all' || f.search.trim() !== '';

/** Every month of the academic year in order ("2026-06" to "2027-05"), for the month dropdown. */
export function yearMonths(startDate: string, endDate: string): string[] {
  const out: string[] = [];
  let y = Number(startDate.slice(0, 4));
  let m = Number(startDate.slice(5, 7));
  const last = endDate.slice(0, 7);
  for (let guard = 0; guard < 36; guard += 1) {
    const key = `${y}-${String(m).padStart(2, '0')}`;
    if (key > last) break;
    out.push(key);
    m += 1;
    if (m > 12) { m = 1; y += 1; }
  }
  return out;
}
