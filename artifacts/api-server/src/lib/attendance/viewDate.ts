import { isValidDate } from './adminValidation';
import { addDays } from '../leave/calendar';
import { MAX_LOOKBACK_DAYS } from './dayViews';

/**
 * The day the dashboard shows: the date asked for if it is a real date, not in the future and not
 * absurdly far back; otherwise today.
 */
export function pickViewDate(asked: unknown, today: string): string {
  if (!isValidDate(asked)) return today;
  if (asked > today) return today;
  if (asked < addDays(today, -MAX_LOOKBACK_DAYS)) return today;
  return asked;
}
