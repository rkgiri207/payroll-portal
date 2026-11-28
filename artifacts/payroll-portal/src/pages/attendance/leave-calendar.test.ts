import assert from 'node:assert/strict';
import test from 'node:test';
import type { CalendarLeave } from './api';
import { distinctPeople, monthGrid, monthLabel, peopleByDate, rangeText, shiftMonth, upcomingLeaves, windowMonths } from './leave-calendar';

const item = (date: string, employeeId: number, name: string, startDate = date, endDate = date, halfDay = false, leaveType = 'Casual Leave'): CalendarLeave =>
  ({ date, employeeId, employeeCode: `T${employeeId}`, employeeName: name, leaveType, halfDay, startDate, endDate });

test('months move across a year end and are named in words', () => {
  assert.equal(shiftMonth('2026-12', 1), '2027-01');
  assert.equal(shiftMonth('2026-01', -1), '2025-12');
  assert.equal(shiftMonth('2026-03', 0), '2026-03');
  assert.equal(monthLabel('2026-12'), 'December 2026');
  assert.deepEqual(windowMonths('2026-12-01', '2027-01-31'), ['2026-12', '2027-01']);
  assert.deepEqual(windowMonths('2026-03-01', '2026-04-30'), ['2026-03', '2026-04']);
});

test('the month grid starts on Sunday and every week has seven cells', () => {
  const march = monthGrid('2026-03');                       // 1 March 2026 is a Sunday
  assert.equal(march[0][0], '2026-03-01');
  assert.ok(march.every(w => w.length === 7));
  assert.equal(march.flat().filter(Boolean).length, 31);
  const feb = monthGrid('2026-02');                         // 1 February 2026 is a Sunday, 28 days: exactly four weeks
  assert.equal(feb.length, 4);
  const dec = monthGrid('2026-12');                         // 1 December 2026 is a Tuesday
  assert.deepEqual(dec[0].slice(0, 3), [null, null, '2026-12-01']);
  assert.equal(dec.flat().filter(Boolean).length, 31);
  assert.equal(monthGrid('2028-02').flat().filter(Boolean).length, 29, 'leap year');
  assert.equal(dec[dec.length - 1].at(-1), null);
});

test('people are grouped by date, and one person is counted once a day', () => {
  const items = [item('2026-03-02', 1, 'A'), item('2026-03-02', 2, 'B'), item('2026-03-02', 2, 'B', '2026-03-02', '2026-03-02', true), item('2026-03-03', 1, 'A')];
  const byDate = peopleByDate(items);
  assert.equal(byDate.get('2026-03-02')?.length, 3);
  assert.equal(distinctPeople(byDate.get('2026-03-02')), 2);
  assert.equal(distinctPeople(byDate.get('2026-03-09')), 0);
});

test('upcoming leaves: one row per leave, dated as a range, soonest first, nothing from today or before', () => {
  const items = [
    item('2026-03-02', 1, 'Bala', '2026-03-02', '2026-03-03'), item('2026-03-03', 1, 'Bala', '2026-03-02', '2026-03-03'),
    item('2026-03-02', 2, 'Chitra'),
    item('2026-03-09', 4, 'Gita', '2026-03-09', '2026-03-10'), item('2026-03-10', 4, 'Gita', '2026-03-09', '2026-03-10'),
    item('2026-03-05', 3, 'Esha', '2026-03-05', '2026-03-06'), item('2026-03-06', 3, 'Esha', '2026-03-05', '2026-03-06'),
    item('2026-03-05', 5, 'Farid'),
    item('2026-04-08', 3, 'Esha'),
  ];
  const list = upcomingLeaves(items, '2026-03-02');
  assert.deepEqual(list.map(l => [l.employeeName, l.startDate, l.endDate, l.nextDate]), [
    ['Bala', '2026-03-02', '2026-03-03', '2026-03-03'],
    ['Esha', '2026-03-05', '2026-03-06', '2026-03-05'],
    ['Farid', '2026-03-05', '2026-03-05', '2026-03-05'],
    ['Gita', '2026-03-09', '2026-03-10', '2026-03-09'],
    ['Esha', '2026-04-08', '2026-04-08', '2026-04-08'],
  ]);
  assert.ok(!list.some(l => l.employeeName === 'Chitra'), 'leave that is only today is not upcoming');
  assert.equal(upcomingLeaves([], '2026-03-02').length, 0);
});

test('dates in a range read naturally', () => {
  assert.equal(rangeText('2026-03-09', '2026-03-09'), '09 Mar');
  assert.equal(rangeText('2026-03-09', '2026-03-10'), '09 Mar to 10 Mar');
  assert.equal(rangeText('2026-12-30', '2027-01-02'), '30 Dec to 02 Jan');
});
