import type { CalendarLeave } from './api';
import { dayMonth, weekdayShort } from './dashboard-stats';

/** The month calendar on the dashboard and the lists next to it. Pure, so every rule is easy to check. */

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** "December 2026" for "2026-12". */
export const monthLabel = (month: string): string => `${MONTHS[Number(month.slice(5, 7)) - 1]} ${month.slice(0, 4)}`;

/** "2026-12" moved by a number of months (negative goes back). */
export function shiftMonth(month: string, delta: number): string {
  const index = Number(month.slice(0, 4)) * 12 + (Number(month.slice(5, 7)) - 1) + delta;
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, '0')}`;
}

/** Every month from the first date to the last date, oldest first. */
export function windowMonths(from: string, to: string): string[] {
  const out: string[] = [];
  for (let m = from.slice(0, 7); m <= to.slice(0, 7) && out.length < 24; m = shiftMonth(m, 1)) out.push(m);
  return out;
}

/** The weeks of a month, Sunday first. Days outside the month are null, so every week has seven cells. */
export function monthGrid(month: string): (string | null)[][] {
  const first = new Date(`${month}-01T00:00:00Z`);
  const lead = first.getUTCDay();
  const length = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate();
  const cells: (string | null)[] = [
    ...Array.from({ length: lead }, () => null),
    ...Array.from({ length }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`),
  ];
  while (cells.length % 7 !== 0) cells.push(null);
  return Array.from({ length: cells.length / 7 }, (_, w) => cells.slice(w * 7, w * 7 + 7));
}

/** Who is on leave on each date. */
export function peopleByDate(items: CalendarLeave[]): Map<string, CalendarLeave[]> {
  const map = new Map<string, CalendarLeave[]>();
  for (const item of items) map.set(item.date, [...(map.get(item.date) ?? []), item]);
  return map;
}

/** How many different people are away on a date (two half-days by one person count once). */
export const distinctPeople = (people: CalendarLeave[] | undefined): number => new Set((people ?? []).map(p => p.employeeId)).size;

/** "03 Dec" for one day, "03 Dec to 05 Dec" for a range. */
export const rangeText = (start: string, end: string): string => (start === end ? dayMonth(start) : `${dayMonth(start)} to ${dayMonth(end)}`);

/** "Thu 03 Dec". */
export const dayLabel = (date: string): string => `${weekdayShort(date)} ${dayMonth(date)}`;

export interface UpcomingLeave {
  employeeId: number; employeeCode: string; employeeName: string; leaveType: string; halfDay: boolean; dayMode?: 'FULL' | 'FIRST_HALF' | 'SECOND_HALF';
  startDate: string; endDate: string;
  /** The first day after today that this leave covers. */
  nextDate: string;
}

/**
 * Leave that still has days to come: one row per leave request (not per day), with its whole date range,
 * soonest first. A leave that ends today is not "upcoming".
 */
export function upcomingLeaves(items: CalendarLeave[], today: string): UpcomingLeave[] {
  const groups = new Map<string, UpcomingLeave>();
  for (const i of items) {
    if (i.date <= today) continue;
    const key = [i.employeeId, i.startDate, i.endDate, i.leaveType, i.halfDay].join('|');
    const existing = groups.get(key);
    if (!existing) {
      groups.set(key, {
        employeeId: i.employeeId, employeeCode: i.employeeCode, employeeName: i.employeeName, leaveType: i.leaveType, halfDay: i.halfDay, dayMode: i.dayMode,
        startDate: i.startDate, endDate: i.endDate, nextDate: i.date,
      });
    } else if (i.date < existing.nextDate) existing.nextDate = i.date;
  }
  return [...groups.values()].sort((a, b) => a.nextDate.localeCompare(b.nextDate) || a.employeeName.localeCompare(b.employeeName));
}
