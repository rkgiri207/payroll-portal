import assert from 'node:assert/strict';
import test from 'node:test';
import { daysText, removedDays, sameTimings, shiftStarted, startDateProblem } from './shiftChange';

const at = (workDate: string, h: number, m = 0) => ({ workDate, minuteOfDay: h * 60 + m });

test('a shift locks at its login time on its start date, and not before', () => {
  assert.equal(shiftStarted('2026-06-12', '09:00', at('2026-08-20', 10)), true, 'started long ago');
  assert.equal(shiftStarted('2026-09-01', '09:00', at('2026-08-20', 10)), false, 'starts next month');
  assert.equal(shiftStarted('2026-08-21', '09:00', at('2026-08-20', 23, 59)), false, 'starts tomorrow: still open tonight');
  assert.equal(shiftStarted('2026-08-20', '09:00', at('2026-08-20', 8, 59)), false, 'starts today: open until the login time');
  assert.equal(shiftStarted('2026-08-20', '09:00', at('2026-08-20', 9, 0)), true, 'locked from the login minute');
  assert.equal(shiftStarted('2026-08-20', '09:00:00', at('2026-08-20', 9, 1)), true, 'a database time with seconds works too');
});

test('a start date must not be in the past, and today only before the login time with nobody checked in', () => {
  const now = at('2026-08-20', 10);
  assert.match(startDateProblem('2026-08-19', '09:00', now, 0)!, /in the past/);
  assert.match(startDateProblem('2026-08-20', '09:00', now, 0)!, /already passed/);
  assert.equal(startDateProblem('2026-08-20', '12:00', now, 0), null);
  assert.match(startDateProblem('2026-08-20', '12:00', now, 3)!, /already checked in today/);
  assert.equal(startDateProblem('2026-08-21', '09:00', now, 5), null, 'tomorrow is fine whatever happened today');
  assert.equal(startDateProblem('2027-01-01', '09:00', now, 0), null);
});

test('dropped weekdays and unchanged shifts are recognised', () => {
  assert.deepEqual(removedDays([1, 2, 3, 4, 5, 6], [1, 2, 3, 4, 5]), [6]);
  assert.deepEqual(removedDays([1, 2], [1, 2, 3]), []);
  assert.equal(daysText([6, 1, 3]), 'Mon, Wed, Sat');
  const row = { loginTime: '09:00:00', logoutTime: '17:00:00', graceMinutes: 10, weekdays: [1, 2, 3, 4, 5, 6], effectiveFrom: '2026-06-12' };
  const same = { loginTime: '09:00', logoutTime: '17:00', graceMinutes: 10, weekdays: [6, 5, 4, 3, 2, 1], effectiveFrom: '2026-06-12' };
  assert.equal(sameTimings(row, same), true, 'order of days and the seconds do not matter');
  assert.equal(sameTimings(row, { ...same, graceMinutes: 15 }), false);
  assert.equal(sameTimings(row, { ...same, effectiveFrom: '2026-07-01' }), false);
  assert.equal(sameTimings(row, { ...same, weekdays: [1, 2, 3] }), false);
});
