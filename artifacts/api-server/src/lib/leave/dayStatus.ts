import type { Queryable } from '../attendance/db';

export interface DayStatus {
  /** The name of the confirmed holiday or weekly off that closes the campus, or null on a day it works. */
  holiday: string | null;
  /** A confirmed special (compensatory) working day: the campus works whatever the weekday or closures. */
  specialWorking: boolean;
}

/** What the confirmed calendar says about one date at one campus. Draft entries change nothing. */
export async function getDayStatus(q: Queryable, campusId: number, date: string): Promise<DayStatus> {
  const { rows } = await q.query<{ kind: string; name: string }>(
    `select kind, name from holidays
      where status = 'CONFIRMED' and kind in ('HOLIDAY', 'WEEKLY_OFF', 'SPECIAL_WORKING_DAY')
        and $1::date between start_date and end_date and (campus_id is null or campus_id = $2)
      order by id`,
    [date, campusId],
  );
  const specialWorking = rows.some(r => r.kind === 'SPECIAL_WORKING_DAY');
  const closed = rows.find(r => r.kind === 'HOLIDAY' || r.kind === 'WEEKLY_OFF');
  return { holiday: !specialWorking && closed ? closed.name : null, specialWorking };
}
