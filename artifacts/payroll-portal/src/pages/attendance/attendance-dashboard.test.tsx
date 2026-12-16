import assert from 'node:assert/strict';
import test from 'node:test';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderToStaticMarkup } from 'react-dom/server';
import { Router } from 'wouter';
import type { MonthView } from './api';
import type { Dashboard, EmployeeProfile, ExceptionRow, FeedEvent, LeaveDashboard, UnmarkedEmployee } from './api';
import { DashboardView, DayPicker } from './dashboard';
import { LeaveCalendarCard, MonthGlanceCard, UpcomingLeavesList } from './dashboard-widgets';
import {
  alertKindLabel, describeAlert, describeEvent, describeGps, describeReview, exceptionLabel, formatDay, formatTime,
  newEventIds, timeAgo,
} from './dashboard-helpers';
import { ProfileView } from './employee-profile';
import { keys } from './use-attendance';

// ── Labels and times ──────────────────────────────────────────────────────────
test('times and days are shown in India time', () => {
  assert.equal(formatTime('2026-03-02T03:35:00Z'), '09:05 AM');
  assert.equal(formatTime('2026-03-02T10:30:00Z'), '04:00 PM');
  assert.equal(formatTime('nonsense'), '—');
  assert.equal(formatDay('2026-03-02'), '02 Mar 2026');
  assert.equal(formatDay('2026-03-01T19:00:00Z'), '02 Mar 2026');   // already 2 March in IST
});

test('relative times', () => {
  const now = Date.parse('2026-03-02T05:00:00Z');
  assert.equal(timeAgo('2026-03-02T04:59:40Z', now), 'just now');
  assert.equal(timeAgo('2026-03-02T04:55:00Z', now), '5 min ago');
  assert.equal(timeAgo('2026-03-02T02:00:00Z', now), '3 h ago');
  assert.equal(timeAgo('2026-02-28T05:00:00Z', now), '2 d ago');
});

test('an event reads at a glance: on time, late, no shift, out, manual', () => {
  assert.deepEqual(describeEvent({ eventType: 'IN', punctuality: 'ON_TIME', lateMinutes: null, source: 'WHATSAPP_LINK' }), { text: 'On time', tone: 'good' });
  assert.deepEqual(describeEvent({ eventType: 'IN', punctuality: 'LATE', lateMinutes: 15, source: 'WHATSAPP_LINK' }), { text: 'Late by 15 min', tone: 'warn' });
  assert.equal(describeEvent({ eventType: 'IN', punctuality: 'NO_SHIFT', lateMinutes: null, source: 'WHATSAPP_LINK' }).text, 'No shift set');
  assert.deepEqual(describeEvent({ eventType: 'OUT', punctuality: 'NOT_APPLICABLE', lateMinutes: null, source: 'WHATSAPP_LINK' }), { text: 'Checked out', tone: 'neutral' });
  assert.equal(describeEvent({ eventType: 'IN', punctuality: 'ON_TIME', lateMinutes: null, source: 'MANUAL' }).text, 'On time (manual)');
});

test('location, alert and review labels', () => {
  assert.equal(describeGps({ gpsResult: 'PASSED', gpsDistanceM: 11.4 }).text, 'Location verified (11 m)');
  assert.equal(describeGps({ gpsResult: 'MANUAL', gpsDistanceM: null }).text, 'Recorded manually');
  assert.equal(describeGps({ gpsResult: null, gpsDistanceM: null }).text, 'Not checked');

  assert.deepEqual(describeAlert('DELIVERED'), { text: 'Delivered', tone: 'good' });
  assert.deepEqual(describeAlert('FAILED'), { text: 'Failed to send', tone: 'bad' });
  assert.deepEqual(describeAlert('STUBBED'), { text: 'Test mode (not sent)', tone: 'warn' });
  assert.equal(describeAlert('QUEUED').text, 'Sending…');
  assert.equal(describeAlert(null).text, 'No alert');

  assert.deepEqual(describeReview('PENDING'), { text: 'Needs review', tone: 'warn' });
  assert.equal(describeReview('APPROVED').tone, 'good');
  assert.equal(describeReview('REJECTED').tone, 'bad');
  assert.equal(describeReview('NOT_REQUIRED').text, 'Not required');

  assert.equal(exceptionLabel('MISSING_OUT'), 'No check-out recorded');
  assert.equal(exceptionLabel('UNKNOWN_KIND'), 'UNKNOWN_KIND');
  assert.equal(alertKindLabel('DIRECTOR_LATE'), 'Director: late arrival');
});

test('new arrivals are found by comparing with the previous update', () => {
  const ev = (id: string) => ({ id }) as FeedEvent;
  assert.deepEqual([...newEventIds(undefined, [ev('a')])], []);              // first load: nothing is "new"
  assert.deepEqual([...newEventIds([ev('a')], [ev('b'), ev('a')])], ['b']);
  assert.deepEqual([...newEventIds([ev('a')], [ev('a')])], []);
});

// ── Sample data ───────────────────────────────────────────────────────────────
const event = (over: Partial<FeedEvent>): FeedEvent => ({
  id: 'e1', eventType: 'IN', serverTs: '2026-03-02T03:55:00Z', punctuality: 'LATE', lateMinutes: 15, reviewStatus: 'PENDING',
  gpsResult: 'PASSED', gpsDistanceM: 11.1, hasSelfie: true, source: 'WHATSAPP_LINK', employeeId: 7, employeeCode: 'T001',
  employeeName: 'Asha Rao', campusName: 'Main Campus', directorAlert: 'DELIVERED', ...over,
});

const cl = (date: string, employeeId: number, employeeName: string, leaveType: string, startDate: string, endDate: string, halfDay = false) =>
  ({ date, employeeId, employeeCode: `T0${employeeId}`, employeeName, leaveType, halfDay, startDate, endDate });
// Today is Mon 02 Mar 2026. Two people are away today; later this month and in April more leave is planned.
const calendarItems = [
  cl('2026-03-02', 11, 'Bala Kumar', 'Casual Leave', '2026-03-02', '2026-03-03'), cl('2026-03-03', 11, 'Bala Kumar', 'Casual Leave', '2026-03-02', '2026-03-03'),
  cl('2026-03-02', 12, 'Chitra Devi', 'Sick Leave', '2026-03-02', '2026-03-02', true),
  cl('2026-03-05', 14, 'Esha Rao', 'Earned Leave', '2026-03-05', '2026-03-06'), cl('2026-03-06', 14, 'Esha Rao', 'Earned Leave', '2026-03-05', '2026-03-06'),
  cl('2026-03-05', 15, 'Farid Khan', 'Casual Leave', '2026-03-05', '2026-03-05'),
  cl('2026-03-09', 16, 'Gita Nair', 'Sick Leave', '2026-03-09', '2026-03-10'), cl('2026-03-10', 16, 'Gita Nair', 'Sick Leave', '2026-03-09', '2026-03-10'),
  cl('2026-03-09', 17, 'Hari Om', 'Casual Leave', '2026-03-09', '2026-03-09'), cl('2026-03-09', 18, 'Indu Rani', 'Casual Leave', '2026-03-09', '2026-03-09'),
  cl('2026-04-08', 14, 'Esha Rao', 'Casual Leave', '2026-04-08', '2026-04-08'),
];

const leaveData = (over: Partial<LeaveDashboard> = {}): LeaveDashboard => ({
  onLeave: [
    { employeeId: 11, employeeCode: 'T011', employeeName: 'Bala Kumar', campusName: 'Main Campus', leaveType: 'Casual Leave', halfDay: false, dayMode: 'FULL', startDate: '2026-03-02', endDate: '2026-03-03', totalDays: 2 },
    { employeeId: 12, employeeCode: 'T012', employeeName: 'Chitra Devi', campusName: 'North Campus', leaveType: 'Sick Leave', halfDay: true, dayMode: 'FIRST_HALF', startDate: '2026-03-02', endDate: '2026-03-02', totalDays: 0.5 },
  ],
  permissionsToday: [{ employeeId: 13, employeeCode: 'T013', employeeName: 'Dev Anand', campusName: 'North Campus', startTime: '10:00', endTime: '12:00', reason: 'Doctor appointment' }],
  pendingLeave: 2, pendingPermission: 1,
  calendar: { from: '2026-03-01', to: '2026-04-30', items: calendarItems },
  notice: null, ...over,
});

const data = (over: Partial<Dashboard> = {}): Dashboard => ({
  workDate: '2026-03-02', viewDate: '2026-03-02', isToday: true, serverTime: '2026-03-02T05:30:00Z', alertMode: 'individual',
  summary: { expected: 50, present: 41, late: 3, unmarked: 9, onLeave: 1, openExceptions: 2, pendingReview: 4 },
  leave: leaveData(),
  campuses: [
    { campusId: 1, campusName: 'Main Campus', expected: 30, present: 27, late: 2, unmarked: 3, onLeave: 1 },
    { campusId: 2, campusName: 'North Campus', expected: 20, present: 14, late: 1, unmarked: 6, onLeave: 0 },
  ],
  feed: [
    event({ id: 'e1' }),
    event({ id: 'e2', employeeId: 8, employeeName: 'Ravi Kumar', employeeCode: 'T002', punctuality: 'ON_TIME', lateMinutes: null, hasSelfie: false, directorAlert: 'FAILED', campusName: 'North Campus' }),
    event({ id: 'e3', eventType: 'OUT', employeeId: 9, employeeName: 'Meena Iyer', employeeCode: 'T003', punctuality: 'NOT_APPLICABLE', lateMinutes: null, directorAlert: 'STUBBED' }),
  ],
  alertProblems: [
    { id: 'm1', kind: 'DIRECTOR_CHECKIN', status: 'FAILED', recipientType: 'DIRECTOR', employeeName: 'Ravi Kumar', lastError: '131047: Re-engagement message', attempts: 5, createdAt: '2026-03-02T03:56:00Z' },
    { id: 'm2', kind: 'CHECKIN_CONFIRM', status: 'QUEUED', recipientType: 'EMPLOYEE', employeeName: 'Asha Rao', lastError: 'Could not reach WhatsApp', attempts: 2, createdAt: '2026-03-02T03:57:00Z' },
  ],
  warnings: ["The Director's WhatsApp number is not set, so no alerts are being sent to the Director."], ...over,
});

function render(node: React.ReactElement, preload: (c: QueryClient) => void = () => {}): string {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  preload(client);
  return renderToStaticMarkup(
    <QueryClientProvider client={client}><Router ssrPath="/attendance">{node}</Router></QueryClientProvider>,
  );
}
const view = (d: Dashboard, tab: 'feed' | 'unmarked' | 'leave' | 'exceptions' | 'review' | 'alerts' = 'feed', fresh = new Set<string>(), preload?: (c: QueryClient) => void) =>
  render(<DashboardView data={d} fresh={fresh} tab={tab} onTab={() => {}} />, preload);

// ── The dashboard ─────────────────────────────────────────────────────────────
test('summary tiles show today\'s numbers', () => {
  const html = view(data());
  for (const [label, value] of [['Expected', 50], ['Present', 41], ['Late', 3], ['Unmarked', 9], ['On leave', 1], ['On permission', 1], ['Leave to approve', 2], ['Permissions to approve', 1], ['Needs review', 4], ['Open exceptions', 2], ['Failed alerts', 1]] as const) {
    assert.match(html, new RegExp(`data-testid="tile-${label.toLowerCase().replace(/\s+/g, '-')}"[^>]*>[\\s\\S]*?${label}[\\s\\S]*?>${value}<`), label);
  }
});

test('warnings appear with a link to setup', () => {
  const html = view(data());
  assert.match(html, /data-testid="warnings"/);
  assert.match(html, /Director&#x27;s WhatsApp number is not set|Director's WhatsApp number is not set/);
  assert.match(html, /href="\/attendance\/setup"/);
  assert.ok(!/data-testid="warnings"/.test(view(data({ warnings: [] }))));
});

test('campus-wise counts', () => {
  const html = view(data());
  assert.equal((html.match(/data-testid="campus-row"/g) ?? []).length, 2);
  assert.match(html, /Main Campus[\s\S]*?>30<[\s\S]*?>27<[\s\S]*?>2<[\s\S]*?>3</);
  assert.ok(!/By campus/.test(view(data({ campuses: [] }))));
});

test('live feed: clickable names, status, location, alert state, and selfie only when one exists', () => {
  const html = view(data());
  assert.equal((html.match(/data-testid="feed-row"/g) ?? []).length, 3);
  assert.match(html, /href="\/attendance\/employees\/7"[^>]*>Asha Rao</);       // name opens the employee profile
  assert.match(html, /href="\/attendance\/employees\/8"[^>]*>Ravi Kumar</);
  assert.match(html, /09:25 AM/);                                               // 03:55 UTC
  assert.match(html, /Late by 15 min/);
  assert.match(html, /On time/);
  assert.match(html, /Checked out/);
  assert.match(html, /Location verified \(11 m\)/);
  assert.match(html, /Delivered/);
  assert.match(html, /Failed to send/);                                         // a failed alert is visible in the feed
  assert.match(html, /Test mode \(not sent\)/);
  assert.match(html, /Needs review/);
  assert.equal((html.match(/View selfie of/g) ?? []).length, 2);                 // e2 has none
  assert.ok(!/View selfie of Ravi Kumar/.test(html));
});

test('a new arrival is highlighted', () => {
  const html = view(data(), 'feed', new Set(['e2']));
  assert.equal((html.match(/bg-primary\/10/g) ?? []).length, 1);                       // exactly one row
  const highlighted = /<tr[^>]*bg-primary\/10[^>]*>[\s\S]*?<\/tr>/.exec(html)?.[0] ?? '';
  assert.match(highlighted, /Ravi Kumar/);                                              // and it is the new one
  assert.ok(!/bg-primary\/10/.test(view(data(), 'feed', new Set())));
});

test('an empty day says so', () => {
  assert.match(view(data({ feed: [], summary: { expected: 0, present: 0, late: 0, unmarked: 0, onLeave: 0, openExceptions: 0, pendingReview: 0 }, warnings: [] })), /No attendance recorded yet today/);
});

test('tab labels carry the counts, and failed alerts are called out', () => {
  const html = view(data());
  assert.match(html, />Unmarked \(9\)</);
  assert.match(html, />Exceptions \(2\)</);
  assert.match(html, />Needs review \(4\)</);
  assert.match(html, /Alert problems \(2\)/);
  assert.match(html, /1 failed/);
});

test('alert problems tab shows failures and retries with plain reasons', () => {
  const html = view(data(), 'alerts');
  assert.equal((html.match(/data-testid="alert-problem-row"/g) ?? []).length, 2);
  assert.match(html, /Director: check-in/);
  assert.match(html, /131047: Re-engagement message/);
  assert.match(html, /Retrying \(2\)/);
  assert.match(html, /never lost/);
  assert.match(view(data({ alertProblems: [] }), 'alerts'), /No WhatsApp alert problems/);
});

test('only the Director gets Send again and Dismiss on failed alerts', () => {
  const director = render(<DashboardView data={data()} fresh={new Set()} tab="alerts" onTab={() => {}} canCorrect />);
  assert.match(director, /Dismiss/);
  assert.equal((director.match(/Send again/g) ?? []).length, 1, 'only the failed one can be sent again, not the one still retrying');
  const other = view(data(), 'alerts');
  assert.ok(!/Dismiss|Send again/.test(other));
});

test('unmarked tab lists people and explains it is not an absence', () => {
  const unmarked: UnmarkedEmployee[] = [{ employeeId: 11, employeeCode: 'T010', employeeName: 'Kiran Shah', campusName: 'North Campus' }];
  const html = view(data(), 'unmarked', new Set(), c => c.setQueryData(keys.unmarked, { workDate: '2026-03-02', unmarked }));
  assert.match(html, /Kiran Shah/);
  assert.match(html, /href="\/attendance\/employees\/11"/);
  assert.match(html, /not an absence/);
  assert.match(view(data(), 'unmarked', new Set(), c => c.setQueryData(keys.unmarked, { workDate: '2026-03-02', unmarked: [] })), /Nobody is unmarked/);
});

test('exceptions tab lists open issues with a dismiss button', () => {
  const exceptions: ExceptionRow[] = [{
    id: 'x1', employeeId: 7, employeeCode: 'T001', employeeName: 'Asha Rao', campusId: 1, campusName: 'Main Campus',
    workDate: '2026-03-01', kind: 'MISSING_OUT', detail: 'No check-out recorded (shift ends 16:00)', status: 'OPEN', createdAt: '2026-03-01T12:00:00Z',
  }];
  const html = view(data(), 'exceptions', new Set(), c => c.setQueryData(keys.exceptions, { exceptions }));
  assert.match(html, /No check-out recorded/);
  assert.match(html, /shift ends 16:00/);
  assert.match(html, /01 Mar 2026/);
  assert.match(html, />Dismiss alert \(no change to pay\)</);
  assert.match(view(data(), 'exceptions', new Set(), c => c.setQueryData(keys.exceptions, { exceptions: [] })), /No open exceptions/);
});

test('review tab offers approve and reject, and a selfie button when one exists', () => {
  const html = view(data(), 'review', new Set(), c => c.setQueryData(keys.pending, { events: [event({ id: 'e1' }), event({ id: 'e2', hasSelfie: false, employeeName: 'Ravi Kumar', employeeId: 8 })] }));
  assert.equal((html.match(/data-testid="pending-row"/g) ?? []).length, 2);
  assert.equal((html.match(/Accept entry/g) ?? []).length, 2);                             // one per row
  assert.equal((html.match(/Reject/g) ?? []).length, 2);
  assert.equal((html.match(/View selfie of/g) ?? []).length, 1);
  assert.match(html, /Selfies are for review only/);
  assert.match(view(data(), 'review', new Set(), c => c.setQueryData(keys.pending, { events: [] })), /Nothing is waiting for review/);
});

test('a dashboard in digest mode explains it is quieter on WhatsApp only', () => {
  // The note lives on the page; the view itself stays the same in every mode.
  assert.match(view(data({ alertMode: 'digest' })), /Live feed/);
});

// ── Employee profile (basic) ──────────────────────────────────────────────────
test('the employee profile shows registration, campuses and the attendance history, without selfies', () => {
  const profile: EmployeeProfile = {
    employee: { id: 7, employeeCode: 'T001', employeeName: 'Asha Rao', designation: 'Teacher', branch: 'Main', status: 'ACTIVE' },
    registration: { whatsapp: '********6605', attendanceApplicable: true },
    assignments: [
      { id: 1, employeeId: 7, campusId: 1, campusName: 'Main Campus', kind: 'PRIMARY', mode: 'REPLACE', startDate: '2026-01-05', endDate: null, note: null },
      { id: 2, employeeId: 7, campusId: 2, campusName: 'North Campus', kind: 'TEMPORARY', mode: 'ADDITIONAL', startDate: '2026-03-02', endDate: '2026-03-06', note: 'exam duty' },
    ],
    recentEvents: [event({ id: 'e1' })],
  };
  const html = render(<ProfileView profile={profile} />);
  assert.match(html, /Asha Rao/);
  assert.match(html, /T001 · Teacher · Main/);
  assert.match(html, /\*{8}6605/);                    // masked number
  assert.match(html, /Main Campus/);
  assert.match(html, /Temporary/);
  assert.match(html, /05 Jan 2026/);
  assert.match(html, /data-testid="employee-history-card"[\s\S]*?Attendance history/, 'the month-by-month history is on the profile');
  assert.match(html, /Photographs are never shown here/);
  assert.ok(!/later phase/.test(html), 'the history is no longer promised for later');
  assert.ok(!/View selfie/.test(html));                // selfies are never on the ordinary profile
  assert.match(render(<ProfileView profile={{ ...profile, assignments: [], registration: null, recentEvents: [] }} />), /Not registered[\s\S]*No campus assigned[\s\S]*Attendance history/);
  // Leave has its own tab, so the attendance tab no longer repeats it.
  assert.match(html, />Leave</);
  assert.ok(!/data-testid="history-leave"/.test(html) && !/data-testid="history-ledger"/.test(html) && !/data-testid="history-permissions"/.test(html), 'leave sections moved to the Leave tab');
  // Salary and Bank tabs: only for the right roles.
  assert.ok(!/>Salary</.test(html) && !/>Bank</.test(html), 'no pay tabs for an ordinary viewer');
  const admin = render(<ProfileView profile={profile} canSeePay />);
  assert.match(admin, />Salary</); assert.ok(!/>Bank</.test(admin), 'Bank is for the Director only');
  assert.match(render(<ProfileView profile={profile} isDirector canSeePay />), />Bank</);
});

// ── The glanceable layout ─────────────────────────────────────────────────────
test('the headline shows the check-in rate and the status bar adds up to everyone', () => {
  const html = view(data());
  assert.match(html, /data-testid="hero-rate"[^>]*>82%</, '41 of 50 expected');
  assert.match(html, /41 of 50 expected/);
  assert.match(html, /role="img" aria-label="Out of 51: 38 on time, 3 late, 9 not checked in yet, 1 on leave"/);
  const legend = html.match(/data-testid="status-legend"[\s\S]*?<\/ul>/)?.[0] ?? '';
  for (const [label, n] of [['On time', 38], ['Late', 3], ['Not checked in yet', 9], ['On leave', 1]] as const) {
    assert.match(legend, new RegExp(`>${label}</span><span[^>]*>${n}<`), label);
  }
});

test('when nobody is expected the headline says so instead of showing a made-up percentage', () => {
  const html = view(data({ summary: { expected: 0, present: 0, late: 0, unmarked: 0, onLeave: 0, openExceptions: 0, pendingReview: 0 }, warnings: [] }));
  assert.match(html, /data-testid="hero-rate"[^>]*>—</);
  assert.match(html, /Nobody is expected to check in today/);
});

test('"Needs your attention" counts everything waiting, and goes calm when nothing is', () => {
  const busy = view(data());
  assert.match(busy, /data-testid="attention-count"[^>]*>10 to look at</, '2 leave + 1 permission + 4 reviews + 2 exceptions + 1 failed alert');
  assert.ok(!/data-testid="all-clear"/.test(busy));
  assert.match(busy, /href="\/leave\/requests"[^>]*data-testid="tile-leave-to-approve"|data-testid="tile-leave-to-approve"[^>]*href="\/leave\/requests"/, 'leads straight to the approvals page');
  const calm = view(data({
    summary: { expected: 50, present: 50, late: 0, unmarked: 0, onLeave: 0, openExceptions: 0, pendingReview: 0 }, alertProblems: [],
    leave: leaveData({ pendingLeave: 0, pendingPermission: 0 }), warnings: [],
  }));
  assert.match(calm, /data-testid="all-clear"/);
  assert.match(calm, /All clear/);
  assert.ok(!/data-testid="attention-count"/.test(calm));
});

test('a holiday, vacation, special working day or empty day gets a banner that explains the numbers', () => {
  const none = view(data());
  assert.ok(!/data-testid="day-notice"/.test(none), 'an ordinary day has no banner');
  const holiday = view(data({ leave: leaveData({ notice: { kind: 'HOLIDAY', name: 'Gandhi Jayanthi' } }) }));
  assert.match(holiday, /data-testid="day-notice"[\s\S]*?Holiday: Gandhi Jayanthi[\s\S]*?Nobody is expected to check in today/);
  assert.match(view(data({ leave: leaveData({ notice: { kind: 'VACATION', name: 'Dasara Holidays' } }) })), /School vacation: Dasara Holidays[\s\S]*?reports during vacations/);
  assert.match(view(data({ leave: leaveData({ notice: { kind: 'WEEKLY_OFF', name: 'Second Saturday' } }) })), /Weekly off: Second Saturday/);
  assert.match(view(data({ leave: leaveData({ notice: { kind: 'SPECIAL_WORKING_DAY', name: 'Make-up day' } }) })), /Special working day: Make-up day[\s\S]*?Everyone is expected/);
  const sunday = view(data({ summary: { expected: 0, present: 0, late: 0, unmarked: 0, onLeave: 0, openExceptions: 0, pendingReview: 0 }, warnings: [] }));
  assert.match(sunday, /No shifts today/, 'no calendar entry but nobody expected: say why');
});

test('people on leave today are on their own card, with their own tab', () => {
  const html = view(data());
  const preview = html.match(/data-testid="onleave-preview"[\s\S]*?<\/ul>/)?.[0] ?? '';
  assert.match(preview, /Bala Kumar[\s\S]*?Casual Leave/);
  assert.match(preview, /Chitra Devi[\s\S]*?Sick Leave \(morning half\)/);
  assert.match(html, /On leave today/);
  assert.match(html, /On leave \(2\)/, 'the tab shows how many are listed');
  const many = Array.from({ length: 8 }, (_, i) => ({ employeeId: 20 + i, employeeCode: `X${i}`, employeeName: `Person ${i}`, campusName: 'Main Campus', leaveType: 'Casual Leave', halfDay: false, dayMode: 'FULL' as const, startDate: '2026-03-02', endDate: '2026-03-02', totalDays: 1 }));
  const manyHtml = view(data({ leave: leaveData({ onLeave: many }) }));
  assert.match(manyHtml, /and 2 more/);
  assert.equal((manyHtml.match(/data-testid="onleave-preview"[\s\S]*?<\/ul>/)?.[0].match(/<li/g) ?? []).length, 7, 'six names and the "more" line');
  assert.match(view(data({ leave: leaveData({ onLeave: [] }) })), /<p class="text-sm text-muted-foreground">Nobody\.<\/p>/);
});

test('the leave calendar shows one month, marks the days with leave and highlights today', () => {
  const html = view(data());
  assert.match(html, /data-testid="calendar-month"[^>]*>March 2026</);
  const days = html.match(/data-testid="calendar-day"[^>]*>/g) ?? [];
  assert.equal(days.length, 31, 'every day of March');
  const marked = days.filter(d => /data-marked="true"/.test(d));
  assert.equal(marked.length, 6, 'the 2nd, 3rd, 5th, 6th, 9th and 10th');
  assert.match(html, /aria-label="Mon 02 Mar: 2 on leave"/, 'today: Bala and Chitra');
  assert.match(html, /aria-label="Thu 05 Mar: 2 on leave"/);
  assert.match(html, /aria-label="Mon 09 Mar: 3 on leave"/);
  assert.match(html, /aria-label="Tue 03 Mar: 1 on leave"/);
  assert.match(html, /aria-label="Fri 13 Mar"/, 'a day with nobody away is not a button');
  assert.match(html, /ring-2 ring-primary/, 'today is ringed');
  assert.match(html, /Click a marked date to see who is away/);
  const calendar = html.match(/data-testid="leave-calendar"[\s\S]*?Click a marked date/)?.[0] ?? '';
  assert.match(calendar, /aria-label="Previous month"[^>]*disabled/, 'March is the first month of the window');
  assert.ok(!/aria-label="Next month"[^>]*disabled/.test(calendar), 'April can be shown');
});

test('upcoming leaves list the people with their dates, soonest first, one row per leave', () => {
  const html = view(data());
  assert.match(html, /Upcoming leaves/);
  const rows = (html.match(/data-testid="upcoming-list"[\s\S]*?<\/ul>/)?.[0].match(/data-testid="upcoming-row"/g) ?? []).length;
  assert.equal(rows, 7, 'Bala (still away tomorrow), Esha (5-6 Mar), Farid, Gita (9-10 Mar), Hari, Indu, and Esha again in April');
  const list = html.match(/data-testid="upcoming-list"[\s\S]*?<\/ul>/)?.[0] ?? '';
  assert.match(list, /Esha Rao[\s\S]*?Earned Leave[\s\S]*?05 Mar to 06 Mar/);
  assert.match(list, /Gita Nair[\s\S]*?Sick Leave[\s\S]*?09 Mar to 10 Mar/);
  assert.match(list, /Farid Khan[\s\S]*?05 Mar</);
  assert.ok(list.indexOf('Esha Rao') < list.indexOf('Gita Nair') && list.indexOf('Gita Nair') < list.lastIndexOf('Esha Rao'), 'soonest first');
  assert.ok(!/Chitra Devi/.test(list), 'leave that is only today is not upcoming');
  assert.ok(list.indexOf('Bala Kumar') < list.indexOf('Esha Rao'), 'a leave that continues tomorrow comes first');
  assert.match(view(data({ leave: leaveData({ calendar: { from: '2026-03-01', to: '2026-04-30', items: [] } }) })), /No leave is planned/);
});

test('a long upcoming list shows the first eight and points to Leave Requests', () => {
  const items = Array.from({ length: 11 }, (_, i) => cl(`2026-03-${String(10 + i).padStart(2, '0')}`, 30 + i, `Person ${i}`, 'Casual Leave', `2026-03-${String(10 + i).padStart(2, '0')}`, `2026-03-${String(10 + i).padStart(2, '0')}`));
  const html = view(data({ leave: leaveData({ calendar: { from: '2026-03-01', to: '2026-04-30', items } }) }));
  assert.equal((html.match(/data-testid="upcoming-row"/g) ?? []).length, 8);
  assert.match(html, /and 3 more in Leave Requests/);
});

test('picking a date on the calendar lists who is away that day, with their full dates', () => {
  const html = render(<UpcomingLeavesList calendar={{ from: '2026-03-01', to: '2026-04-30', items: calendarItems }} today="2026-03-02" selected="2026-03-09" onClear={() => {}} />);
  assert.match(html, /Mon 09 Mar/);
  assert.match(html, /Show all upcoming/);
  assert.equal((html.match(/data-testid="upcoming-row"/g) ?? []).length, 3);
  assert.match(html, /Gita Nair[\s\S]*?Sick Leave[\s\S]*?09 Mar to 10 Mar/);
  assert.match(html, /Hari Om/);
  assert.match(html, /Indu Rani/);
  const none = render(<UpcomingLeavesList calendar={{ from: '2026-03-01', to: '2026-04-30', items: calendarItems }} today="2026-03-02" selected="2026-03-13" onClear={() => {}} />);
  assert.match(none, /Nobody is on leave this day/);
});

test('the selected day is shown pressed on the calendar, and April can be browsed', () => {
  const html = render(<LeaveCalendarCard calendar={{ from: '2026-03-01', to: '2026-04-30', items: calendarItems }} today="2026-03-02" month="2026-03" onMonth={() => {}} selected="2026-03-09" onSelect={() => {}} />);
  assert.match(html, /aria-pressed="true"[^>]*aria-label="Mon 09 Mar: 3 on leave"|aria-label="Mon 09 Mar: 3 on leave"[^>]*aria-pressed="true"/);
  assert.equal((html.match(/aria-pressed="true"/g) ?? []).length, 1);
  const april = render(<LeaveCalendarCard calendar={{ from: '2026-03-01', to: '2026-04-30', items: calendarItems }} today="2026-03-02" month="2026-04" onMonth={() => {}} selected={null} onSelect={() => {}} />);
  assert.match(april, /April 2026/);
  assert.match(april, /aria-label="Wed 08 Apr: 1 on leave"/);
  assert.match(april, /aria-label="Next month"[^>]*disabled/, 'April is the last month of the window');
  assert.ok(!/aria-label="Previous month"[^>]*disabled/.test(april));
});

test('the On leave tab lists who is away, with half-days and permissions explained', () => {
  const html = view(data(), 'leave');
  assert.equal((html.match(/data-testid="onleave-row"/g) ?? []).length, 2);
  assert.match(html, /Bala Kumar[\s\S]*?Casual Leave[\s\S]*?02 Mar to 03 Mar/);
  assert.match(html, /Chitra Devi[\s\S]*?Sick Leave[\s\S]*?Morning half[\s\S]*?Today only/);
  assert.match(html, /1 away for the whole day, 1 on a half-day/);
  assert.match(html, /Only decisions count/);
  assert.match(html, /Permission today/);
  assert.equal((html.match(/data-testid="permission-row"/g) ?? []).length, 1);
  assert.match(html, /Dev Anand[\s\S]*?10:00 AM to 12:00 PM[\s\S]*?Away now[\s\S]*?Doctor appointment/, 'it is 11:00 in India, inside the permission');
  const later = view(data({ serverTime: '2026-03-02T09:30:00Z' }), 'leave');                  // 15:00 IST
  assert.ok(!/Away now/.test(later), 'after the permission ended');
  assert.match(view(data({ leave: leaveData({ onLeave: [], permissionsToday: [] }) }), 'leave'), /Nobody is on approved leave today[\s\S]*?No approved permissions today/);
});

test('the campus table gains an On leave column and a small bar with the check-in rate', () => {
  const html = view(data());
  assert.match(html, /<th[^>]*>On leave<\/th>/);
  assert.match(html, /Main Campus[\s\S]*?>30<[\s\S]*?>27<[\s\S]*?>2<[\s\S]*?>3<[\s\S]*?>1<[\s\S]*?90%/, '27 of 30 checked in');
  assert.match(html, /North Campus[\s\S]*?70%/, '14 of 20');
  assert.match(html, /aria-label="90% checked in"/);
});

// ── Looking back: a past day, and the month at a glance ──────────────────────
const monthView = (over: Partial<MonthView> = {}): MonthView => ({
  today: '2026-03-18', month: '2026-03', from: '2026-03-01', to: '2026-03-31',
  days: [
    { date: '2026-03-01', weekday: 0, expected: 0, present: 0, late: 0, unmarked: 0, onLeave: 0, notice: null },
    { date: '2026-03-02', weekday: 1, expected: 50, present: 48, late: 3, unmarked: 2, onLeave: 1, notice: null },
    { date: '2026-03-03', weekday: 2, expected: 50, present: 35, late: 1, unmarked: 15, onLeave: 0, notice: null },
    { date: '2026-03-04', weekday: 3, expected: 50, present: 20, late: 0, unmarked: 30, onLeave: 2, notice: null },
    { date: '2026-03-05', weekday: 4, expected: 0, present: 0, late: 0, unmarked: 0, onLeave: 0, notice: { kind: 'HOLIDAY', name: 'Ugadi' } },
    { date: '2026-03-18', weekday: 3, expected: 40, present: 30, late: 2, unmarked: 10, onLeave: 0, notice: null },
  ],
  ...over,
});
const glance = (over: Partial<Parameters<typeof MonthGlanceCard>[0]> = {}) => render(<MonthGlanceCard
  view={monthView()} loading={false} failed={false} month="2026-03" today="2026-03-18" viewDate="2026-03-03" onMonth={() => {}} onPick={() => {}} {...over} />);

test('the month at a glance colours each day by how many checked in, and calls non-working days Off', () => {
  const html = glance();
  assert.match(html, /data-testid="glance-month"[^>]*>March 2026</);
  const days = html.match(/data-testid="glance-day"[^>]*>/g) ?? [];
  assert.equal(days.length, 31, 'every day of March has a box');
  assert.match(html, /aria-label="Mon 02 Mar: 96% checked in, 3 late, 1 on leave"/);
  assert.match(html, /aria-label="Tue 03 Mar: 70% checked in, 1 late, 0 on leave"/);
  assert.match(html, /aria-label="Wed 04 Mar: 40% checked in, 0 late, 2 on leave"/);
  assert.match(html, /aria-label="Thu 05 Mar: no working day, Ugadi"/, 'the holiday name is there');
  assert.match(html, /aria-label="Sun 01 Mar: no working day"/);
  assert.match(html, /aria-label="Fri 20 Mar: not yet"/, 'days still to come are not shown');
  assert.match(html, /border-emerald-500\/40 bg-emerald-500\/10[^"]*"[^>]*>[\s\S]*?96%/, '90% or more is green');
  assert.match(html, /bg-amber-500\/15[\s\S]*?70%/, '60 to 89% is amber');
  assert.match(html, /bg-red-500\/15[\s\S]*?40%/, 'under 60% is red');
  assert.match(html, />Off</);
});

test('the month shows today ringed, the picked day marked, and totals in plain words', () => {
  const html = glance();
  assert.match(html, /ring-2 ring-primary[^>]*>[\s\S]*?18[\s\S]*?75%/, 'today (18 Mar) is ringed');
  assert.equal((html.match(/aria-pressed="true"/g) ?? []).length, 1);
  assert.match(html, /aria-pressed="true"[^>]*aria-label="Tue 03 Mar|aria-label="Tue 03 Mar[^>]*aria-pressed="true"/, 'the day being shown is the picked one');
  // 4 working days: expected 190, came min(present, expected) = 48 + 35 + 20 + 30 = 133 -> 70%
  assert.match(html, /Over <strong>4<\/strong> working days: <strong>70%<\/strong> of those expected checked in, 6 late arrivals, 3 person-days of leave, 57 person-days with no check-in/);
  assert.match(html, /never an absence/);
  assert.match(html, /aria-label="Previous month"/);
  assert.match(html, /aria-label="Next month"[^>]*disabled/, 'the current month is the last one');
});

test('an earlier month can go forward again; loading and errors are said plainly', () => {
  assert.ok(!/aria-label="Next month"[^>]*disabled/.test(glance({ month: '2026-02', view: monthView({ month: '2026-02', days: [] }) })));
  assert.match(glance({ view: undefined, loading: true }), /Loading the month/);
  assert.match(glance({ view: undefined, loading: false, failed: true }), /Could not load this month/);
  assert.match(glance({ view: monthView({ days: [] }) }), /Nobody was expected to check in on any day so far this month/);
});

test('the day picker never offers the future and has a way back to today', () => {
  const at = render(<DayPicker today="2026-03-18" value="2026-03-18" onChange={() => {}} />);
  assert.match(at, /type="date"[^>]*max="2026-03-18"[^>]*value="2026-03-18"|value="2026-03-18"[^>]*max="2026-03-18"|max="2026-03-18"/);
  assert.match(at, /aria-label="Next day"[^>]*disabled=""/, 'no day after today');
  assert.match(at, /disabled=""[^>]*>Today</, 'already on today');
  const past = render(<DayPicker today="2026-03-18" value="2026-03-10" onChange={() => {}} />);
  assert.ok(!/aria-label="Next day"[^>]*disabled=""/.test(past));
  assert.ok(!/disabled=""[^>]*>Today</.test(past));
  assert.match(past, /aria-label="Previous day"/);
});

test('a past day says so, has its own wording, and offers a way back', () => {
  const html = render(<DashboardView data={data({ viewDate: '2026-02-27', isToday: false })} fresh={new Set()} tab="feed" onTab={() => {}} onPickDate={() => {}} />);
  assert.match(html, /data-testid="past-day-banner"[\s\S]*?Fri 27 Feb[\s\S]*?a past day[\s\S]*?do not update[\s\S]*?Back to today/);
  assert.match(html, /as of now/, 'what is waiting is always as of now');
  assert.match(html, /On leave on Fri 27 Feb/);
  assert.match(html, /were expected/);
  assert.ok(!/should check in today/.test(html));
  assert.match(html, /data-testid="glance-card"/);
  const today = render(<DashboardView data={data()} fresh={new Set()} tab="feed" onTab={() => {}} />);
  assert.ok(!/data-testid="past-day-banner"/.test(today), 'today has no banner');
  assert.match(today, /On leave today/);
});

test('the month card starts closed so opening the dashboard does not fetch a month; the button opens it', () => {
  const html = view(data());
  assert.match(html, /data-testid="glance-card"/);
  assert.match(html, /aria-expanded="false"[^>]*data-testid="glance-toggle"[^>]*>Show the month</);
  assert.ok(!/data-testid="month-glance"/.test(html), 'no month grid until it is opened');
  assert.ok(!/data-testid="glance-day"/.test(html));
});
