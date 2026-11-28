import { isValidDate } from '../attendance/adminValidation';
import { datesBetween } from './calendar';

/** Checks for the report screens' inputs. Pure, so they are easy to test. */

export type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

export const MAX_DAYS = 366;

export const cleanSearch = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 60) : null);

export const isMonth = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(v);

export function onLeaveParams(query: Record<string, unknown>): Parsed<{ from: string; to: string; includePending: boolean; search: string | null }> {
  if (!isValidDate(query.from) || !isValidDate(query.to)) return { ok: false, error: 'Choose both dates' };
  if (query.to < query.from) return { ok: false, error: 'The last date is before the first date' };
  if (datesBetween(query.from, query.to).length > MAX_DAYS) return { ok: false, error: `Choose at most ${MAX_DAYS} days at a time` };
  return { ok: true, value: { from: query.from, to: query.to, includePending: query.pending === '1' || query.pending === 'true', search: cleanSearch(query.search) } };
}
