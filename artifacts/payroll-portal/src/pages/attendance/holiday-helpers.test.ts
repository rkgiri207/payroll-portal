import assert from 'node:assert/strict';
import test from 'node:test';
import {
  filterHolidays, filtersActive, formatRange, mismatchSummary, monthName, NO_FILTERS, totalWorkingDays, touchesMonth, weekdayRange, yearMonths,
} from './holiday-helpers';

test('dates show on the same calendar day in any time zone', () => {
  assert.equal(formatRange('2026-10-02', '2026-10-02'), '02 Oct 2026');
  assert.equal(formatRange('2026-10-12', '2026-10-21'), '12 Oct 2026 to 21 Oct 2026');
  assert.equal(weekdayRange('2026-10-02', '2026-10-02'), 'Fri');
  assert.equal(weekdayRange('2026-10-12', '2026-10-14'), 'Mon to Wed');
  assert.equal(monthName('2027-01'), 'January 2027');
});

test('mismatch summary names only the months that differ', () => {
  const months = [
    { month: '2026-06', workingDays: 14, printed: 14, matches: true },
    { month: '2026-07', workingDays: 25, printed: 26, matches: false },
    { month: '2026-08', workingDays: 22, printed: null, matches: null },
  ];
  assert.deepEqual(mismatchSummary(months), ['July 2026: 25 working days here, 26 on the official calendar']);
  assert.equal(totalWorkingDays(months), 61);
  assert.deepEqual(mismatchSummary([]), []);
});

const entry = (name: string, kind: string, status: string, startDate: string, endDate = startDate) => ({ name, kind, status, startDate, endDate });
const dates = [
  entry('Moharram', 'HOLIDAY', 'DRAFT', '2026-06-26'),
  entry('Second Saturday', 'WEEKLY_OFF', 'CONFIRMED', '2026-07-11'),
  entry('Dasara Holidays', 'VACATION', 'CONFIRMED', '2026-10-12', '2026-10-21'),
  entry('Diwali', 'HOLIDAY', 'CONFIRMED', '2026-11-08'),
];

test('the month list covers the academic year in order, even across new year', () => {
  const months = yearMonths('2026-06-01', '2027-05-31');
  assert.equal(months.length, 12);
  assert.equal(months[0], '2026-06');
  assert.equal(months[7], '2027-01');
  assert.equal(months[11], '2027-05');
  assert.deepEqual(yearMonths('2026-06-15', '2026-08-02'), ['2026-06', '2026-07', '2026-08']);
});

test('filters by month (a long vacation matches every month it touches), type, status and name', () => {
  assert.equal(filterHolidays(dates, NO_FILTERS).length, 4);
  assert.deepEqual(filterHolidays(dates, { ...NO_FILTERS, month: '2026-07' }).map(d => d.name), ['Second Saturday']);
  assert.deepEqual(filterHolidays(dates, { ...NO_FILTERS, month: '2026-10' }).map(d => d.name), ['Dasara Holidays']);
  assert.equal(touchesMonth(entry('X', 'HOLIDAY', 'DRAFT', '2026-12-28', '2027-01-03'), '2027-01'), true);
  assert.equal(touchesMonth(entry('X', 'HOLIDAY', 'DRAFT', '2026-12-28', '2027-01-03'), '2027-02'), false);
  assert.deepEqual(filterHolidays(dates, { ...NO_FILTERS, kind: 'HOLIDAY' }).map(d => d.name), ['Moharram', 'Diwali']);
  assert.deepEqual(filterHolidays(dates, { ...NO_FILTERS, status: 'DRAFT' }).map(d => d.name), ['Moharram']);
  assert.deepEqual(filterHolidays(dates, { ...NO_FILTERS, search: '  dasara ' }).map(d => d.name), ['Dasara Holidays']);
  assert.deepEqual(filterHolidays(dates, { month: '2026-11', kind: 'HOLIDAY', status: 'CONFIRMED', search: 'di' }).map(d => d.name), ['Diwali']);
  assert.equal(filterHolidays(dates, { ...NO_FILTERS, month: '2026-08' }).length, 0);
  assert.equal(filtersActive(NO_FILTERS), false);
  assert.equal(filtersActive({ ...NO_FILTERS, search: ' ' }), false);
  assert.equal(filtersActive({ ...NO_FILTERS, month: '2026-07' }), true);
});
