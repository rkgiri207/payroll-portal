import assert from 'node:assert/strict';
import test from 'node:test';
import * as XLSX from 'xlsx';
import { employeeMonthSheets, tablesToXlsx } from '../leave/reportExcel';
import { averageCheckIn, clockFromMinutes, getEmployeeMonth, type EmployeeMonth } from './employeeHistory';
import { addManualEntry, cancelEvent, validateCancel, validateManualEntry } from './manualEntry';
import { FakeDb } from './testSupport';

test('a manual entry needs a real date, check-in or check-out, a time like 09:05 and a reason', () => {
  const good = { date: '2026-09-02', type: 'IN', time: '09:05', reason: 'Phone was broken', campusId: 3 };
  const ok = validateManualEntry(good);
  assert.ok(ok.ok && ok.value.campusId === 3 && ok.value.reason === 'Phone was broken');
  assert.ok(validateManualEntry({ ...good, campusId: undefined }).ok, 'the campus is optional');
  assert.ok(validateManualEntry({ ...good, reason: '  Phone was broken  ' }).ok && (validateManualEntry({ ...good, reason: '  Phone was broken  ' }) as any).value.reason === 'Phone was broken', 'the reason is trimmed');
  for (const bad of [
    { ...good, date: '2026-02-30' }, { ...good, date: undefined }, { ...good, type: 'BREAK' }, { ...good, time: '9:05' }, { ...good, time: '24:00' },
    { ...good, time: '09:60' }, { ...good, reason: '' }, { ...good, reason: 'ok' }, { ...good, reason: 'x'.repeat(301) }, { ...good, campusId: -1 }, { ...good, campusId: 'abc' },
  ]) assert.equal(validateManualEntry(bad).ok, false, JSON.stringify(bad));
  assert.equal(validateManualEntry(null).ok, false);
});

test('a cancellation needs a reason too', () => {
  assert.ok(validateCancel({ reason: 'Wrong time entered' }).ok);
  assert.equal(validateCancel({ reason: 'no' }).ok, false);
  assert.equal(validateCancel({}).ok, false);
  assert.equal(validateCancel(null).ok, false);
});

const NOW = new Date('2026-09-18T07:00:00Z');   // 12:30 India time

test('the date and time rules are checked before the database is touched', async () => {
  const db = new FakeDb();
  const base = { employeeId: 1, campusId: null, reason: 'Phone was broken', userId: 1, now: NOW };
  assert.equal((await addManualEntry(db.asPool(), { ...base, date: '2026-09-19', type: 'IN', time: '09:00' })).ok, false);
  assert.equal((await addManualEntry(db.asPool(), { ...base, date: '2026-07-01', type: 'IN', time: '09:00' })).ok, false, 'older than 62 days');
  const late = await addManualEntry(db.asPool(), { ...base, date: '2026-09-18', type: 'IN', time: '14:00' });
  assert.ok(!late.ok && late.code === 'TIME', 'a time still to come today');
  assert.equal(db.calls.length, 0, 'nothing was asked of the database');
});

test('adding and cancelling use matching placeholders', async () => {
  const db = new FakeDb()
    .on(/select id from employees/, { rows: [{ id: 1 }] })
    .on(/select campus_id from employee_campus_assignments/, { rows: [{ campus_id: 2 }] })
    .on(/select id from campuses/, { rows: [{ id: 2 }] })
    .on(/insert into attendance_events/, { rows: [{ id: 'ev-1' }] });
  try { await addManualEntry(db.asPool(), { employeeId: 1, date: '2026-09-02', type: 'IN', time: '09:05', campusId: null, reason: 'Phone was broken', userId: 1, now: NOW }); }
  catch (error) { if (error instanceof Error && /placeholder mismatch/.test(error.message)) assert.fail(error.message); }
  const insert = db.where(/insert into attendance_events/)[0];
  assert.ok(insert, 'it reached the insert');
  assert.equal(insert.params[2], 'IN');
  assert.equal(insert.params[10], false, 'inside the academic year, so not flagged');
  assert.equal(String(insert.params[9]), String(new Date('2026-09-02T09:05:00+05:30')), 'the time is India time');

  const cancel = new FakeDb().on(/from attendance_events where id = \$1 for update/, { rows: [{ employee_id: 1, event_type: 'OUT', work_date: '2026-09-02', t: '16:00', source: 'WHATSAPP_LINK', is_valid: true }] });
  try { await cancelEvent(cancel.asPool(), { eventId: '11111111-1111-1111-1111-111111111111', reason: 'Wrong time', userId: 1, now: NOW }); }
  catch (error) { if (error instanceof Error && /placeholder mismatch/.test(error.message)) assert.fail(error.message); }
  assert.ok(cancel.where(/set is_valid = false/).length === 1);
});

test('the profile query uses matching placeholders', async () => {
  const db = new FakeDb().on(/from employees e/, { rows: [{ id: 1, employee_code: 'T1', employee_name: 'Asha', designation: null, branch: null, status: 'ACTIVE', campus_name: 'Main' }] });
  try { await getEmployeeMonth(db, { employeeId: 1, month: '2026-09', today: '2026-09-18' }); }
  catch (error) { if (error instanceof Error && /placeholder mismatch/.test(error.message)) assert.fail(error.message); }
  assert.ok(db.calls.length >= 8, 'it asked for the pieces side by side');
});

test('average check-in time', () => {
  assert.equal(averageCheckIn([]), null);
  assert.equal(averageCheckIn(['09:02', '09:30', '08:56']), '09:09');
  assert.equal(averageCheckIn(['09:00']), '09:00');
  assert.equal(clockFromMinutes(65), '01:05');
  assert.equal(clockFromMinutes(9 * 60 + 7), '09:07');
});

const month: EmployeeMonth = {
  employee: { id: 1, code: '=T001', name: 'Asha Rao', designation: 'Teacher', branch: null, active: true, campusName: 'Main Campus' },
  month: '2026-09', from: '2026-09-01', to: '2026-09-30',
  stats: { workingDays: 22, presentDays: 3, onTimeDays: 2, lateDays: 1, approvedLeaveDays: 1.5, unpaidLeaveDays: 0, lopDays: 0, noCheckInDays: 8, missingCheckOuts: 1, averageCheckIn: '09:09', permissionCount: 1, attendancePercent: 27 },
  days: [
    { date: '2026-09-01', weekday: 2, future: false, notice: null, status: 'P', halfLeave: false, inTime: '09:02', outTime: '16:05', lateMinutes: null, inEventId: 'a', outEventId: 'b', location: { result: 'PASSED', distanceM: 13.4 }, source: 'WHATSAPP_LINK', manualReason: null, review: 'APPROVED' },
    { date: '2026-09-02', weekday: 3, future: false, notice: null, status: 'L', halfLeave: false, inTime: '09:30', outTime: null, lateMinutes: 20, inEventId: 'c', outEventId: null, location: { result: 'MANUAL', distanceM: null }, source: 'MANUAL', manualReason: 'Phone was broken', review: 'APPROVED' },
    { date: '2026-09-03', weekday: 4, future: false, notice: null, status: 'O', halfLeave: false, inTime: null, outTime: null, lateMinutes: null, inEventId: null, outEventId: null, location: null, source: null, manualReason: null, review: null },
    { date: '2026-09-08', weekday: 2, future: false, notice: null, status: 'V', halfLeave: false, inTime: null, outTime: null, lateMinutes: null, inEventId: null, outEventId: null, location: null, source: null, manualReason: null, review: null },
    { date: '2026-09-30', weekday: 3, future: true, notice: null, status: null, halfLeave: false, inTime: null, outTime: null, lateMinutes: null, inEventId: null, outEventId: null, location: null, source: null, manualReason: null, review: null },
  ],
  leave: [{ id: 'l1', leaveType: 'Casual Leave', startDate: '2026-09-08', endDate: '2026-09-08', dayMode: 'FULL', totalDays: 1, paidDays: 1, lopDays: 0, status: 'APPROVED', submittedAt: '2026-09-01 10:00' }],
  academicYear: { id: 1, label: '2026-27' },
  balances: [{ leaveType: 'Casual Leave', balance: 2 }],
  ledger: [
    { date: '2026-09-01', leaveType: 'Casual Leave', entryType: 'OPENING', amount: 3, reason: 'Opening balance', balance: 3 },
    { date: '2026-09-08', leaveType: 'Casual Leave', entryType: 'DEDUCTION', amount: -1, reason: null, balance: 2 },
  ],
  permissions: [{ id: 'p1', date: '2026-09-10', startTime: '10:00', endTime: '11:00', status: 'APPROVED' }],
};

test('one employee month is a workbook of five sheets with the numbers, the days, the leave, the ledger and the permissions', () => {
  const sheets = employeeMonthSheets(month);
  assert.deepEqual(sheets.map(s => s.name), ['Summary', 'Day by day', 'Leave', 'Balance ledger', 'Permissions']);
  const book = XLSX.read(tablesToXlsx(sheets), { type: 'buffer' });
  assert.deepEqual(book.SheetNames, sheets.map(s => s.name));
  const rows = (name: string) => XLSX.utils.sheet_to_json<unknown[]>(book.Sheets[name], { header: 1, blankrows: true });

  const summary = rows('Summary');
  assert.match(String(summary[0][0]), /^Attendance summary, Asha Rao/);
  const measure = (label: string) => summary.find(r => r[0] === label)?.[1];
  assert.equal(measure('Present days'), 3);
  assert.equal(measure('Late arrivals'), 1);
  assert.equal(measure('Approved leave days'), 1.5);
  assert.equal(measure('Average check-in time (IST)'), '09:09');
  assert.equal(measure('Attendance % (of days expected so far)'), 27);
  assert.equal(measure('Leave balance: Casual Leave'), 2);
  assert.match(String(summary[2][0]), /not an absence/);

  const daily = rows('Day by day');
  const dAt = daily.findIndex(r => r[0] === 'Date');
  const body = daily.slice(dAt + 1).filter(r => r.length > 0);
  assert.equal(body.length, 4, 'days with nothing to say (future) are left out');
  assert.deepEqual(body[0].slice(0, 5), ['01 Sep 2026', 'Tue', 'On time', '09:02', '16:05']);
  assert.equal(body[0][7], 13, 'distance in whole metres');
  assert.deepEqual([body[1][2], body[1][5], body[1][6], body[1][8], body[1][9]], ['Late', 20, 'Entered by hand', 'Entered by the Director', 'Phone was broken']);
  assert.equal(body[3][2], 'Leave');

  const ledger = rows('Balance ledger');
  const lAt = ledger.findIndex(r => r[0] === 'Date');
  assert.deepEqual(ledger[lAt + 2].slice(0, 5), ['08 Sep 2026', 'Casual Leave', 'Deduction', -1, 2]);
  assert.equal(rows('Permissions').find(r => r[0] === '10 Sep 2026')?.[3], 'Approved');
});
