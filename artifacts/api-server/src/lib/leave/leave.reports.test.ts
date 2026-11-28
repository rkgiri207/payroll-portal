import assert from 'node:assert/strict';
import test from 'node:test';
import * as XLSX from 'xlsx';
import { assertPlaceholdersMatch, FakeDb } from '../attendance/testSupport';
import { isMonth, onLeaveParams } from './reportParams';
import { dateText, fileSafe, monthlyTable, monthText, onLeaveTable, registerTable, safeText, tableToXlsx } from './reportExcel';
import { getMonthly, getOnLeave, getRegister, monthBounds, searchPattern, type MonthlyReport, type OnLeaveReport, type RegisterReport } from './reportStore';

/** Run a function; only a placeholder mismatch counts as a failure (other errors come from the empty fake data). */
async function mustNotMismatch(name: string, fn: (db: FakeDb) => Promise<unknown>): Promise<void> {
  const db = new FakeDb();
  try { await fn(db); } catch (error) {
    if (error instanceof Error && /SQL placeholder mismatch/.test(error.message)) assert.fail(`${name}: ${error.message}`);
  }
  assert.ok(db.calls.length > 0, `${name} ran no query`);
}

test('the report queries use matching placeholders', async () => {
  assert.doesNotThrow(() => assertPlaceholdersMatch('select $1', ['a']));
  await mustNotMismatch('getRegister (all)', db => getRegister(db, { yearId: 1, typeId: null, search: null }));
  await mustNotMismatch('getRegister (type + search)', db => getRegister(db, { yearId: 1, typeId: 2, search: 'asha_%' }));
  await mustNotMismatch('getMonthly', db => getMonthly(db, { month: '2026-12', today: '2026-12-15', search: null }));
  await mustNotMismatch('getMonthly (search)', db => getMonthly(db, { month: '2026-12', today: '2026-12-15', search: 'T00' }));
  await mustNotMismatch('getOnLeave (approved)', db => getOnLeave(db, { from: '2026-12-01', to: '2026-12-31', includePending: false, search: null }));
  await mustNotMismatch('getOnLeave (pending too)', db => getOnLeave(db, { from: '2026-12-01', to: '2026-12-31', includePending: true, search: 'bala' }));
});

test('a search becomes a safe pattern', () => {
  assert.equal(searchPattern(null), null);
  assert.equal(searchPattern('   '), null);
  assert.equal(searchPattern(' asha '), '%asha%');
  assert.equal(searchPattern('50%_x'), '%50\\%\\_x%', 'wildcards typed by a person are literal');
  assert.equal(searchPattern('a'.repeat(100))?.length, 62, 'limited to 60 characters');
});

test('month bounds, including a leap February', () => {
  assert.deepEqual(monthBounds('2026-12'), { from: '2026-12-01', to: '2026-12-31' });
  assert.deepEqual(monthBounds('2026-02'), { from: '2026-02-01', to: '2026-02-28' });
  assert.deepEqual(monthBounds('2028-02'), { from: '2028-02-01', to: '2028-02-29' });
  assert.deepEqual(monthBounds('2026-04'), { from: '2026-04-01', to: '2026-04-30' });
});

test('report inputs are checked', () => {
  assert.equal(isMonth('2026-12'), true);
  assert.equal(isMonth('2026-13'), false);
  assert.equal(isMonth('2026-1'), false);
  assert.equal(isMonth(undefined), false);
  const ok = onLeaveParams({ from: '2026-12-01', to: '2026-12-31', pending: '1', search: ' Bala ' });
  assert.ok(ok.ok && ok.value.includePending && ok.value.search === 'Bala');
  assert.ok(onLeaveParams({ from: '2026-12-01', to: '2026-12-31' }).ok);
  assert.ok(!onLeaveParams({ from: '2026-12-01' }).ok);
  assert.ok(!onLeaveParams({ from: '2026-12-31', to: '2026-12-01' }).ok, 'the end before the start');
  assert.ok(!onLeaveParams({ from: '2026-02-30', to: '2026-03-01' }).ok, 'not a real date');
  assert.ok(!onLeaveParams({ from: '2025-01-01', to: '2026-12-31' }).ok, 'more than a year');
  assert.ok(onLeaveParams({ from: '2026-01-01', to: '2026-12-31' }).ok, 'exactly a year is fine');
});

const register: RegisterReport = {
  year: { id: 1, label: '2026-27', startDate: '2026-06-12', endDate: '2027-04-23' },
  rows: [
    { employeeId: 1, employeeCode: 'T001', employeeName: 'Asha Rao', active: true, campusName: 'Main Campus', leaveTypeId: 1, leaveType: 'Casual Leave',
      opening: 4, credited: 6.25, adjustments: 0, taken: 3.5, lop: 0.5, encashed: 0, lapsed: 4.5, carriedOut: 2.25, closing: 0 },
    { employeeId: 2, employeeCode: 'T002', employeeName: '=cmd|\' /C calc\'!A0', active: false, campusName: null, leaveTypeId: 1, leaveType: 'Casual Leave',
      opening: 0, credited: 1.25, adjustments: -0.25, taken: 0, lop: 0, encashed: 0, lapsed: 0, carriedOut: 0, closing: 1 },
  ],
  totals: [{ leaveType: 'Casual Leave', employees: 2, opening: 4, credited: 7.5, adjustments: -0.25, taken: 3.5, lop: 0.5, encashed: 0, lapsed: 4.5, carriedOut: 2.25, closing: 1 }],
  truncated: false,
};

function sheetRows(buffer: Buffer): { rows: unknown[][]; sheet: XLSX.WorkSheet; names: string[] } {
  const book = XLSX.read(buffer, { type: 'buffer' });
  const sheet = book.Sheets[book.SheetNames[0]];
  return { rows: XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, blankrows: true }), sheet, names: book.SheetNames };
}

test('the register opens as a real Excel file with the headings, rows and totals', () => {
  const { rows, names } = sheetRows(tableToXlsx(registerTable(register), 'Leave register'));
  assert.deepEqual(names, ['Leave register']);
  assert.equal(rows[0][0], 'Leave register 2026-27');
  assert.match(String(rows[1][0]), /Academic year 2026-27: 12 Jun 2026 to 23 Apr 2027/);
  const headingAt = rows.findIndex(r => r[0] === 'Employee code');
  assert.ok(headingAt >= 2);
  assert.equal(rows[headingAt].length, 13);
  assert.deepEqual(rows[headingAt + 1].slice(0, 4), ['T001', 'Asha Rao', 'Main Campus', 'Casual Leave']);
  assert.deepEqual(rows[headingAt + 1].slice(4), [4, 6.25, 0, 3.5, 0.5, 0, 4.5, 2.25, 0], 'numbers stay numbers');
  assert.equal(rows[headingAt + 2][1], "'=cmd|' /C calc'!A0 (inactive)".replace("' /C", "' /C"), 'a name that looks like a formula is made harmless');
  const total = rows.find(r => String(r[0]).startsWith('Total (2 employees)'));
  assert.ok(total && total[3] === 'Casual Leave' && total[12] === 1);
});

test('closing equals opening + credited + adjustments - taken - encashed - lapsed - carried out, on every row', () => {
  for (const r of register.rows) {
    const calc = Math.round((r.opening + r.credited + r.adjustments - r.taken - r.encashed - r.lapsed - r.carriedOut) * 100) / 100;
    assert.equal(calc, r.closing, r.employeeCode);
  }
});

test('days are formatted with two decimals and counts with none', () => {
  const sheet = XLSX.read(tableToXlsx(monthlyTable(monthly), 'Monthly summary'), { type: 'buffer', cellStyles: true }).Sheets['Monthly summary'];
  const rows = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, blankrows: true });
  const headingAt = rows.findIndex(r => r[0] === 'Employee code');
  const r = headingAt + 1;
  assert.equal(sheet[XLSX.utils.encode_cell({ r, c: 3 })].z, '0', 'days checked in');
  assert.equal(sheet[XLSX.utils.encode_cell({ r, c: 6 })].z, '0.00', 'leave days');
});

const monthly: MonthlyReport = {
  month: '2026-12', from: '2026-12-01', to: '2026-12-31', truncated: false,
  rows: [
    { employeeId: 1, employeeCode: 'T001', employeeName: 'Asha Rao', active: true, campusName: 'Main Campus', daysCheckedIn: 22, lateDays: 3, missingCheckOut: 1, leaveDays: 2.5, unpaidLeaveDays: 0, permissions: 1 },
    { employeeId: 2, employeeCode: 'T002', employeeName: 'Bala Kumar', active: true, campusName: 'Main Campus', daysCheckedIn: 20, lateDays: 0, missingCheckOut: 0, leaveDays: 1, unpaidLeaveDays: 1, permissions: 0 },
  ],
};

test('the monthly summary says plainly that no check-in is not an absence, and totals the columns', () => {
  const { rows } = sheetRows(tableToXlsx(monthlyTable(monthly), 'Monthly summary'));
  assert.equal(rows[0][0], 'Leave and attendance summary, December 2026');
  assert.match(String(rows[1][0]), /not an absence/);
  const total = rows.find(r => String(r[0]).startsWith('Total (2 employees)'));
  assert.deepEqual(total?.slice(3), [42, 3, 1, 3.5, 1, 1]);
});

test('the on-leave report lists each leave once, with the days that fall in the period', () => {
  const report: OnLeaveReport = {
    from: '2026-12-01', to: '2026-12-31', includePending: true, truncated: false,
    rows: [
      { employeeId: 1, employeeCode: 'T001', employeeName: 'Asha Rao', campusName: 'Main Campus', leaveType: 'Casual Leave', status: 'APPROVED', dayMode: 'FULL', startDate: '2026-11-30', endDate: '2026-12-02', totalDays: 3, daysInRange: 2 },
      { employeeId: 2, employeeCode: 'T002', employeeName: 'Bala Kumar', campusName: 'Main Campus', leaveType: 'Sick Leave', status: 'PENDING', dayMode: 'FIRST_HALF', startDate: '2026-12-09', endDate: '2026-12-09', totalDays: 0.5, daysInRange: 0.5 },
    ],
  };
  const { rows } = sheetRows(tableToXlsx(onLeaveTable(report), 'On leave'));
  assert.equal(rows[0][0], 'Leave from 01 Dec 2026 to 31 Dec 2026');
  assert.equal(rows[1][0], 'Approved and pending requests.');
  const headingAt = rows.findIndex(r => r[0] === 'Employee code');
  assert.deepEqual(rows[headingAt + 1].slice(4), ['Approved', 'Full day', '30 Nov 2026', '02 Dec 2026', 2, 3]);
  assert.deepEqual(rows[headingAt + 2].slice(4), ['Pending', 'First half', '09 Dec 2026', '09 Dec 2026', 0.5, 0.5]);
  const total = rows.find(r => String(r[0]).startsWith('Total (2 leaves)'));
  assert.equal(total?.[8], 2.5);
});

test('text helpers', () => {
  assert.equal(safeText('=1+1'), "'=1+1");
  assert.equal(safeText('+91 98491'), "'+91 98491");
  assert.equal(safeText('-5'), "'-5");
  assert.equal(safeText('@SUM(A1)'), "'@SUM(A1)");
  assert.equal(safeText('Asha Rao'), 'Asha Rao');
  assert.equal(dateText('2026-03-02'), '02 Mar 2026');
  assert.equal(monthText('2026-09'), 'September 2026');
  assert.equal(fileSafe('leave-register-2026-27'), 'leave-register-2026-27');
  assert.equal(fileSafe('../../etc/passwd "x"'), 'etc-passwd-x');
});
