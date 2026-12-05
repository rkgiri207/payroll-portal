import { useSyncExternalStore } from 'react';

/** Failures older than this stop counting, so old ones cannot pile up. */
export const FAILURE_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
const KEY = 'seen.failedReplies';
const EVENT = 'seen-changed';

const read = (): number => {
  try { const v = window.localStorage.getItem(KEY); const n = v ? Date.parse(v) : NaN; return Number.isFinite(n) ? n : 0; } catch { return 0; }
};

/** When the messages page was last opened (milliseconds), 0 if never. Updates everywhere the moment it changes. */
export function useFailuresSeenAt(): number {
  return useSyncExternalStore(
    cb => { window.addEventListener(EVENT, cb); window.addEventListener('storage', cb); return () => { window.removeEventListener(EVENT, cb); window.removeEventListener('storage', cb); }; },
    read,
    () => 0,
  );
}

/** Opening the messages page counts every failure so far as seen. */
export function markFailuresSeen(now: Date = new Date()): void {
  try { window.localStorage.setItem(KEY, now.toISOString()); } catch { /* not remembered: the count simply comes back */ }
  window.dispatchEvent(new Event(EVENT));
}

/** Failed replies that are recent and not yet seen. Pure, so the rule is easy to check. */
export function unseenFailures(problems: { status: string; createdAt: string | Date }[], seenAt: number, nowMs: number): number {
  return problems.filter(p => {
    if (p.status !== 'FAILED') return false;
    const t = new Date(p.createdAt).getTime();
    return Number.isFinite(t) && t > seenAt && t >= nowMs - FAILURE_WINDOW_MS;
  }).length;
}
