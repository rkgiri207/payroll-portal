/** Everyone's service ends on 30 April. The server applies it; these only work out what to show. */

/** The 30 April this person's service ends on (never before 2027, when the rule starts). */
export function serviceEndDate(today: string, joiningDate: string | null): string {
  const joined = joiningDate?.slice(0, 10) ?? today;
  const from = joined > today ? joined : today;
  const year = Number(from.slice(0, 4)) + (from.slice(5) > '04-30' ? 1 : 0);
  return `${Math.max(year, 2027)}-04-30`;
}

/** The dashboard reminder runs through April, from 2027. */
export const serviceEndsThisMonth = (today: string): boolean => today.slice(5, 7) === '04' && today >= '2027-04-01';
