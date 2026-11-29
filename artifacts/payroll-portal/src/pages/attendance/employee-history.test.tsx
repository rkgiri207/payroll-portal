import assert from 'node:assert/strict';
import test from 'node:test';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderToStaticMarkup } from 'react-dom/server';
import type { DayHistory, EmployeeMonth } from './api';
import { HistoryView } from './employee-history';

const render = (node: React.ReactElement) => renderToStaticMarkup(<QueryClientProvider client={new QueryClient()}>{node}</QueryClientProvider>);

const base: Omit<DayHistory, 'date' | 'weekday'> = {
  future: false, notice: null, status: null, halfLeave: false, inTime: null, outTime: null, lateMinutes: null, inEventId: null, outEventId: null,
  location: null, source: null, manualReason: null, review: null,
};
const dayList = (): DayHistory[] => Array.from({ length: 30 }, (_, i) => {
  const date = `2026-09-${String(i + 1).padStart(2, '0')}`;
  const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
  return { ...base, date, weekday, future: date > '2026-09-18', status: date > '2026-09-18' ? null : weekday === 0 ? 'O' : 'N' };
});
const days = dayList();
const set = (date: string, over: Partial<DayHistory>) => { Object.assign(days.find(d => d.date === date)!, over); };
set('2026-09-01', { status: 'P', inTime: '09:02', outTime: '16:05', inEventId: 'a', outEventId: 'b', location: { result: 'PASSED', distanceM: 13.4 }, source: 'WHATSAPP_LINK', review: 'APPROVED' });
set('2026-09-02', { status: 'L', inTime: '09:30', lateMinutes: 20, inEventId: 'c', location: { result: 'MANUAL', distanceM: null }, source: 'MANUAL', manualReason: 'Phone was broken' });
set('2026-09-03', { status: 'V' });
set('2026-09-04', { status: 'P', halfLeave: true, inTime: '09:00', outTime: '13:00', inEventId: 'd', outEventId: 'e', source: 'WHATSAPP_LINK' });

const history: EmployeeMonth = {
  employee: { id: 7, code: 'T001', name: 'Asha Rao', designation: 'Teacher', branch: null, active: true, campusName: 'Main Campus' },
  month: '2026-09', from: '2026-09-01', to: '2026-09-30',
  stats: { workingDays: 22, presentDays: 3, onTimeDays: 2, lateDays: 1, approvedLeaveDays: 1.5, unpaidLeaveDays: 0, lopDays: 0, noCheckInDays: 12, missingCheckOuts: 1, averageCheckIn: '09:10', permissionCount: 1, attendancePercent: 20 },
  days,
  leave: [{ id: 'l1', leaveType: 'Casual Leave', startDate: '2026-09-03', endDate: '2026-09-03', dayMode: 'FULL', totalDays: 1, paidDays: 1, lopDays: 0, status: 'APPROVED', submittedAt: '2026-09-01 10:00' }],
  academicYear: { id: 1, label: '2026-27' },
  balances: [{ leaveType: 'Casual Leave', balance: 1.5 }],
  ledger: [
    { date: '2026-09-01', leaveType: 'Casual Leave', entryType: 'OPENING', amount: 3, reason: 'Opening balance', balance: 3 },
    { date: '2026-09-03', leaveType: 'Casual Leave', entryType: 'DEDUCTION', amount: -1, reason: null, balance: 2 },
    { date: '2026-09-04', leaveType: 'Casual Leave', entryType: 'DEDUCTION', amount: -0.5, reason: null, balance: 1.5 },
  ],
  permissions: [{ id: 'p1', date: '2026-09-10', startTime: '10:00', endTime: '11:00', status: 'APPROVED' }],
};

const view = (isDirector: boolean, h = history) => render(<HistoryView history={h} today="2026-09-18" isDirector={isDirector} />);

test('the month shows the numbers first, in plain cards', () => {
  const html = view(true);
  const stats = html.match(/data-testid="history-stats"[\s\S]*?<\/section>/)?.[0] ?? '';
  assert.equal((stats.match(/data-testid="stat-/g) ?? []).length, 11);
  assert.match(stats, /Attendance[\s\S]*?20%/);
  assert.match(stats, /Present[\s\S]*?>3</);
  assert.match(stats, /Late[\s\S]*?>1</);
  assert.match(stats, /Approved leave[\s\S]*?1\.5/);
  assert.match(stats, /Average check-in[\s\S]*?09:10/);
  assert.match(stats, /not an absence/);
});

test('the calendar has a box for every day of the month, coloured by status, with the times on hover', () => {
  const html = view(false);
  const cal = html.match(/data-testid="history-calendar"[\s\S]*?<\/ul>/)?.[0] ?? '';
  assert.equal((cal.match(/data-testid="history-day"/g) ?? []).length, 30);
  assert.match(cal, /September 2026/);
  assert.match(cal, /aria-label="Tue 01: Checked in on time, in 09:02, out 16:05"/);
  assert.match(cal, /aria-label="Wed 02: Checked in late, 20 minutes late, in 09:30, no check-out"/);
  assert.match(cal, /aria-label="Thu 03: On approved leave"/);
  assert.match(cal, /aria-label="Fri 04: Checked in on time, in 09:00, out 13:00, half a day of approved leave"/);
  assert.match(cal, /aria-label="Sat 19: still to come"/);
  assert.match(cal, /ring-2 ring-primary/, 'today is ringed');
});

test('every day with something to say is listed with its times, where it was verified and who entered it', () => {
  const html = view(false);
  const list = html.match(/data-testid="history-days"[\s\S]*?<\/table>/)?.[0] ?? '';
  assert.match(list, /Tue 01 Sep[\s\S]*?Checked in on time[\s\S]*?09:02[\s\S]*?16:05[\s\S]*?Verified \(13 m\)[\s\S]*?WhatsApp link/);
  assert.match(list, /Wed 02 Sep[\s\S]*?Checked in late[\s\S]*?by 20 min[\s\S]*?09:30[\s\S]*?no check-out[\s\S]*?Entered by hand[\s\S]*?By the Director[\s\S]*?Phone was broken/);
  assert.match(list, /Thu 03 Sep[\s\S]*?On approved leave/);
  assert.match(list, /half-day leave/);
  assert.match(list, /Expected, no check-in/, 'a day with no check-in says so, never absent');
  assert.ok(!/absent/i.test(list.replace(/not an absence/g, '')), 'no "absent"');
  assert.ok(!/Sun 06 Sep/.test(list), 'days off are not listed');
  assert.ok(!/Sat 19 Sep/.test(list), 'days still to come are not listed');
});

test('the Director sees the buttons to add and cancel; an administrator sees none', () => {
  const director = view(true);
  assert.match(director, /data-testid="act-add-in"/, 'a no check-in day can be filled');
  assert.match(director, /data-testid="act-add-out"/, 'the late day with no check-out can be completed');
  assert.match(director, /data-testid="act-cancel-in"/);
  assert.match(director, /data-testid="act-cancel-out"/);
  const admin = view(false);
  for (const t of ['act-add-in', 'act-add-out', 'act-cancel-in', 'act-cancel-out']) assert.ok(!new RegExp(`data-testid="${t}"`).test(admin), t);
});

test('leave history, balance with its ledger, and permissions are all there', () => {
  const html = view(false);
  assert.match(html, /data-testid="history-leave"[\s\S]*?Casual Leave[\s\S]*?Thu 03 Sep[\s\S]*?Full day[\s\S]*?Approved/);
  const balances = html.match(/data-testid="history-balances"[\s\S]*?<\/ul>/)?.[0] ?? '';
  assert.match(balances, /Casual Leave: 1\.5 days/);
  const ledger = html.match(/data-testid="history-ledger"[\s\S]*?<\/table>/)?.[0] ?? '';
  assert.equal((ledger.match(/data-testid="history-ledger-row"/g) ?? []).length, 3);
  assert.match(ledger, /Opening balance[\s\S]*?\+3[\s\S]*?>3</);
  assert.match(ledger, /Leave taken[\s\S]*?-1[\s\S]*?>2</);
  assert.match(ledger, /-0\.5[\s\S]*?>1\.5</);
  assert.match(html, /Academic year 2026-27/);
  assert.match(html, /data-testid="history-permissions"[\s\S]*?Thu 10 Sep[\s\S]*?10:00 to 11:00[\s\S]*?Approved/);
});

test('quiet months say so plainly', () => {
  const quiet = { ...history, days: dayList().map(d => ({ ...d, status: d.future ? null : 'O' as const })), leave: [], ledger: [], balances: [], permissions: [] };
  const html = view(true, quiet);
  assert.match(html, /Nothing recorded in September 2026 yet/);
  assert.match(html, /No leave requests/);
  assert.match(html, /No balance entries/);
  assert.match(html, /No permission requests/);
});
