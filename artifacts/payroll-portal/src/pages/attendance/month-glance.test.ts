import assert from 'node:assert/strict';
import test from 'node:test';
import type { MonthDay } from './api';
import { canGoForward, dayCell, monthTotals, stepDate } from './month-glance';

const day = (over: Partial<MonthDay> = {}): MonthDay => ({ date: '2026-03-02', weekday: 1, expected: 50, present: 45, late: 2, unmarked: 5, onLeave: 1, notice: null, ...over });

test('a day shows its check-in rate and a tone, or Off when nobody was expected', () => {
  assert.deepEqual(dayCell(day()), { off: false, rate: 90, tone: 'good' });
  assert.equal(dayCell(day({ present: 44 })).tone, 'warn');
  assert.equal(dayCell(day({ present: 30 })).tone, 'warn');
  assert.equal(dayCell(day({ present: 29 })).tone, 'bad');
  assert.deepEqual(dayCell(day({ expected: 0, present: 0, onLeave: 0 })), { off: true, rate: null, tone: 'neutral' });
  assert.equal(dayCell(day({ expected: 0, present: 0, onLeave: 3 })).off, false, 'everyone on leave is not a day off');
  assert.equal(dayCell(day({ expected: 10, present: 14 })).rate, 100, 'never over 100');
});

test('month totals count only days someone was expected', () => {
  const t = monthTotals([
    day({ date: '2026-03-01', expected: 0, present: 0, late: 0, unmarked: 0, onLeave: 0 }),
    day({ date: '2026-03-02', expected: 50, present: 48, late: 3, unmarked: 2, onLeave: 1 }),
    day({ date: '2026-03-03', expected: 50, present: 35, late: 1, unmarked: 15, onLeave: 0 }),
  ]);
  assert.deepEqual(t, { workingDays: 2, averageRate: 83, lateArrivals: 4, leaveDays: 1, noCheckIn: 17 });
  assert.equal(monthTotals([]).averageRate, null);
  assert.equal(monthTotals([day({ expected: 0, present: 0 })]).workingDays, 0);
});

test('you can go to the next month only up to the current one', () => {
  assert.equal(canGoForward('2026-02', '2026-03-18'), true);
  assert.equal(canGoForward('2026-03', '2026-03-18'), false);
  assert.equal(canGoForward('2026-12', '2027-01-05'), true, 'across the year end');
  assert.equal(canGoForward('2027-01', '2027-01-05'), false);
});

test('stepping a day moves across month and year ends', () => {
  assert.equal(stepDate('2026-03-01', -1), '2026-02-28');
  assert.equal(stepDate('2028-03-01', -1), '2028-02-29');
  assert.equal(stepDate('2026-12-31', 1), '2027-01-01');
  assert.equal(stepDate('2026-03-18', 0), '2026-03-18');
});
