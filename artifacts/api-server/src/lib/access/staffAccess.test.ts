import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normaliseAccess, staffMayCall, type StaffState } from './staffAccess';
import { passwordProblem, temporaryPassword } from './userStore';

const state = (access: Record<string, string>, mustChangePassword = false): StaffState => ({ access: normaliseAccess(access), mustChangePassword });
const office = state({ attendanceDashboard: 'VIEW', reports: 'VIEW' });

test('office staff can read the attendance dashboard and download reports, and nothing else', () => {
  for (const path of ['/attendance/admin/dashboard', '/attendance/admin/dashboard/month', '/attendance/admin/unmarked',
    '/attendance/admin/leave/reports/monthly', '/attendance/admin/leave/reports/attendance-register/download', '/attendance/admin/me', '/company-settings']) {
    assert.ok(staffMayCall(office, 'GET', path), path);
  }
  for (const path of ['/employees', '/employees/1', '/payroll-runs', '/payroll-runs/1', '/payroll-calc/drafts', '/payroll-calc/bank', '/audit-logs', '/dashboard/stats',
    '/users', '/attendance/admin/employees', '/attendance/admin/settings', '/attendance/admin/events/abc/selfie-url', '/attendance/admin/employees/1/profile',
    '/attendance/admin/leave/requests', '/storage/objects/payslips/a.pdf', '/storage/objects/payroll-files/a.xlsx',
    '/storage/objects/company-assets/../payslips/a.pdf', '/storage/objects/company-assets/%2e%2e/payslips/a.pdf']) {
    assert.ok(!staffMayCall(office, 'GET', path), path);
  }
  assert.ok(staffMayCall(office, 'GET', '/storage/objects/company-assets/logos/school.png'));
});

test('view means no changes at all', () => {
  const changes = [['PATCH', '/attendance/admin/events/abc/review'], ['PATCH', '/attendance/admin/exceptions/abc'],
    ['POST', '/attendance/admin/employees/1/attendance'], ['POST', '/attendance/admin/dashboard/tick'], ['POST', '/attendance/admin/leave/calendar/declare-day'],
    ['PATCH', '/company-settings'], ['POST', '/payroll/import'], ['POST', '/users'], ['DELETE', '/payroll-runs/1/records/2']];
  for (const [method, path] of changes) assert.ok(!staffMayCall(office, method!, path!), method + ' ' + path);
});

test('each module opens only its own pages, and a temporary password opens nothing', () => {
  const reportsOnly = state({ reports: 'VIEW' });
  assert.ok(!staffMayCall(reportsOnly, 'GET', '/attendance/admin/dashboard'));
  assert.ok(staffMayCall(reportsOnly, 'GET', '/attendance/admin/leave/reports/register'));
  assert.ok(!staffMayCall(state({}), 'GET', '/attendance/admin/leave/reports/register'));
  const fresh = state({ reports: 'VIEW' }, true);
  assert.ok(!staffMayCall(fresh, 'GET', '/attendance/admin/leave/reports/register'));
  assert.ok(staffMayCall(fresh, 'POST', '/auth/change-password') && staffMayCall(fresh, 'GET', '/auth/access') && staffMayCall(fresh, 'POST', '/auth/logout'));
  assert.deepEqual(normaliseAccess({ reports: 'EDIT', payroll: 'VIEW' }), { attendanceDashboard: 'NONE', reports: 'NONE' });
});

test('temporary passwords differ, and new passwords need length, letters and numbers', () => {
  assert.equal(temporaryPassword().length, 12);
  assert.notEqual(temporaryPassword(), temporaryPassword());
  assert.ok(passwordProblem('short1'));
  assert.ok(passwordProblem('onlyletterslong'));
  assert.equal(passwordProblem('longenough123'), null);
});
