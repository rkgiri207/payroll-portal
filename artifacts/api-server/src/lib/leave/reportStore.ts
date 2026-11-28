import type { Queryable } from '../attendance/db';
import { round2 } from './balance';

/**
 * The leave and attendance reports. Read-only. Every number comes straight from the ledger, the
 * requests and the attendance events: nothing here is estimated, and nothing is ever marked absent.
 * Personal reasons for leave are deliberately left out of every report.
 */

export const MAX_REPORT_ROWS = 5000;

/** A search box becomes a safe pattern for ILIKE ("asha" matches names and codes containing it). */
export const searchPattern = (search: string | null): string | null =>
  search && search.trim() ? `%${search.trim().slice(0, 60).replace(/[%_\\]/g, m => `\\${m}`)}%` : null;

// ── Leave register ───────────────────────────────────────────────────────────

export interface RegisterRow {
  employeeId: number; employeeCode: string; employeeName: string; active: boolean; campusName: string | null;
  leaveTypeId: number; leaveType: string;
  /** What the employee started the year with: an opening balance entered at go-live, and days carried in from last year. */
  opening: number;
  /** Credited by the monthly or yearly accrual. */
  credited: number;
  /** Any other change by a person (corrections), up or down. */
  adjustments: number;
  /** Days used by approved leave (a cancelled leave gives them back). */
  taken: number;
  /** Of the approved leave, the days that were without pay because the balance ran out. */
  lop: number;
  encashed: number;
  lapsed: number;
  /** Moved to the next academic year when this year was closed. */
  carriedOut: number;
  /** Opening + credited + adjustments - taken - encashed - lapsed - carried out. Always the ledger's own total. */
  closing: number;
}

export interface RegisterTotals { leaveType: string; employees: number; opening: number; credited: number; adjustments: number; taken: number; lop: number; encashed: number; lapsed: number; carriedOut: number; closing: number }

export interface RegisterReport {
  year: { id: number; label: string; startDate: string; endDate: string };
  rows: RegisterRow[];
  totals: RegisterTotals[];
  truncated: boolean;
}

const OPENING = `(entry_type in ('OPENING', 'CARRY_FORWARD') or (entry_type = 'ADJUSTMENT' and reason like 'Opening balance%'))`;
const CREDITED = `(entry_type = 'CREDIT' or (entry_type = 'ADJUSTMENT' and reason like 'Accrual:%'))`;
const CARRIED_OUT = `(entry_type = 'ADJUSTMENT' and reason like 'Year-end%carried forward to%')`;
const OTHER_ADJUSTMENT = `(entry_type = 'ADJUSTMENT' and reason not like 'Opening balance%' and reason not like 'Accrual:%' and reason not like 'Year-end%carried forward to%')`;

export async function getRegister(
  q: Queryable, input: { yearId: number; typeId: number | null; search: string | null; limit?: number },
): Promise<RegisterReport | null> {
  const y = await q.query<{ id: number; label: string; s: string; e: string }>(
    `select id, label, to_char(start_date, 'YYYY-MM-DD') as s, to_char(end_date, 'YYYY-MM-DD') as e from academic_years where id = $1`, [input.yearId]);
  if (!y.rows[0]) return null;
  const limit = Math.min(input.limit ?? MAX_REPORT_ROWS, MAX_REPORT_ROWS);

  const { rows } = await q.query<{
    id: number; employee_code: string; employee_name: string; status: string; campus_name: string | null; type_id: number; leave_type: string;
    opening: number; credited: number; adjustments: number; taken: number; lop: number; encashed: number; lapsed: number; carried_out: number; closing: number;
  }>(
    `select e.id, e.employee_code, e.employee_name, e.status::text as status, pc.name as campus_name, t.id as type_id, t.name as leave_type,
            coalesce(l.opening, 0)::float8 as opening, coalesce(l.credited, 0)::float8 as credited, coalesce(l.adjustments, 0)::float8 as adjustments,
            coalesce(l.taken, 0)::float8 as taken, coalesce(r.lop, 0)::float8 as lop, coalesce(l.encashed, 0)::float8 as encashed,
            coalesce(l.lapsed, 0)::float8 as lapsed, coalesce(l.carried_out, 0)::float8 as carried_out, coalesce(l.closing, 0)::float8 as closing
       from (select employee_id, leave_type_id,
                    sum(amount) filter (where ${OPENING}) as opening,
                    sum(amount) filter (where ${CREDITED}) as credited,
                    sum(amount) filter (where ${OTHER_ADJUSTMENT}) as adjustments,
                    -sum(amount) filter (where entry_type in ('DEDUCTION', 'REVERSAL')) as taken,
                    -sum(amount) filter (where entry_type = 'ENCASHMENT') as encashed,
                    -sum(amount) filter (where entry_type = 'LAPSE') as lapsed,
                    -sum(amount) filter (where ${CARRIED_OUT}) as carried_out,
                    sum(amount) as closing
               from leave_ledger where academic_year_id = $1 group by employee_id, leave_type_id) l
       join employees e on e.id = l.employee_id
       join leave_types t on t.id = l.leave_type_id and t.tracks_balance
       left join (select employee_id, leave_type_id, sum(lop_days) as lop from leave_requests
                   where academic_year_id = $1 and status = 'APPROVED' group by employee_id, leave_type_id) r
              on r.employee_id = l.employee_id and r.leave_type_id = l.leave_type_id
       left join lateral (select c.name from employee_campus_assignments a join campuses c on c.id = a.campus_id
                           where a.employee_id = e.id and a.kind = 'PRIMARY' order by a.start_date desc limit 1) pc on true
      where ($2::int is null or t.id = $2)
        and ($3::text is null or e.employee_name ilike $3 or e.employee_code ilike $3)
      order by e.employee_name, e.id, t.sort_order, t.id
      limit $4`,
    [input.yearId, input.typeId, searchPattern(input.search), limit + 1],
  );
  const truncated = rows.length > limit;
  const out: RegisterRow[] = rows.slice(0, limit).map(r => ({
    employeeId: r.id, employeeCode: r.employee_code, employeeName: r.employee_name, active: r.status === 'ACTIVE', campusName: r.campus_name,
    leaveTypeId: r.type_id, leaveType: r.leave_type, opening: round2(r.opening), credited: round2(r.credited), adjustments: round2(r.adjustments),
    taken: round2(r.taken), lop: round2(r.lop), encashed: round2(r.encashed), lapsed: round2(r.lapsed), carriedOut: round2(r.carried_out), closing: round2(r.closing),
  }));

  const byType = new Map<string, RegisterTotals>();
  for (const r of out) {
    const t = byType.get(r.leaveType) ?? { leaveType: r.leaveType, employees: 0, opening: 0, credited: 0, adjustments: 0, taken: 0, lop: 0, encashed: 0, lapsed: 0, carriedOut: 0, closing: 0 };
    t.employees += 1;
    for (const k of ['opening', 'credited', 'adjustments', 'taken', 'lop', 'encashed', 'lapsed', 'carriedOut', 'closing'] as const) t[k] = round2(t[k] + r[k]);
    byType.set(r.leaveType, t);
  }
  return { year: { id: y.rows[0].id, label: y.rows[0].label, startDate: y.rows[0].s, endDate: y.rows[0].e }, rows: out, totals: [...byType.values()], truncated };
}

// ── Monthly leave and attendance summary ────────────────────────────────────

export interface MonthlyRow {
  employeeId: number; employeeCode: string; employeeName: string; active: boolean; campusName: string | null;
  /** Days with a valid check-in. */
  daysCheckedIn: number;
  /** Of those, days checked in after the grace period. */
  lateDays: number;
  /** Past days with a check-in but no check-out. A review item, never an absence. */
  missingCheckOut: number;
  /** Days of approved leave in the month (a half-day counts 0.5). */
  leaveDays: number;
  /** Of those, days of a leave type that is without pay by its nature. */
  unpaidLeaveDays: number;
  /** Approved permissions (short time off) in the month. */
  permissions: number;
}

export interface MonthlyReport { month: string; from: string; to: string; rows: MonthlyRow[]; truncated: boolean }

/** First and last day of "YYYY-MM". */
export function monthBounds(month: string): { from: string; to: string } {
  const last = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate();
  return { from: `${month}-01`, to: `${month}-${String(last).padStart(2, '0')}` };
}

export async function getMonthly(
  q: Queryable, input: { month: string; today: string; search: string | null; limit?: number },
): Promise<MonthlyReport> {
  const { from, to } = monthBounds(input.month);
  const limit = Math.min(input.limit ?? MAX_REPORT_ROWS, MAX_REPORT_ROWS);
  const { rows } = await q.query<{
    id: number; employee_code: string; employee_name: string; status: string; campus_name: string | null;
    days_in: number; late_days: number; missing_out: number; leave_days: number; unpaid_days: number; permissions: number;
  }>(
    `with ev as (
       select employee_id, work_date, event_type, punctuality from attendance_events
        where is_valid and work_date between $1::date and $2::date),
     ins as (select employee_id, work_date, bool_or(punctuality = 'LATE') as late from ev where event_type = 'IN' group by employee_id, work_date),
     outs as (select distinct employee_id, work_date from ev where event_type = 'OUT'),
     att as (
       select i.employee_id, count(*)::int as days_in, (count(*) filter (where i.late))::int as late_days,
              (count(*) filter (where o.employee_id is null and i.work_date < $3::date))::int as missing_out
         from ins i left join outs o on o.employee_id = i.employee_id and o.work_date = i.work_date
        group by i.employee_id),
     lv as (
       select d.employee_id, sum(d.fraction)::float8 as leave_days, (coalesce(sum(d.fraction) filter (where not t.is_paid), 0))::float8 as unpaid_days
         from leave_request_days d
         join leave_requests r on r.id = d.request_id and r.status = 'APPROVED'
         join leave_types t on t.id = r.leave_type_id
        where d.leave_date between $1::date and $2::date group by d.employee_id),
     pm as (
       select employee_id, count(*)::int as cnt from permission_requests
        where status = 'APPROVED' and permission_date between $1::date and $2::date group by employee_id)
     select e.id, e.employee_code, e.employee_name, e.status::text as status, pc.name as campus_name,
            coalesce(att.days_in, 0) as days_in, coalesce(att.late_days, 0) as late_days, coalesce(att.missing_out, 0) as missing_out,
            coalesce(lv.leave_days, 0)::float8 as leave_days, coalesce(lv.unpaid_days, 0)::float8 as unpaid_days, coalesce(pm.cnt, 0) as permissions
       from employees e
       left join attendance_employees ae on ae.employee_id = e.id
       left join att on att.employee_id = e.id
       left join lv on lv.employee_id = e.id
       left join pm on pm.employee_id = e.id
       left join lateral (select c.name from employee_campus_assignments a join campuses c on c.id = a.campus_id
                           where a.employee_id = e.id and a.kind = 'PRIMARY' and a.start_date <= $2::date and (a.end_date is null or a.end_date >= $1::date)
                           order by a.start_date desc limit 1) pc on true
      where ((e.status = 'ACTIVE' and coalesce(ae.attendance_applicable, true)) or att.employee_id is not null or lv.employee_id is not null or pm.employee_id is not null)
        and ($4::text is null or e.employee_name ilike $4 or e.employee_code ilike $4)
      order by e.employee_name, e.id
      limit $5`,
    [from, to, input.today, searchPattern(input.search), limit + 1],
  );
  return {
    month: input.month, from, to, truncated: rows.length > limit,
    rows: rows.slice(0, limit).map(r => ({
      employeeId: r.id, employeeCode: r.employee_code, employeeName: r.employee_name, active: r.status === 'ACTIVE', campusName: r.campus_name,
      daysCheckedIn: r.days_in, lateDays: r.late_days, missingCheckOut: r.missing_out,
      leaveDays: round2(r.leave_days), unpaidLeaveDays: round2(r.unpaid_days), permissions: r.permissions,
    })),
  };
}

// ── Who was on leave between two dates ──────────────────────────────────────

export interface OnLeaveRow {
  employeeId: number; employeeCode: string; employeeName: string; campusName: string; leaveType: string; status: 'APPROVED' | 'PENDING';
  dayMode: 'FULL' | 'FIRST_HALF' | 'SECOND_HALF'; startDate: string; endDate: string;
  /** The whole request. */
  totalDays: number;
  /** The part of it that falls between the two dates. */
  daysInRange: number;
}

export interface OnLeaveReport { from: string; to: string; includePending: boolean; rows: OnLeaveRow[]; truncated: boolean }

export async function getOnLeave(
  q: Queryable, input: { from: string; to: string; includePending: boolean; search: string | null; limit?: number },
): Promise<OnLeaveReport> {
  const limit = Math.min(input.limit ?? MAX_REPORT_ROWS, MAX_REPORT_ROWS);
  const statuses = input.includePending ? ['APPROVED', 'PENDING'] : ['APPROVED'];
  const { rows } = await q.query<{
    id: number; employee_code: string; employee_name: string; campus_name: string; leave_type: string; status: 'APPROVED' | 'PENDING';
    day_mode: OnLeaveRow['dayMode']; start_date: string; end_date: string; total_days: number; days_in_range: number;
  }>(
    `select e.id, e.employee_code, e.employee_name, c.name as campus_name, t.name as leave_type, r.status, r.day_mode,
            to_char(r.start_date, 'YYYY-MM-DD') as start_date, to_char(r.end_date, 'YYYY-MM-DD') as end_date, r.total_days::float8 as total_days,
            (select coalesce(sum(d.fraction), 0) from leave_request_days d
              where d.request_id = r.id and d.leave_date between $1::date and $2::date)::float8 as days_in_range
       from leave_requests r
       join employees e on e.id = r.employee_id
       join campuses c on c.id = r.campus_id
       join leave_types t on t.id = r.leave_type_id
      where r.status = any($3::text[]) and r.start_date <= $2::date and r.end_date >= $1::date
        and exists (select 1 from leave_request_days d where d.request_id = r.id and d.leave_date between $1::date and $2::date)
        and ($4::text is null or e.employee_name ilike $4 or e.employee_code ilike $4)
      order by r.start_date, e.employee_name, e.id
      limit $5`,
    [input.from, input.to, statuses, searchPattern(input.search), limit + 1],
  );
  return {
    from: input.from, to: input.to, includePending: input.includePending, truncated: rows.length > limit,
    rows: rows.slice(0, limit).map(r => ({
      employeeId: r.id, employeeCode: r.employee_code, employeeName: r.employee_name, campusName: r.campus_name, leaveType: r.leave_type, status: r.status,
      dayMode: r.day_mode, startDate: r.start_date, endDate: r.end_date, totalDays: round2(r.total_days), daysInRange: round2(r.days_in_range),
    })),
  };
}
