/** Wording and grouping for the Director's "mark all days present" screen. */

export interface PlanEntry {
  date: string; employeeId: number; name: string; code: string; campusId: number; action: 'MARK' | 'SKIP'; reason: string | null;
  inTime: string | null; outTime: string | null;
}
export interface BulkPlan { entries: PlanEntry[]; marked: number; skipped: number; people: number }

const WEEKDAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTH = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "Tue 01 Dec". A fixed list, so the wording never depends on the browser's locale. */
export const dayLabel = (date: string): string => {
  const weekday = WEEKDAY[new Date(`${date}T00:00:00Z`).getUTCDay()];
  return `${weekday} ${date.slice(8, 10)} ${MONTH[Number(date.slice(5, 7)) - 1]}`;
};

export const daysWord = (n: number): string => `${n} ${n === 1 ? 'day' : 'days'}`;

/** What happens on a day, in words. */
export const entryText = (e: PlanEntry): string =>
  e.action === 'MARK' ? `Marked present ${e.inTime}${e.outTime ? ` to ${e.outTime}` : ' (in only)'}` : `Skipped: ${e.reason}`;

export interface PersonSummary { employeeId: number; name: string; code: string; marked: number; skipped: number; reasons: string[] }

/** One line for each person: how many days are marked and the reasons for the others. */
export function byPerson(entries: PlanEntry[]): PersonSummary[] {
  const people = new Map<number, PersonSummary>();
  for (const e of entries) {
    const p = people.get(e.employeeId) ?? { employeeId: e.employeeId, name: e.name, code: e.code, marked: 0, skipped: 0, reasons: [] };
    if (e.action === 'MARK') p.marked += 1;
    else { p.skipped += 1; if (e.reason && !p.reasons.includes(e.reason)) p.reasons.push(e.reason); }
    people.set(e.employeeId, p);
  }
  return [...people.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export const markButtonText = (marked: number): string => `Mark ${daysWord(marked)} present`;
