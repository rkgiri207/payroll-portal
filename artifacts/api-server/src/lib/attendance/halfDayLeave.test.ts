import assert from 'node:assert/strict';
import test from 'node:test';
import type { Queryable } from './db';
import { morningLeaveNotDue, onAfternoonLeave, recheckMorningLeaveLates } from './halfDayLeave';

const at = (h: number, m = 0) => h * 60 + m;

/** The database stands in: one expected person (7) on morning half-day leave at Main Campus, shift 09:15 to 16:15 with 10 minutes grace. */
const db = (afternoon: string | null, people = 1): Queryable => ({
  async query(sql: string) {
    if (/from employee_campus_assignments/.test(sql)) {
      return { rows: Array.from({ length: people }, (_, i) => ({ employee_id: 7 + i, campus_id: 1, campus_name: 'Main Campus', afternoon })), rowCount: people };
    }
    if (/from campus_shifts/.test(sql)) {
      return { rows: [{ id: 1, login_time: '09:15:00', logout_time: '16:15:00', grace_minutes: 10, weekdays: [1, 2, 3, 4, 5, 6], effective_from: '2026-01-01', end_date: null }], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  },
} as unknown as Queryable);

const WEDNESDAY = 3;

test('before the afternoon starts, a person on morning half-day leave is not "not marked yet"', async () => {
  const early = await morningLeaveNotDue(db('13:00:00'), '2026-12-16', WEDNESDAY, at(10, 30));
  assert.deepEqual(early, [{ employeeId: 7, campusName: 'Main Campus' }]);
  assert.equal((await morningLeaveNotDue(db('13:00:00'), '2026-12-16', WEDNESDAY, at(13, 10))).length, 1, 'still inside the grace');
});

test('once the afternoon start plus grace has passed, they count as not marked', async () => {
  assert.deepEqual(await morningLeaveNotDue(db('13:00:00'), '2026-12-16', WEDNESDAY, at(13, 11)), []);
});

test('with no afternoon time set, the middle of the shift (12:45) is used', async () => {
  assert.equal((await morningLeaveNotDue(db(null), '2026-12-16', WEDNESDAY, at(12, 54))).length, 1);
  assert.equal((await morningLeaveNotDue(db(null), '2026-12-16', WEDNESDAY, at(12, 56))).length, 0);
});

test('on any other day nobody is excused', async () => {
  assert.deepEqual(await morningLeaveNotDue(db('13:00:00'), '2026-12-10', WEDNESDAY, null), []);
});

test('afternoon half-day leave is recognised, and no leave is not', async () => {
  const yes = { async query() { return { rows: [{ '?column?': 1 }], rowCount: 1 }; } } as unknown as Queryable;
  const no = { async query() { return { rows: [], rowCount: 0 }; } } as unknown as Queryable;
  assert.equal(await onAfternoonLeave(yes, 7, '2026-12-16'), true);
  assert.equal(await onAfternoonLeave(no, 7, '2026-12-16'), false);
});

test('late marks of people on morning half-day leave are judged again, one call each', async () => {
  const q = { async query() { return { rows: [{ employee_id: 7, work_date: '2026-12-16' }, { employee_id: 9, work_date: '2026-12-15' }], rowCount: 2 }; } } as unknown as Queryable;
  const seen: string[] = [];
  const n = await recheckMorningLeaveLates(q, '2026-12-15', '2026-12-16', async (id, date) => { seen.push(`${id}@${date}`); });
  assert.equal(n, 2);
  assert.deepEqual(seen, ['7@2026-12-16', '9@2026-12-15']);
});

test('the leave calendar asks the database for the day mode and hands it on', async () => {
  const { leaveCalendar } = await import('../leave/leaveDashboard');
  let asked = '';
  const q = { async query(sql: string) {
    asked = sql;
    return { rows: [{ leave_date: '2026-12-18', id: 1, employee_code: 'A1', employee_name: 'Asha K', leave_type: 'Earned Leave', fraction: 0.5, day_mode: 'SECOND_HALF', start_date: '2026-12-18', end_date: '2026-12-18' }], rowCount: 1 };
  } } as unknown as Queryable;
  const items = await leaveCalendar(q, '2026-12-01', '2026-12-31');
  assert.match(asked, /r\.day_mode/);
  assert.equal(items[0]!.dayMode, 'SECOND_HALF');
});
