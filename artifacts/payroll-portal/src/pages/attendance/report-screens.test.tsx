import assert from 'node:assert/strict';
import test from 'node:test';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Me } from './api';
import LeaveReportsPage, { AttendanceRegisterView, MonthlyView, OnLeaveView, RegisterView } from './leave-reports';
import type { AttendanceRegister, MonthlyReport, OnLeaveReport, RegisterReport } from './report-api';
import { leaveKeys } from './leave-api';
import { policyKeys } from './leave-policy-api';
import { keys } from './use-attendance';

function render(node: React.ReactElement): string {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(leaveKeys.years, [{ id: 1, label: '2026-27', startDate: '2026-06-12', endDate: '2027-04-23', draftCount: 0, confirmedCount: 40, accrualFrom: null }]);
  client.setQueryData(policyKeys.types, [{ id: 1, code: 'CASUAL', name: 'Casual Leave', isPaid: true, tracksBalance: true, isActive: true, sortOrder: 1 }]);
  client.setQueryData(keys.me, { userId: 1, role: 'DIRECTOR', canEditDirectorSettings: true, whatsappMode: 'stub' } satisfies Me);
  return renderToStaticMarkup(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
}

const register: RegisterReport = {
  year: { id: 1, label: '2026-27', startDate: '2026-06-12', endDate: '2027-04-23' },
  rows: [
    { employeeId: 1, employeeCode: 'T001', employeeName: 'Asha Rao', active: true, campusName: 'Main Campus', leaveTypeId: 1, leaveType: 'Casual Leave',
      opening: 4, credited: 3, adjustments: -0.25, taken: 3, lop: 0, encashed: 0, lapsed: 0, carriedOut: 0, closing: 3.75 },
    { employeeId: 2, employeeCode: 'T002', employeeName: 'Bala Kumar', active: false, campusName: null, leaveTypeId: 1, leaveType: 'Casual Leave',
      opening: 1, credited: 0, adjustments: 0, taken: 1, lop: 2, encashed: 0, lapsed: 0, carriedOut: 0, closing: 0 },
  ],
  totals: [{ leaveType: 'Casual Leave', employees: 2, opening: 5, credited: 3, adjustments: -0.25, taken: 4, lop: 2, encashed: 0, lapsed: 0, carriedOut: 0, closing: 3.75 }],
  truncated: false,
};

test('the leave register shows each balance, the totals and how closing is worked out', () => {
  const html = render(<RegisterView report={register} />);
  assert.equal((html.match(/data-testid="register-row"/g) ?? []).length, 2);
  assert.match(html, /Asha Rao[\s\S]*?\(T001\)[\s\S]*?Main Campus/);
  assert.match(html, /Bala Kumar[\s\S]*?Inactive/);
  assert.match(html, /Casual Leave[\s\S]*?>4<[\s\S]*?>3<[\s\S]*?>-0\.25<[\s\S]*?>3<[\s\S]*?>0<[\s\S]*?>0<[\s\S]*?>0<[\s\S]*?>0<[\s\S]*?>3\.75</, 'two decimals only where needed');
  assert.match(html, /Total, 2 employees[\s\S]*?Casual Leave/);
  assert.match(html, /Closing = opening \+ credited \+ adjustments/);
  assert.ok(!/Only the first rows are listed/.test(html));
});

test('the register says so when it is cut short or empty', () => {
  assert.match(render(<RegisterView report={{ ...register, truncated: true }} />), /Only the first rows are listed/);
  assert.match(render(<RegisterView report={{ ...register, rows: [], totals: [] }} />), /No leave balances in 2026-27 match these filters/);
});

const monthly: MonthlyReport = {
  month: '2026-12', from: '2026-12-01', to: '2026-12-31', truncated: false,
  rows: [
    { employeeId: 1, employeeCode: 'T001', employeeName: 'Asha Rao', active: true, campusName: 'Main Campus', daysCheckedIn: 22, lateDays: 3, missingCheckOut: 1, leaveDays: 2.5, unpaidLeaveDays: 0, permissions: 1 },
    { employeeId: 2, employeeCode: 'T002', employeeName: 'Bala Kumar', active: true, campusName: 'Main Campus', daysCheckedIn: 20, lateDays: 0, missingCheckOut: 0, leaveDays: 1, unpaidLeaveDays: 1, permissions: 0 },
  ],
};

test('the monthly summary totals every column and never calls a missing check-in an absence', () => {
  const html = render(<MonthlyView report={monthly} />);
  assert.equal((html.match(/data-testid="monthly-row"/g) ?? []).length, 2);
  assert.match(html, /data-testid="monthly-total"[\s\S]*?Total, 2 rows[\s\S]*?>42<[\s\S]*?>3<[\s\S]*?>1<[\s\S]*?>3\.5<[\s\S]*?>1<[\s\S]*?>1</);
  assert.match(html, /is not marked as an absence/);
  assert.ok(!/Absent/i.test(html.replace(/not marked as an absence/g, '')), 'no absence column');
  assert.match(render(<MonthlyView report={{ ...monthly, rows: [] }} />), /Nobody matches these filters in/);
});

test('the on-leave report shows dates, half-days, the days inside the period, and pending status', () => {
  const report: OnLeaveReport = {
    from: '2026-12-01', to: '2026-12-31', includePending: true, truncated: false,
    rows: [
      { employeeId: 1, employeeCode: 'T001', employeeName: 'Asha Rao', campusName: 'Main Campus', leaveType: 'Casual Leave', status: 'APPROVED', dayMode: 'FULL', startDate: '2026-11-30', endDate: '2026-12-02', totalDays: 3, daysInRange: 2 },
      { employeeId: 2, employeeCode: 'T002', employeeName: 'Bala Kumar', campusName: 'North Campus', leaveType: 'Sick Leave', status: 'PENDING', dayMode: 'FIRST_HALF', startDate: '2026-12-09', endDate: '2026-12-09', totalDays: 0.5, daysInRange: 0.5 },
    ],
  };
  const html = render(<OnLeaveView report={report} />);
  assert.equal((html.match(/data-testid="onleave-report-row"/g) ?? []).length, 2);
  assert.match(html, /Asha Rao[\s\S]*?30 Nov to 02 Dec[\s\S]*?Full day[\s\S]*?>2<[\s\S]*?of 3[\s\S]*?Approved/, 'only 2 of the 3 days fall in the period');
  assert.match(html, /Bala Kumar[\s\S]*?09 Dec[\s\S]*?First half[\s\S]*?>0\.5<[\s\S]*?Pending/);
  assert.match(html, /data-testid="onleave-total"[\s\S]*?Total, 2 leaves[\s\S]*?>2\.5</);
  assert.match(render(<OnLeaveView report={{ ...report, rows: [] }} />), /Nobody is on approved or pending leave in this period/);
  assert.match(render(<OnLeaveView report={{ ...report, includePending: false, rows: [] }} />), /Nobody is on approved leave in this period/);
});

test('the reports page offers the three reports and says personal reasons are never included', () => {
  const html = render(<LeaveReportsPage />);
  assert.match(html, /Leave and attendance reports/);
  assert.match(html, /Attendance register/);
  assert.match(html, /Leave register/);
  assert.match(html, /Monthly summary/);
  assert.match(html, /Who is on leave/);
  assert.match(html, /Personal reasons for leave are never included/);
  assert.match(html, /data-testid="download-excel"/, 'a download button, off until there is something to download');
});

// ── Daily attendance register ────────────────────────────────────────────────
const blank = { status: null, inTime: null, outTime: null, lateMinutes: null, halfLeave: false } as const;
const attendance: AttendanceRegister = {
  month: '2026-09', from: '2026-09-01', to: '2026-09-30', truncated: false,
  days: [
    { date: '2026-09-01', day: 1, weekday: 2, notice: null, future: false },
    { date: '2026-09-02', day: 2, weekday: 3, notice: null, future: false },
    { date: '2026-09-03', day: 3, weekday: 4, notice: null, future: false },
    { date: '2026-09-04', day: 4, weekday: 5, notice: { kind: 'HOLIDAY', name: 'Sri Krishnashtami' }, future: false },
    { date: '2026-09-05', day: 5, weekday: 6, notice: null, future: false },
    { date: '2026-09-06', day: 6, weekday: 0, notice: null, future: true },
  ],
  rows: [
    {
      employeeId: 1, employeeCode: 'T001', employeeName: 'Asha Rao', active: true, campusName: 'Main Campus',
      cells: [
        { ...blank, status: 'P', inTime: '09:02', outTime: '16:05' },
        { ...blank, status: 'L', inTime: '09:25', outTime: null, lateMinutes: 15 },
        { ...blank, status: 'V' },
        { ...blank, status: 'O' },
        { ...blank, status: 'N', halfLeave: true },
        { ...blank },
      ],
      totals: { present: 2, late: 1, leaveDays: 1.5, noCheckIn: 1, missingCheckOut: 1 },
    },
    {
      employeeId: 2, employeeCode: 'T002', employeeName: 'Bala Kumar', active: false, campusName: null,
      cells: [
        { ...blank, status: 'P', inTime: '09:00', outTime: '16:00' }, { ...blank, status: 'P', inTime: '08:58', outTime: '16:00' }, { ...blank, status: 'P', inTime: '09:01', outTime: '16:02' },
        { ...blank, status: 'O' }, { ...blank, status: 'P', inTime: '09:05', outTime: '13:00' }, { ...blank },
      ],
      totals: { present: 4, late: 0, leaveDays: 0, noCheckIn: 0, missingCheckOut: 0 },
    },
  ],
};

test('the attendance register shows every employee against every day, with the status letters and totals', () => {
  const html = render(<AttendanceRegisterView report={attendance} />);
  assert.equal((html.match(/data-testid="register-employee-row"/g) ?? []).length, 2);
  assert.equal((html.match(/data-testid="register-cell"/g) ?? []).length, 12, '2 employees x 6 days');
  const statuses = [...html.matchAll(/data-status="([A-Z]?)"/g)].map(m => m[1]);
  assert.deepEqual(statuses.slice(0, 6), ['P', 'L', 'V', 'O', 'N', '']);
  assert.deepEqual(statuses.slice(6), ['P', 'P', 'P', 'O', 'P', '']);
  assert.match(html, /Asha Rao[\s\S]*?T001[\s\S]*?Main Campus/);
  assert.match(html, /Bala Kumar[\s\S]*?Inactive/);
  assert.match(html, /data-testid="register-total"[\s\S]*?Total, 2 rows[\s\S]*?>6<[\s\S]*?>1<[\s\S]*?>1\.5<[\s\S]*?>1<[\s\S]*?>1</);
});

test('each box says its day, status and times when hovered or read aloud, and there is a legend', () => {
  const html = render(<AttendanceRegisterView report={attendance} />);
  assert.match(html, /aria-label="Tue 01: Checked in on time, in 09:02, out 16:05"/);
  assert.match(html, /aria-label="Wed 02: Checked in late, 15 minutes late, in 09:25, no check-out"/);
  assert.match(html, /aria-label="Thu 03: On approved leave"/);
  assert.match(html, /aria-label="Fri 04: Not a working day, Sri Krishnashtami"/);
  assert.match(html, /aria-label="Sat 05: Expected, no check-in, half a day of approved leave"/);
  assert.match(html, /aria-label="Sun 06: still to come"/);
  const legend = html.match(/data-testid="register-legend"[\s\S]*?<\/ul>/)?.[0] ?? '';
  for (const w of ['Checked in on time', 'Checked in late', 'On approved leave', 'Expected, no check-in', 'Not a working day', 'Half a day of approved leave']) assert.match(legend, new RegExp(w));
  assert.match(html, /title="04: Sri Krishnashtami"/, 'the holiday column carries its name');
});

test('the register never calls anyone absent', () => {
  const html = render(<AttendanceRegisterView report={attendance} />);
  assert.match(html, /is not an absence/);
  assert.ok(!/absent/i.test(html.replace(/is not an absence: nobody is marked absent automatically/g, '')), 'no "absent" label');
  assert.match(render(<AttendanceRegisterView report={{ ...attendance, rows: [] }} />), /Nobody matches these filters in/);
  assert.match(render(<AttendanceRegisterView report={{ ...attendance, truncated: true }} />), /Only the first rows are listed/);
});
