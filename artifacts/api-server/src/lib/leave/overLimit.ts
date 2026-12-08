/**
 * The campus limit as the Director sees it: which requested dates are already full and who is on them, and
 * which requests the Director entered over the limit.
 */
import type { Queryable } from '../attendance/db';

export interface FullDay {
  date: string; campusName: string;
  people: { name: string; status: 'PENDING' | 'APPROVED' }[];
}

export async function fullDays(q: Queryable, days: { campusId: number; date: string }[], cap: number): Promise<FullDay[]> {
  const { rows } = await q.query<{ leave_date: string; campus_name: string; employee_name: string; status: 'PENDING' | 'APPROVED' }>(
    `select to_char(d.leave_date, 'YYYY-MM-DD') as leave_date, c.name as campus_name, e.employee_name, r.status
       from (select unnest($1::int[]) as campus_id, unnest($2::text[])::date as leave_date) w
       join leave_request_days d on d.campus_id = w.campus_id and d.leave_date = w.leave_date and d.counts_toward_cap
       join leave_requests r on r.id = d.request_id
       join employees e on e.id = d.employee_id
       join campuses c on c.id = d.campus_id
      order by d.leave_date, c.name, r.submitted_at, e.employee_name`,
    [days.map(d => d.campusId), days.map(d => d.date)],
  );
  const out = new Map<string, FullDay>();
  for (const r of rows) {
    const key = `${r.leave_date}:${r.campus_name}`;
    if (!out.has(key)) out.set(key, { date: r.leave_date, campusName: r.campus_name, people: [] });
    out.get(key)!.people.push({ name: r.employee_name, status: r.status });
  }
  return [...out.values()].filter(day => day.people.length >= cap);
}

/** The Director's reason for each of these requests that was entered over the limit. */
export async function overLimitReasons(q: Queryable, ids: string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const { rows } = await q.query<{ entity_id: string; reason: string }>(
    `select entity_id, reason from attendance_audit_log
      where entity_type = 'leave_request' and action = 'LEAVE_OVER_LIMIT' and entity_id = any($1::text[])`,
    [ids],
  );
  return new Map(rows.map(r => [r.entity_id, r.reason]));
}
