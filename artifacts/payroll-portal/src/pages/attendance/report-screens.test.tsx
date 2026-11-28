import assert from 'node:assert/strict';
import test from 'node:test';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Me } from './api';
import LeaveReportsPage, { MonthlyView, OnLeaveView, RegisterView } from './leave-reports';
import type { MonthlyReport, OnLeaveReport, RegisterReport } from './report-api';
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
  assert.match(html, /Leave reports/);
  assert.match(html, /Leave register/);
  assert.match(html, /Monthly summary/);
  assert.match(html, /Who is on leave/);
  assert.match(html, /Personal reasons for leave are never included/);
  assert.match(html, /data-testid="download-excel"/, 'a download button, off until there is something to download');
});
