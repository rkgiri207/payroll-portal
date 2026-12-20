import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluatePermission, type PermissionContext } from './permissionEvaluate';

const shift = { id: 1, loginTime: '09:00', logoutTime: '16:00', graceMinutes: 10, weekdays: [1, 2, 3, 4, 5], effectiveFrom: '2026-01-01' };
const ctx = (over: Partial<PermissionContext> = {}): PermissionContext => ({
  inAcademicYear: true, assignments: [{ campusId: 1, kind: 'PRIMARY', mode: 'REPLACE', startDate: '2026-01-01', endDate: null }],
  shiftsByCampus: { 1: [shift] }, holidays: [], reportsDuringVacations: false, onLeave: false, existing: [], monthCount: 0, maxMinutes: 120, maxPerMonth: null, ...over,
});
const input = { date: '2026-12-14', startTime: '10:00', endTime: '11:00', today: '2026-12-20', nowMinutes: 600 };

test('an employee cannot ask for a permission on a past day, but entering it for them is allowed', () => {
  assert.equal(evaluatePermission(ctx(), { ...input, byAdmin: false }).ok, false);
  const entered = evaluatePermission(ctx(), { ...input, byAdmin: true });
  assert.equal(entered.ok, true);
});

test('entering a permission for someone still follows the working-hours and length rules', () => {
  const outside = evaluatePermission(ctx(), { ...input, startTime: '07:00', endTime: '08:00', byAdmin: true });
  assert.equal(outside.ok, false);
  const tooLong = evaluatePermission(ctx({ maxMinutes: 60 }), { ...input, startTime: '10:00', endTime: '12:00', byAdmin: true });
  assert.equal(tooLong.ok, false);
});
