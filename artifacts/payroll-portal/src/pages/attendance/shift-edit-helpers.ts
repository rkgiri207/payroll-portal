import type { Shift, ShiftChangePreview, ShiftLock } from './api';

/** The next calendar day, for "YYYY-MM-DD" (done in UTC so the time zone of the browser cannot shift it). */
export function nextDay(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

/** Where the "starts on" date begins: a shift that can still be edited keeps its date; a started one proposes tomorrow. */
export function defaultStart(lock: ShiftLock | undefined, shift: Shift, today: string): string {
  if (lock && !lock.locked) return shift.effectiveFrom < today ? today : shift.effectiveFrom;
  return nextDay(today);
}

export interface ShiftForm { loginTime: string; logoutTime: string; grace: string; days: number[]; from: string }

export const formOf = (shift: Shift, lock: ShiftLock | undefined, today: string): ShiftForm => ({
  loginTime: shift.loginTime, logoutTime: shift.logoutTime, grace: String(shift.graceMinutes), days: [...shift.weekdays], from: defaultStart(lock, shift, today),
});

/** The request body for both the review and the save. */
export const bodyOf = (f: ShiftForm) => ({ loginTime: f.loginTime, logoutTime: f.logoutTime, graceMinutes: f.grace, weekdays: f.days, effectiveFrom: f.from });

export const sameForm = (a: ShiftForm, b: ShiftForm): boolean =>
  a.loginTime === b.loginTime && a.logoutTime === b.logoutTime && a.grace === b.grace && a.from === b.from
  && [...a.days].sort().join() === [...b.days].sort().join();

/** Whether the Save button is available, and if not, why. */
export function saveState(preview: ShiftChangePreview | null, acknowledged: boolean): { canSave: boolean; reason: string | null } {
  if (!preview) return { canSave: false, reason: 'Review the change first.' };
  if (preview.blockers.length > 0) return { canSave: false, reason: 'Fix the problems above first.' };
  if (preview.warnings.length > 0 && !acknowledged) return { canSave: false, reason: 'Tick the box to confirm you have read the warnings.' };
  return { canSave: true, reason: null };
}

export const modeTitle = (mode: ShiftChangePreview['mode'] | null, lock: ShiftLock | undefined): string =>
  (mode ?? (lock?.locked ? 'NEW_VERSION' : 'EDIT')) === 'EDIT' ? 'Edit this shift' : 'Change this shift from a date';
