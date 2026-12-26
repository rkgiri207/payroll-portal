import assert from 'node:assert/strict';
import test from 'node:test';
import { halfDayBody, halfDayDefaults, nextDay, startsText } from './half-day-helpers';

test('the half day starts from the shift in use: same login and grace, logout halfway (to the nearest 5 minutes)', () => {
  assert.deepEqual(halfDayDefaults({ loginTime: '09:00', logoutTime: '16:00', graceMinutes: 10 }), { loginTime: '09:00', logoutTime: '12:30', graceMinutes: '10' });
  assert.deepEqual(halfDayDefaults({ loginTime: '08:45', logoutTime: '16:15', graceMinutes: 5 }), { loginTime: '08:45', logoutTime: '12:30', graceMinutes: '5' });
  assert.deepEqual(halfDayDefaults(null), { loginTime: '09:00', logoutTime: '12:30', graceMinutes: '10' }, 'with no shift to copy, sensible times');
});

test('the dates: the day after, across month and year ends', () => {
  assert.equal(nextDay('2026-12-20'), '2026-12-21');
  assert.equal(nextDay('2026-12-31'), '2027-01-01');
  assert.equal(nextDay('2028-02-28'), '2028-02-29');
});

test('the request sends the chosen campuses, and a missing last date means the same day', () => {
  const form = { campusIds: [1, 3], startDate: '2026-12-18', endDate: '', loginTime: '09:00', logoutTime: '12:30', graceMinutes: '10' };
  assert.deepEqual(halfDayBody(form), { campusIds: [1, 3], startDate: '2026-12-18', endDate: '2026-12-18', loginTime: '09:00', logoutTime: '12:30', graceMinutes: '10' });
});

test('the shifts list shows the dates of a half-day entry, and only the start of a normal shift', () => {
  assert.equal(startsText({ effectiveFrom: '2026-12-18', endDate: '2026-12-18', halfDay: true }), '2026-12-18');
  assert.equal(startsText({ effectiveFrom: '2026-12-18', endDate: '2026-12-21', halfDay: true }), '2026-12-18 to 2026-12-21');
  assert.equal(startsText({ effectiveFrom: '2026-06-12', endDate: '2026-12-17', halfDay: false }), '2026-06-12');
});
