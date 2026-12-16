import type { FeedEvent, OnLeaveItem, UnmarkedEmployee } from '../attendance/api';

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

export interface HalfDayPerson { id: number; name: string; label: 'On leave (morning)' | 'On leave (afternoon)' }

/** People on approved half-day leave today at one campus, for the list under the campus row. */
export function halfDayLeave(campusName: string, onLeave: OnLeaveItem[]): HalfDayPerson[] {
  return onLeave
    .filter(p => p.campusName === campusName && p.halfDay && p.dayMode !== 'FULL')
    .map(p => ({ id: p.employeeId, name: p.employeeName, label: p.dayMode === 'SECOND_HALF' ? 'On leave (afternoon)' as const : 'On leave (morning)' as const }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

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

// ── Coming up ─────────────────────────────────────────────────────────────────
export interface UpcomingHoliday { name: string; kind: string; startDate: string; endDate: string }
export interface UpcomingLeave { employeeId: number; employeeName?: string; startDate: string; endDate: string; dayMode?: 'FULL' | 'FIRST_HALF' | 'SECOND_HALF' }
export interface ComingRow { key: string; title: string; when: string; pill: string; tone: 'warn' | 'neutral'; href: string; sort: string }

const addDaysIso = (iso: string, n: number): string => {
  const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10);
};
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
/** "Wed 9 Dec" */
export const shortDay = (iso: string): string => {
  const d = new Date(`${iso}T00:00:00Z`);
  return `${WEEKDAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
};

/** Names when they are known: "Asha K", "Asha K and Ravi S", "Asha K, Ravi S and 2 more". Falls back to a count. */
export function leaveTitle(names: (string | undefined)[]): string {
  const known = names.filter((n): n is string => Boolean(n?.trim())).map(n => n.trim());
  if (known.length !== names.length || known.length === 0) return `${names.length} ${names.length === 1 ? 'person' : 'people'} on approved leave`;
  const shown = known.slice(0, 3);
  const more = known.length - shown.length;
  const list = more > 0 ? `${shown.join(', ')} and ${more} more` : shown.length > 1 ? `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}` : shown[0]!;
  return `${list} on approved leave`;
}

/** What is coming in the next 14 days: holidays, people about to start leave, and payroll not yet finalised. */
export function comingUp(input: {
  today: string; holidays: UpcomingHoliday[]; leaves: UpcomingLeave[];
  payroll: { monthName: string; finalised: boolean } | null;
}): ComingRow[] {
  const end = addDaysIso(input.today, 14);
  const rows: ComingRow[] = [];
  if (input.payroll && !input.payroll.finalised) {
    rows.push({ key: 'payroll', title: `${input.payroll.monthName} payroll is not finalised yet`, when: 'Open the payroll calculator to finish it', pill: 'Reminder', tone: 'warn', href: '/payroll-calc', sort: '0' });
  }
  for (const h of input.holidays) {
    const started = h.startDate <= input.today;
    const range = h.endDate === h.startDate ? shortDay(h.startDate) : started ? `until ${shortDay(h.endDate)}` : `${shortDay(h.startDate)} to ${shortDay(h.endDate)}`;
    rows.push({ key: `h${h.startDate}${h.name}`, title: h.name, when: started && h.endDate !== h.startDate ? `On now, ${range}` : range, pill: h.kind === 'VACATION' ? 'Vacation' : 'Holiday', tone: 'neutral', href: '/leave/calendar', sort: `1${h.startDate > input.today ? h.startDate : input.today}` });
  }
  const byStart = new Map<string, Map<number, string | undefined>>();
  for (const l of input.leaves) {
    if (l.startDate <= input.today || l.startDate > end) continue;
    const set = byStart.get(l.startDate) ?? new Map<number, string | undefined>(); set.set(l.employeeId, l.employeeName && l.dayMode === 'FIRST_HALF' ? `${l.employeeName} (morning half)` : l.employeeName && l.dayMode === 'SECOND_HALF' ? `${l.employeeName} (afternoon half)` : l.employeeName); byStart.set(l.startDate, set);
  }
  for (const [date, set] of [...byStart.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    rows.push({ key: `l${date}`, title: leaveTitle([...set.values()]), when: `from ${shortDay(date)}`, pill: 'Leave', tone: 'neutral', href: '/leave/requests', sort: `1${date}` });
  }
  return rows.sort((a, b) => a.sort.localeCompare(b.sort));
}
