import { datesBetween, weekdayOf } from '../leave/calendar';
import { monthBounds } from '../leave/reportStore';
import { round2 } from '../leave/balance';
import type { Queryable } from './db';
import {
  buildRow, expectedPairs, noticesBetween, type CellStatus, type DayNotice, type EventFact, type LeaveFact, type RegisterCell,
} from './dayViews';
import { timeToMinutes } from './time';

/**
 * One employee's month: the numbers the Director asks about, the day-by-day calendar, and the leave,
 * balance and permission history. Built from the same rules as the dashboard and the register, so the
 * profile can never disagree with them. Selfies and other photographs are never part of it.
 */

export interface DayHistory {
  date: string; weekday: number; future: boolean; notice: DayNotice | null;
  status: CellStatus | null; halfLeave: boolean;
  inTime: string | null; outTime: string | null; lateMinutes: number | null;
  /** The records behind the day, so a wrong one can be cancelled. */
  inEventId: string | null; outEventId: string | null;
  /** How the check-in was verified: the location result and distance, who entered it by hand and why. */
  location: { result: string; distanceM: number | null } | null;
  source: 'WHATSAPP_LINK' | 'MANUAL' | null; manualReason: string | null;
  review: string | null;
}

export interface MonthStats {
  workingDays: number; presentDays: number; onTimeDays: number; lateDays: number;
  approvedLeaveDays: number; unpaidLeaveDays: number; lopDays: number;
  noCheckInDays: number; missingCheckOuts: number; averageCheckIn: string | null;
  permissionCount: number;
  /** Of the days expected so far, the share with a check-in. null when none have been expected yet. */
  attendancePercent: number | null;
}

export interface LeaveHistoryRow {
  id: string; leaveType: string; startDate: string; endDate: string; dayMode: string;
  totalDays: number; paidDays: number; lopDays: number; status: string; submittedAt: string;
}
export interface LedgerRow { date: string; leaveType: string; entryType: string; amount: number; reason: string | null; balance: number }
export interface BalanceRow { leaveType: string; balance: number }
export interface PermissionHistoryRow { id: string; date: string; startTime: string; endTime: string; status: string }

export interface EmployeeMonth {
  employee: { id: number; code: string; name: string; designation: string | null; branch: string | null; active: boolean; campusName: string | null };
  month: string; from: string; to: string;
  stats: MonthStats;
  days: DayHistory[];
  leave: LeaveHistoryRow[];
  academicYear: { id: number; label: string } | null;
  balances: BalanceRow[];
  ledger: LedgerRow[];
  permissions: PermissionHistoryRow[];
}

/** "09:07" from minutes since midnight. */
export const clockFromMinutes = (m: number): string => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

/** The average of check-in times ("09:07"), or null with none. Only days with a check-in count. */
export function averageCheckIn(times: string[]): string | null {
  if (times.length === 0) return null;
  return clockFromMinutes(Math.round(times.reduce((s, t) => s + timeToMinutes(t), 0) / times.length));
}

export async function getEmployeeMonth(
  q: Queryable, input: { employeeId: number; month: string; today: string },
): Promise<EmployeeMonth | null> {
  const { from, to } = monthBounds(input.month);
  const emp = await q.query<{ id: number; employee_code: string; employee_name: string; designation: string | null; branch: string | null; status: string; campus_name: string | null }>(
    `select e.id, e.employee_code, e.employee_name, e.designation, e.branch, e.status::text as status, pc.name as campus_name
       from employees e
       left join lateral (select c.name from employee_campus_assignments a join campuses c on c.id = a.campus_id
                           where a.employee_id = e.id and a.kind = 'PRIMARY' and a.start_date <= $3::date and (a.end_date is null or a.end_date >= $2::date)
                           order by a.start_date desc limit 1) pc on true
      where e.id = $1`,
    [input.employeeId, from, to],
  );
  const e = emp.rows[0];
  if (!e) return null;

  const allDates = datesBetween(from, to);
  const [notices, pairs, ev, lv, lop, perm, requests, year] = await Promise.all([
    noticesBetween(q, from, to),
    expectedPairs(q, from, to, input.employeeId),
    q.query<{ id: string; work_date: string; event_type: 'IN' | 'OUT'; t: string; punctuality: string; late_minutes: number | null;
              gps_result: string | null; gps_distance_m: number | null; source: 'WHATSAPP_LINK' | 'MANUAL'; manual_reason: string | null; review_status: string }>(
      `select id, to_char(work_date, 'YYYY-MM-DD') as work_date, event_type, to_char(server_ts at time zone 'Asia/Kolkata', 'HH24:MI') as t,
              punctuality, late_minutes, gps_result, gps_distance_m::float8 as gps_distance_m, source, manual_reason, review_status
         from attendance_events where employee_id = $1 and is_valid and work_date between $2::date and $3::date order by server_ts`,
      [input.employeeId, from, to],
    ),
    q.query<{ leave_date: string; fraction: number; is_paid: boolean }>(
      `select to_char(d.leave_date, 'YYYY-MM-DD') as leave_date, d.fraction::float8 as fraction, t.is_paid
         from leave_request_days d join leave_requests r on r.id = d.request_id and r.status = 'APPROVED' join leave_types t on t.id = r.leave_type_id
        where d.employee_id = $1 and d.leave_date between $2::date and $3::date`,
      [input.employeeId, from, to],
    ),
    q.query<{ lop: number }>(
      `select coalesce(sum(lop_days), 0)::float8 as lop from leave_requests
        where employee_id = $1 and status = 'APPROVED' and start_date between $2::date and $3::date`,
      [input.employeeId, from, to],
    ),
    q.query<{ n: number }>(
      `select count(*)::int as n from permission_requests where employee_id = $1 and status = 'APPROVED' and permission_date between $2::date and $3::date`,
      [input.employeeId, from, to],
    ),
    q.query<{ id: string; type: string; s: string; e: string; day_mode: string; total: number; paid: number; lop: number; status: string; at: string }>(
      `select r.id, t.name as type, to_char(r.start_date, 'YYYY-MM-DD') as s, to_char(r.end_date, 'YYYY-MM-DD') as e, r.day_mode,
              r.total_days::float8 as total, r.paid_days::float8 as paid, r.lop_days::float8 as lop, r.status,
              to_char(r.submitted_at at time zone 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI') as at
         from leave_requests r join leave_types t on t.id = r.leave_type_id
        where r.employee_id = $1 order by r.start_date desc, r.submitted_at desc limit 50`,
      [input.employeeId],
    ),
    q.query<{ id: number; label: string }>(
      `select id, label from academic_years where $1::date between start_date and end_date or $2::date between start_date and end_date
        order by start_date desc limit 1`,
      [from, to],
    ),
  ]);

  // The day-by-day facts.
  const events: EventFact[] = ev.rows.map(r => ({ employeeId: input.employeeId, date: r.work_date, type: r.event_type, time: r.t, punctuality: r.punctuality, lateMinutes: r.late_minutes }));
  const leaveFacts: LeaveFact[] = lv.rows.map(r => ({ employeeId: input.employeeId, date: r.leave_date, fraction: r.fraction }));
  const expected = new Set(pairs.map(p => p.date));
  const dayList = allDates.map(date => ({ date, future: date > input.today }));
  const { cells, totals } = buildRow(dayList, { expected, events, leave: leaveFacts });

  const byDate = new Map<string, typeof ev.rows>();
  for (const r of ev.rows) byDate.set(r.work_date, [...(byDate.get(r.work_date) ?? []), r]);
  const days: DayHistory[] = allDates.map((date, i) => {
    const cell: RegisterCell = cells[i];
    const rows = byDate.get(date) ?? [];
    const inn = rows.find(r => r.event_type === 'IN');
    const out = rows.find(r => r.event_type === 'OUT');
    return {
      date, weekday: weekdayOf(date), future: date > input.today, notice: notices.get(date) ?? null,
      status: cell.status, halfLeave: cell.halfLeave, inTime: cell.inTime, outTime: cell.outTime, lateMinutes: cell.lateMinutes,
      inEventId: inn?.id ?? null, outEventId: out?.id ?? null,
      location: inn ? { result: inn.gps_result ?? 'UNKNOWN', distanceM: inn.gps_distance_m } : null,
      source: inn?.source ?? out?.source ?? null,
      manualReason: [inn, out].filter(r => r?.source === 'MANUAL').map(r => r!.manual_reason).filter(Boolean).join('; ') || null,
      review: inn?.review_status ?? out?.review_status ?? null,
    };
  });

  const fullLeaveDates = new Set(leaveFacts.filter(l => l.fraction >= 1).map(l => l.date));
  const workingDays = new Set([...expected, ...fullLeaveDates]).size;
  const expectedSoFar = [...expected].filter(d => d <= input.today);
  const cameOnExpected = expectedSoFar.filter(d => events.some(x => x.type === 'IN' && x.date === d)).length;
  const unpaidLeave = lv.rows.filter(r => !r.is_paid).reduce((s, r) => s + r.fraction, 0);
  const stats: MonthStats = {
    workingDays, presentDays: totals.present, onTimeDays: totals.present - totals.late, lateDays: totals.late,
    approvedLeaveDays: round2(totals.leaveDays), unpaidLeaveDays: round2(unpaidLeave), lopDays: round2(lop.rows[0]?.lop ?? 0),
    noCheckInDays: totals.noCheckIn, missingCheckOuts: totals.missingCheckOut,
    averageCheckIn: averageCheckIn(events.filter(x => x.type === 'IN').map(x => x.time)),
    permissionCount: perm.rows[0]?.n ?? 0,
    attendancePercent: expectedSoFar.length === 0 ? null : Math.round((cameOnExpected / expectedSoFar.length) * 100),
  };

  // The balance ledger for the academic year of the month: every entry, with the running balance per leave type.
  const yearRow = year.rows[0] ?? null;
  let ledger: LedgerRow[] = [];
  let balances: BalanceRow[] = [];
  if (yearRow) {
    const l = await q.query<{ d: string; type: string; entry_type: string; amount: number; reason: string | null }>(
      `select to_char(l.effective_date, 'YYYY-MM-DD') as d, t.name as type, l.entry_type, l.amount::float8 as amount, l.reason
         from leave_ledger l join leave_types t on t.id = l.leave_type_id
        where l.employee_id = $1 and l.academic_year_id = $2 order by l.effective_date, l.id`,
      [input.employeeId, yearRow.id],
    );
    const running = new Map<string, number>();
    ledger = l.rows.map(r => {
      const next = round2((running.get(r.type) ?? 0) + r.amount);
      running.set(r.type, next);
      return { date: r.d, leaveType: r.type, entryType: r.entry_type, amount: round2(r.amount), reason: r.reason, balance: next };
    });
    balances = [...running.entries()].map(([leaveType, balance]) => ({ leaveType, balance }));
  }

  const permissions = (await q.query<{ id: string; d: string; s: string; e: string; status: string }>(
    `select id, to_char(permission_date, 'YYYY-MM-DD') as d, to_char(start_time, 'HH24:MI') as s, to_char(end_time, 'HH24:MI') as e, status
       from permission_requests where employee_id = $1 order by permission_date desc, start_time desc limit 50`,
    [input.employeeId],
  )).rows.map(r => ({ id: r.id, date: r.d, startTime: r.s, endTime: r.e, status: r.status }));

  return {
    employee: { id: e.id, code: e.employee_code, name: e.employee_name, designation: e.designation, branch: e.branch, active: e.status === 'ACTIVE', campusName: e.campus_name },
    month: input.month, from, to, stats, days,
    leave: requests.rows.map(r => ({ id: r.id, leaveType: r.type, startDate: r.s, endDate: r.e, dayMode: r.day_mode, totalDays: round2(r.total), paidDays: round2(r.paid), lopDays: round2(r.lop), status: r.status, submittedAt: r.at })),
    academicYear: yearRow, balances, ledger, permissions,
  };
}
