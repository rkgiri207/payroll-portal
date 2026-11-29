import assert from 'node:assert/strict';
import test from 'node:test';
import * as XLSX from 'xlsx';
import { registerDetailTable, registerGridTable, cellCode, tablesToXlsx } from '../leave/reportExcel';
import { buildRow, getAttendanceRegister, getMonthView, inBatches, noticesBetween, type AttendanceRegister, type EventFact, type LeaveFact } from './dayViews';
import { assertPlaceholdersMatch, FakeDb } from './testSupport';
import { pickViewDate } from './viewDate';

/** Run a function; only a placeholder mismatch counts as a failure (other errors come from the empty fake data). */
async function mustNotMismatch(name: string, fn: (db: FakeDb) => Promise<unknown>): Promise<void> {
  const db = new FakeDb();
  try { await fn(db); } catch (error) {
    if (error instanceof Error && /SQL placeholder mismatch/.test(error.message)) assert.fail(`${name}: ${error.message}`);
  }
  assert.ok(db.calls.length > 0, `${name} ran no query`);
}

test('the look-back queries use matching placeholders', async () => {
  assert.doesNotThrow(() => assertPlaceholdersMatch('select $1', ['a']));
  await mustNotMismatch('noticesBetween', db => noticesBetween(db, '2026-09-01', '2026-09-30'));
  await mustNotMismatch('getMonthView', db => getMonthView(db, { month: '2026-09', today: '2026-09-10' }));
  await mustNotMismatch('getAttendanceRegister', db => getAttendanceRegister(db, { month: '2026-09', today: '2026-09-10', search: null }));
  await mustNotMismatch('getAttendanceRegister (search)', db => getAttendanceRegister(db, { month: '2026-09', today: '2026-09-10', search: 'asha_%' }));
});

test('a date that cannot be looked at falls back to today', () => {
  const today = '2026-12-01';
  assert.equal(pickViewDate(undefined, today), today);
  assert.equal(pickViewDate('2026-11-20', today), '2026-11-20');
  assert.equal(pickViewDate('2026-12-01', today), today);
  assert.equal(pickViewDate('2026-12-02', today), today, 'the future is not shown');
  assert.equal(pickViewDate('2026-02-30', today), today, 'not a real date');
  assert.equal(pickViewDate('yesterday', today), today);
  assert.equal(pickViewDate('2018-01-01', today), today, 'absurdly far back');
  assert.equal(pickViewDate(['2026-11-20'], today), today);
});

test('work is done a few queries at a time, in order', async () => {
  let running = 0; let peak = 0;
  const out = await inBatches([1, 2, 3, 4, 5, 6, 7], 3, async n => { running += 1; peak = Math.max(peak, running); await new Promise(r => setTimeout(r, 2)); running -= 1; return n * 10; });
  assert.deepEqual(out, [10, 20, 30, 40, 50, 60, 70]);
  assert.ok(peak <= 3);
});

// ── One employee's row ───────────────────────────────────────────────────────
const days = ['2026-09-01', '2026-09-02', '2026-09-03', '2026-09-04', '2026-09-05', '2026-09-06', '2026-09-07'].map((date, i) => ({ date, future: i > 5 }));
const ev = (date: string, type: 'IN' | 'OUT', time: string, punctuality = 'ON_TIME', lateMinutes: number | null = null): EventFact => ({ employeeId: 1, date, type, time, punctuality, lateMinutes });
const lv = (date: string, fraction: number): LeaveFact => ({ employeeId: 1, date, fraction });

test('a day is present, late, on leave, off, or expected with no check-in; never "absent"', () => {
  const { cells, totals } = buildRow(days, {
    expected: new Set(['2026-09-01', '2026-09-02', '2026-09-03', '2026-09-04', '2026-09-06', '2026-09-07']),
    events: [
      ev('2026-09-01', 'IN', '09:02'), ev('2026-09-01', 'OUT', '16:05'),
      ev('2026-09-02', 'IN', '09:25', 'LATE', 15), ev('2026-09-02', 'OUT', '16:00'),
    ],
    leave: [lv('2026-09-03', 1)],
  });
  assert.deepEqual(cells.map(c => c.status), ['P', 'L', 'V', 'N', 'O', 'N', null]);
  assert.deepEqual([cells[0].inTime, cells[0].outTime], ['09:02', '16:05']);
  assert.equal(cells[1].lateMinutes, 15);
  assert.equal(cells[0].lateMinutes, null);
  assert.deepEqual(totals, { present: 2, late: 1, leaveDays: 1, noCheckIn: 2, missingCheckOut: 0 });
  assert.ok(!cells.some(c => (c.status as string) === 'A'), 'there is no absent status');
});

test('a check-in without a check-out on a past day is flagged for review; today and the future are not', () => {
  const { cells, totals } = buildRow(
    [{ date: '2026-09-01', future: false }, { date: '2026-09-02', future: true }],
    { expected: new Set(['2026-09-01']), events: [ev('2026-09-01', 'IN', '09:00'), ev('2026-09-02', 'IN', '09:00')], leave: [] },
  );
  assert.equal(cells[0].outTime, null);
  assert.equal(totals.missingCheckOut, 1, 'only the past day');
  assert.equal(totals.present, 2);
});

test('half-day leave: the employee still works the other half', () => {
  const { cells, totals } = buildRow(
    [{ date: '2026-09-01', future: false }, { date: '2026-09-02', future: false }],
    { expected: new Set(['2026-09-01', '2026-09-02']), events: [ev('2026-09-01', 'IN', '09:00'), ev('2026-09-01', 'OUT', '13:00')], leave: [lv('2026-09-01', 0.5), lv('2026-09-02', 0.5)] },
  );
  assert.deepEqual(cells.map(c => [c.status, c.halfLeave]), [['P', true], ['N', true]]);
  assert.equal(totals.leaveDays, 1);
  assert.equal(totals.noCheckIn, 1);
  assert.equal(cellCode(cells[0]), 'P½');
});

test('a check-in on a day that was not expected (for example a special day) still counts as present', () => {
  const { cells, totals } = buildRow([{ date: '2026-09-06', future: false }], { expected: new Set(), events: [ev('2026-09-06', 'IN', '10:00')], leave: [] });
  assert.equal(cells[0].status, 'P');
  assert.equal(totals.noCheckIn, 0);
});

test('approved leave planned for a day still to come is shown as V; other future days are blank', () => {
  const { cells, totals } = buildRow(
    [{ date: '2026-09-08', future: true }, { date: '2026-09-09', future: true }, { date: '2026-09-10', future: true }],
    { expected: new Set(), events: [], leave: [lv('2026-09-08', 1), lv('2026-09-09', 0.5)] },
  );
  assert.deepEqual(cells.map(c => c.status), ['V', null, null]);
  assert.equal(cells[1].halfLeave, true);
  assert.equal(totals.leaveDays, 1.5);
  assert.equal(totals.noCheckIn, 0);
});

test('a full-day leave with a check-in shows the check-in (they came in)', () => {
  const { cells, totals } = buildRow([{ date: '2026-09-01', future: false }], { expected: new Set(), events: [ev('2026-09-01', 'IN', '09:00')], leave: [lv('2026-09-01', 1)] });
  assert.equal(cells[0].status, 'P');
  assert.equal(totals.leaveDays, 1, 'the approved leave is still counted so it can be looked at');
});

// ── The Excel file ───────────────────────────────────────────────────────────
const register: AttendanceRegister = {
  month: '2026-09', from: '2026-09-01', to: '2026-09-30', truncated: false,
  days: ['2026-09-01', '2026-09-02', '2026-09-03'].map((date, i) => ({ date, day: i + 1, weekday: (2 + i) % 7, notice: null, future: false })),
  rows: [{
    employeeId: 1, employeeCode: 'T001', employeeName: 'Asha Rao', active: true, campusName: 'Main Campus',
    cells: [
      { status: 'P', inTime: '09:02', outTime: '16:05', lateMinutes: null, halfLeave: false },
      { status: 'L', inTime: '09:25', outTime: null, lateMinutes: 15, halfLeave: false },
      { status: 'V', inTime: null, outTime: null, lateMinutes: null, halfLeave: false },
    ],
    totals: { present: 2, late: 1, leaveDays: 1, noCheckIn: 0, missingCheckOut: 1 },
  }, {
    employeeId: 2, employeeCode: '=T002', employeeName: 'Bala Kumar', active: false, campusName: null,
    cells: [
      { status: 'N', inTime: null, outTime: null, lateMinutes: null, halfLeave: false },
      { status: 'O', inTime: null, outTime: null, lateMinutes: null, halfLeave: false },
      { status: null, inTime: null, outTime: null, lateMinutes: null, halfLeave: true },
    ],
    totals: { present: 0, late: 0, leaveDays: 0, noCheckIn: 1, missingCheckOut: 0 },
  }],
};

test('the register is one workbook: a month grid with totals, and a list with the times', () => {
  const buffer = tablesToXlsx([{ name: 'Register', table: registerGridTable(register) }, { name: 'Details', table: registerDetailTable(register) }]);
  const book = XLSX.read(buffer, { type: 'buffer' });
  assert.deepEqual(book.SheetNames, ['Register', 'Details']);

  const grid = XLSX.utils.sheet_to_json<unknown[]>(book.Sheets.Register, { header: 1, blankrows: true });
  assert.equal(grid[0][0], 'Attendance register, September 2026');
  assert.match(String(grid[1][0]), /not an absence/);
  const headingAt = grid.findIndex(r => r[0] === 'Employee code');
  assert.deepEqual(grid[headingAt].slice(3, 6), ['1 Tue', '2 Wed', '3 Thu']);
  assert.deepEqual(grid[headingAt + 1].slice(0, 9), ['T001', 'Asha Rao', 'Main Campus', 'P', 'L', 'V', 2, 1, 1]);
  assert.deepEqual(grid[headingAt + 1].slice(9), [0, 1], 'no check-in 0, missing check-out 1');
  assert.equal(grid[headingAt + 2][0], "'=T002", 'a code that looks like a formula is made harmless');
  assert.equal(grid[headingAt + 2][1], 'Bala Kumar (inactive)');
  assert.deepEqual(grid[headingAt + 2].slice(3, 6), ['N', 'O', ''], 'a future day with half-day leave is blank');
  const total = grid.find(r => String(r[0]).startsWith('Total (2 employees)'));
  assert.deepEqual(total?.slice(6), [2, 1, 1, 1, 1]);

  const details = XLSX.utils.sheet_to_json<unknown[]>(book.Sheets.Details, { header: 1, blankrows: true });
  const dAt = details.findIndex(r => r[0] === 'Employee code');
  const rows = details.slice(dAt + 1).filter(r => r.length > 0);
  assert.deepEqual(rows[0].slice(0, 7), ['T001', 'Asha Rao', '01 Sep 2026', 'Tue', 'On time', '09:02', '16:05']);
  assert.deepEqual(rows[1].slice(4, 8), ['Late', '09:25', '', 15]);
  assert.equal(rows[2][4], 'Leave');
  assert.equal(rows[3][4], 'No check-in');
  assert.equal(rows.length, 4, 'days off and days still to come are left out of the list');
});

test('a month is answered with a handful of queries, not one per day', async () => {
  const month = new FakeDb();
  await getMonthView(month, { month: '2026-09', today: '2026-09-30' });
  assert.equal(month.calls.length, 2, 'the calendar notes, and every day summary in one query');

  const register = new FakeDb();
  await getAttendanceRegister(register, { month: '2026-09', today: '2026-09-30', search: null });
  assert.ok(register.calls.length <= 4, `the register used ${register.calls.length} queries (notices, expected, check-ins, leave; the people list only when someone is found)`);

  const empty = new FakeDb();
  await getMonthView(empty, { month: '2026-10', today: '2026-09-30' });
  assert.equal(empty.calls.length, 0, 'a month that has not started asks nothing');
});
