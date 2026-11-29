import assert from 'node:assert/strict';
import test from 'node:test';
import { queryString } from './report-api';
import { daysBetween, defaultYearId, leaveRangeText, previousMonth, rangeProblem, rowsText, thisMonthRange } from './report-helpers';

test('filters become a query string, leaving out the empty ones', () => {
  assert.equal(queryString({}), '');
  assert.equal(queryString({ yearId: 1, typeId: null, search: '' }), '?yearId=1');
  assert.equal(queryString({ from: '2026-12-01', to: '2026-12-31', pending: true, search: 'a b&c' }), '?from=2026-12-01&to=2026-12-31&pending=1&search=a%20b%26c');
  assert.equal(queryString({ pending: false, month: '2026-12' }), '?month=2026-12', 'an unticked box is left out');
});

test('date ranges are checked before anything is asked of the server', () => {
  assert.equal(rangeProblem('2026-12-01', '2026-12-31'), null);
  assert.equal(rangeProblem('2026-12-01', '2026-12-01'), null, 'one day is fine');
  assert.match(rangeProblem('', '2026-12-31') ?? '', /both dates/);
  assert.match(rangeProblem('2026-12-31', '2026-12-01') ?? '', /before the first/);
  assert.match(rangeProblem('2025-01-01', '2026-12-31') ?? '', /at most 366 days/);
  assert.equal(rangeProblem('2026-01-01', '2026-12-31'), null, 'exactly a year is fine');
  assert.equal(daysBetween('2026-12-01', '2026-12-31'), 31);
  assert.equal(daysBetween('2028-02-01', '2028-02-29'), 29);
});

test('sensible starting choices', () => {
  assert.equal(previousMonth('2026-12-15'), '2026-11');
  assert.equal(previousMonth('2027-01-03'), '2026-12', 'across the year end');
  assert.deepEqual(thisMonthRange('2026-12-15'), { from: '2026-12-01', to: '2026-12-31' });
  assert.deepEqual(thisMonthRange('2028-02-10'), { from: '2028-02-01', to: '2028-02-29' });
  const years = [{ id: 1, startDate: '2025-06-12', endDate: '2026-04-23' }, { id: 2, startDate: '2026-06-12', endDate: '2027-04-23' }];
  assert.equal(defaultYearId(years, '2026-12-01'), 2, 'the year running today');
  assert.equal(defaultYearId(years, '2026-05-15'), 1, 'between years, the first listed');
  assert.equal(defaultYearId([], '2026-12-01'), null);
});

test('wording', () => {
  assert.equal(leaveRangeText('2026-12-09', '2026-12-09'), '09 Dec');
  assert.equal(leaveRangeText('2026-12-09', '2026-12-10'), '09 Dec to 10 Dec');
  assert.equal(rowsText(1), '1 row');
  assert.equal(rowsText(12), '12 rows');
});

import { cellText, cellTitle } from './report-helpers';

test('a box shows its letter, a dot for a day off, and a half mark for half-day leave', () => {
  const c = { status: null, inTime: null, outTime: null, lateMinutes: null, halfLeave: false } as const;
  assert.equal(cellText({ ...c, status: 'P' }), 'P');
  assert.equal(cellText({ ...c, status: 'L' }), 'L');
  assert.equal(cellText({ ...c, status: 'O' }), '\u00b7');
  assert.equal(cellText({ ...c, status: 'P', halfLeave: true }), 'P\u00bd');
  assert.equal(cellText(c), '');
  const day = { date: '2026-09-02', day: 2, weekday: 3, notice: null, future: false };
  assert.equal(cellTitle({ ...c, status: 'L', inTime: '09:25', lateMinutes: 15 }, day), 'Wed 02: Checked in late, 15 minutes late, in 09:25, no check-out');
  assert.equal(cellTitle({ ...c, status: 'N' }, day), 'Wed 02: Expected, no check-in');
  assert.equal(cellTitle(c, { ...day, future: true }), 'Wed 02: still to come');
});
