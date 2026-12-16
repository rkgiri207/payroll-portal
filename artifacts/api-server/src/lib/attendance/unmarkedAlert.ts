import type { ServiceDeps } from './attendanceService';
import { withTransaction, type Queryable } from './db';
import { listUnmarked } from './adminStore';
import { portalBaseUrl, queueUnmarkedAlert } from './alerts';
import type { AttendanceSettings } from './settings';
import { timeToMinutes, type IstParts } from './time';

/** The alert is only sent in the hour and a half after the chosen time, so a late deploy or a long outage never sends it at 4 PM. */
export const UNMARKED_WINDOW_MINUTES = 90;
/** Names shown in one message; the rest are counted. The dashboard has the whole list. */
export const MAX_NAMES = 8;

/** "Main Campus: Asha, Ravi; North Campus: Meena", at most `max` names in all, then "and N more". */
export function formatUnmarkedList(people: { employeeName: string; campusName: string }[], max = MAX_NAMES): string {
  if (people.length === 0) return 'None';
  const shown = people.slice(0, max);
  const byCampus = new Map<string, string[]>();
  for (const p of shown) byCampus.set(p.campusName, [...(byCampus.get(p.campusName) ?? []), p.employeeName]);
  const text = [...byCampus.entries()].map(([campus, names]) => `${campus}: ${names.join(', ')}`).join('; ');
  const more = people.length - shown.length;
  return more > 0 ? `${text} and ${more} more` : text;
}

/** Whether `minuteOfDay` is inside the sending window for a setting such as "10:00". 'off' never is. */
export function inUnmarkedWindow(setting: string, minuteOfDay: number): boolean {
  if (!/^\d\d:\d\d$/.test(setting)) return false;
  const start = timeToMinutes(setting);
  return minuteOfDay >= start && minuteOfDay < start + UNMARKED_WINDOW_MINUTES;
}

/** People with an approved permission that has not ended yet: they may arrive later, so they are not "missing" yet. */
async function onPermissionUntilLater(q: Queryable, workDate: string, nowMinute: number): Promise<Set<number>> {
  const { rows } = await q.query<{ employee_id: number; end_time: string }>(
    `select employee_id, end_time::text as end_time from permission_requests where permission_date = $1::date and status = 'APPROVED'`,
    [workDate],
  );
  return new Set(rows.filter(r => timeToMinutes(r.end_time) > nowMinute).map(r => r.employee_id));
}

/**
 * Once a day, after the chosen time, tell the Director who has not checked IN yet. Nothing is sent when nobody is missing.
 * The idempotency key holds the date, so repeated sweeps never send it twice.
 */
export async function maybeQueueUnmarkedAlert(deps: ServiceDeps, settings: AttendanceSettings, ist: IstParts): Promise<boolean> {
  if (!settings.directorWhatsapp || !inUnmarkedWindow(settings.unmarkedAlertTime, ist.minuteOfDay)) return false;
  const waiting = await listUnmarked(deps.pool, ist.workDate, ist.weekday, 300, ist.minuteOfDay);
  const later = await onPermissionUntilLater(deps.pool, ist.workDate, ist.minuteOfDay);
  const missing = waiting.filter(p => !later.has(p.employeeId));
  if (missing.length === 0) return false;
  return withTransaction(deps.pool, q => queueUnmarkedAlert(q, {
    settings, baseUrl: portalBaseUrl(settings, deps.env), at: deps.now(), count: missing.length,
    list: formatUnmarkedList(missing), idempotencyKey: `unmarked:${ist.workDate}`,
  }));
}
