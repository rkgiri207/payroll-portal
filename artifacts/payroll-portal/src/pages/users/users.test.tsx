import React from 'react';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';
import { staffPages } from '@/lib/access';
import { AccessChoices, LoginsTable, type StaffLogin } from './index';

(globalThis as { React?: typeof React }).React = React;

const login = (over: Partial<StaffLogin> = {}): StaffLogin => ({
  id: 5, name: 'Office Sample', email: 'office@example.test', isActive: true, mustChangePassword: false,
  access: { attendanceDashboard: 'VIEW', reports: 'VIEW' }, lastLoginAt: null, ...over,
});
const none = () => {};

test('each module has a No access and a View choice', () => {
  const html = renderToStaticMarkup(<AccessChoices value={{ attendanceDashboard: 'VIEW', reports: 'NONE' }} onChange={none} />);
  assert.equal((html.match(/type="radio"/g) ?? []).length, 4);
  assert.ok(html.includes('Attendance dashboard') && html.includes('Attendance and leave reports'));
});

test('the list offers access, password reset and revoke or restore', () => {
  const html = renderToStaticMarkup(<LoginsTable users={[login(), login({ id: 6, isActive: false })]} onAccess={none} onReset={none} onActive={none} />);
  assert.ok(html.includes('Reset password') && html.includes('Revoke') && html.includes('Restore') && html.includes('Revoked'));
  assert.ok(renderToStaticMarkup(<LoginsTable users={[]} onAccess={none} onReset={none} onActive={none} />).includes('No staff logins yet'));
});

test('a staff menu holds only the pages given', () => {
  assert.deepEqual(staffPages({ attendanceDashboard: 'NONE', reports: 'VIEW' }).map(p => p.href), ['/leave/reports']);
  assert.deepEqual(staffPages(null), []);
});
