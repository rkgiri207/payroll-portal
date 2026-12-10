import assert from 'node:assert/strict';
import test from 'node:test';
import { buildPlan, onePerDay, skipReason, validateBulk, type GridRow, type PlanContext } from './bulkPresent';

const row = (over: Partial<GridRow> = {}): GridRow => ({
  d: '2026-12-02', wd: 3, employee_id: 1, employee_name: 'Sample', employee_code: 'S001', campus_id: 1,
  working: true, approved_leave: false, pending_leave: false, has_event: false, holiday: null, ...over,
});
const shift = { id: 1, loginTime: '09:00:00', logoutTime: '17:00:00', graceMinutes: 10, weekdays: [1, 2, 3, 4, 5, 6], effectiveFrom: '2024-01-01' };
const ctx = (over: Partial<PlanContext> = {}): PlanContext => ({
  mode: 'SHIFT', today: '2026-12-09', nowMinute: 600, shiftsFor: () => [shift], yearOf: () => 'IN', ...over,
});

test('the request is checked before anything runs', () => {
  const ok = validateBulk({ scope: { kind: 'EMPLOYEE', employeeId: 7 }, from: '2026-12-01', to: '2026-12-08', mode: 'SHIFT', reason: '  Phone   app was down ' });
  assert.ok(ok.ok && ok.value.reason === 'Phone app was down');
  for (const bad of [
    { scope: { kind: 'EMPLOYEE' } }, { scope: { kind: 'CAMPUS' } }, { scope: {} }, { scope: { kind: 'ALL' }, from: '2026-12-09', to: '2026-12-01' },
    { scope: { kind: 'ALL' }, from: '2026-12-01', to: '2026-12-02', mode: 'X' }, { scope: { kind: 'ALL' }, from: '2026-12-01', to: '2026-12-02', mode: 'SHIFT', reason: 'no' },
  ]) assert.equal(validateBulk({ from: '2026-12-01', to: '2026-12-02', mode: 'SHIFT', reason: 'valid reason', ...bad }).ok, false);
  assert.ok(validateBulk({ scope: { kind: 'ALL' }, from: '2026-12-01', to: '2026-12-02', mode: 'IN_ONLY', reason: 'valid reason' }).ok);
});

test('a day is skipped for a record, leave, or a day off, and nothing else', () => {
  assert.equal(skipReason(row()), null);
  assert.match(skipReason(row({ has_event: true }))!, /check-in/);
  assert.equal(skipReason(row({ approved_leave: true })), 'Approved leave');
  assert.match(skipReason(row({ pending_leave: true }))!, /waiting for a decision/);
  assert.equal(skipReason(row({ working: false, holiday: 'Winter break' })), 'Holiday or weekly off: Winter break');
  assert.match(skipReason(row({ working: false }))!, /Weekly off/);
  assert.equal(skipReason(row({ working: false, has_event: true })), 'Already has a check-in or check-out');
});

test('marked days take the shift times, or the login time only', () => {
  const [day] = buildPlan([row()], ctx());
  assert.deepEqual([day.action, day.inTime, day.outTime], ['MARK', '09:00', '17:00']);
  const [inOnly] = buildPlan([row()], ctx({ mode: 'IN_ONLY' }));
  assert.deepEqual([inOnly.inTime, inOnly.outTime], ['09:00', null]);
});

test('no shift, outside the year, or a time still to come means skipped', () => {
  assert.equal(buildPlan([row()], ctx({ shiftsFor: () => [] }))[0].reason, 'No shift timings for this day');
  assert.equal(buildPlan([row()], ctx({ yearOf: () => 'BLOCKED' }))[0].reason, 'Outside every academic year');
  assert.equal(buildPlan([row({ d: '2026-12-09', wd: 3 })], ctx())[0].reason, 'That time has not come yet today');
  assert.equal(buildPlan([row({ d: '2026-12-09', wd: 3 })], ctx({ mode: 'IN_ONLY' }))[0].action, 'MARK');
  assert.equal(buildPlan([row()], ctx({ yearOf: () => 'OUTSIDE' }))[0].outsideYear, true);
});

test('a person with two campuses on a day is planned once, at the one where they work', () => {
  const rows = onePerDay([row({ campus_id: 1, working: false }), row({ campus_id: 2, working: true }), row({ d: '2026-12-03' })]);
  assert.equal(rows.length, 2);
  assert.equal(rows.find(r => r.d === '2026-12-02')!.campus_id, 2);
});
