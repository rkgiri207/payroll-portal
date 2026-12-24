import { test } from 'node:test';
import assert from 'node:assert/strict';
import { permittedStart } from './permissionLate';

const at = (h: number, m = 0) => h * 60 + m;

test('a permission covering the start of the shift moves the start; others do nothing', () => {
  assert.equal(permittedStart(at(9), []), at(9));
  assert.equal(permittedStart(at(9), [{ start: at(9), end: at(10) }]), at(10));
  assert.equal(permittedStart(at(9), [{ start: at(8, 30), end: at(9, 30) }]), at(9, 30));
  assert.equal(permittedStart(at(9), [{ start: at(14), end: at(15) }]), at(9));
  assert.equal(permittedStart(at(9), [{ start: at(9, 5), end: at(10) }]), at(9), 'it must cover the start itself');
  assert.equal(permittedStart(at(9), [{ start: at(9, 30), end: at(10) }, { start: at(9), end: at(9, 30) }]), at(10), 'back to back');
  assert.equal(permittedStart(at(9), [{ start: at(9, 5), end: at(9, 35) }], 5), at(9, 35), 'a permission starting inside the grace covers the start');
  assert.equal(permittedStart(at(9), [{ start: at(9, 6), end: at(9, 35) }], 5), at(9), 'but not one that starts after the grace');
});

import { judgeWithPermission, shiftMiddle } from './permissionLate';
import type { Queryable } from './db';
import type { ShiftRow } from './shift';

const shift: ShiftRow = { id: 1, loginTime: '09:15', logoutTime: '16:15', graceMinutes: 10, weekdays: [1, 2, 3, 4, 5, 6], effectiveFrom: '2026-01-01' };
/** The database stands in: no permissions, and approved morning half-day leave only when `leave` is given (its campus afternoon time or null). */
const db = (leave: { afternoon: string | null } | null): Queryable => ({
  async query(sql: string) {
    if (/from permission_requests/.test(sql)) return { rows: [], rowCount: 0 };
    if (/from leave_request_days/.test(sql)) return { rows: leave ? [{ afternoon: leave.afternoon }] : [], rowCount: leave ? 1 : 0 };
    return { rows: [], rowCount: 0 };
  },
} as unknown as Queryable);

test('the middle of a 09:15 to 16:15 shift is 12:45', () => {
  assert.equal(shiftMiddle(at(9, 15), at(16, 15)), at(12, 45));
});

test('on morning half-day leave, the campus afternoon time is the start; the usual grace follows it', async () => {
  const onLeave = db({ afternoon: '13:00:00' });
  assert.deepEqual(await judgeWithPermission(onLeave, 7, '2026-12-16', shift, at(13, 10)), { punctuality: 'ON_TIME', lateMinutes: null });
  assert.deepEqual(await judgeWithPermission(onLeave, 7, '2026-12-16', shift, at(13, 38)), { punctuality: 'LATE', lateMinutes: 28 });
});

test('with no afternoon time set, the middle of the shift is the start', async () => {
  const onLeave = db({ afternoon: null });
  assert.deepEqual(await judgeWithPermission(onLeave, 7, '2026-12-16', shift, at(12, 50)), { punctuality: 'ON_TIME', lateMinutes: null });
  assert.deepEqual(await judgeWithPermission(onLeave, 7, '2026-12-16', shift, at(13, 38)), { punctuality: 'LATE', lateMinutes: 43 });
});

test('without morning leave, a 1:38 PM check-in is late from the normal start, as before', async () => {
  const result = await judgeWithPermission(db(null), 7, '2026-12-16', shift, at(13, 38));
  assert.deepEqual(result, { punctuality: 'LATE', lateMinutes: 253 });
});

test('someone who arrives on time in the morning is never made late by the leave rule', async () => {
  assert.deepEqual(await judgeWithPermission(db({ afternoon: '13:00:00' }), 7, '2026-12-16', shift, at(9, 20)), { punctuality: 'ON_TIME', lateMinutes: null });
});

/** The database stands in with one approved permission and no leave. */
const withPermission = (start: string, end: string): Queryable => ({
  async query(sql: string) {
    if (/from permission_requests/.test(sql)) return { rows: [{ start_time: start, end_time: end }], rowCount: 1 };
    return { rows: [], rowCount: 0 };
  },
} as unknown as Queryable);

test('after a permission no grace is added: only the permission is allowed for', async () => {
  const nine: ShiftRow = { ...shift, loginTime: '09:00', graceMinutes: 5 };
  const p = withPermission('09:05:00', '09:35:00');
  assert.deepEqual(await judgeWithPermission(p, 7, '2026-12-16', nine, at(9, 35)), { punctuality: 'ON_TIME', lateMinutes: null });
  assert.deepEqual(await judgeWithPermission(p, 7, '2026-12-16', nine, at(9, 36)), { punctuality: 'LATE', lateMinutes: 1 });
  assert.deepEqual(await judgeWithPermission(p, 7, '2026-12-16', nine, at(9, 40)), { punctuality: 'LATE', lateMinutes: 5 });
});
