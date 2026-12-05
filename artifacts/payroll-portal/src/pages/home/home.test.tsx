import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup as render } from 'react-dom/server';
import { Router } from 'wouter';
import { csvCell, toCsv } from '../../lib/csv';
import { matchPages } from '../../components/command-palette';
import { PageHeader } from '../../components/page-header';
import type { Dashboard, EmployeeRow, FeedEvent, UnmarkedEmployee } from '../attendance/api';
import { chipMatches, needsAttention } from '../attendance/employees-tab';
import { stepsDone } from '../payroll-calc/sheet-progress';
import { AttentionStrip, CampusRow } from '../dashboard';
import { attentionItems, campusPeople, greeting, payrollStepIndex } from './home-helpers';

(globalThis as { React?: typeof React }).React = React;
const renderToStaticMarkup = (node: React.ReactElement): string => render(<Router ssrPath="/">{node}</Router>);

const ev = (over: Partial<FeedEvent>): FeedEvent => ({
  id: 'e', eventType: 'IN', serverTs: '2026-12-05T03:20:00Z', punctuality: 'ON_TIME', lateMinutes: null, reviewStatus: 'APPROVED', gpsResult: null, gpsDistanceM: null,
  hasSelfie: false, source: 'WHATSAPP', employeeId: 1, employeeCode: 'T1', employeeName: 'Test Person', campusName: 'Main', directorAlert: null, ...over,
});

test('the attention list shows only what is waiting, and leaves out what a person cannot see', () => {
  const all = attentionItems({ pendingLeave: 3, pendingPermission: 1, pendingReview: 2, failedReplies: 2, bankMissing: 4, draftOpen: true });
  assert.deepEqual(all.map(i => i.key), ['leave', 'permission', 'review', 'replies', 'bank', 'draft']);
  assert.equal(all.find(i => i.key === 'replies')?.tone, 'hot');
  assert.deepEqual(attentionItems({ pendingLeave: 0, pendingPermission: 0, bankMissing: null, draftOpen: null }), []);
  assert.equal(attentionItems({ pendingLeave: 1 })[0]!.label, 'Leave request to approve');
});

test('the home strip says so when nothing is waiting', () => {
  assert.match(renderToStaticMarkup(<AttentionStrip items={[]} />), /Nothing is waiting/);
  assert.match(renderToStaticMarkup(<AttentionStrip items={attentionItems({ pendingLeave: 2 })} />), /Leave requests to approve/);
});

test('late people and people not yet in are listed per campus, first check-in only', () => {
  const feed = [
    ev({ id: '1', employeeId: 1, employeeName: 'Late One', punctuality: 'LATE', lateMinutes: 17 }),
    ev({ id: '2', employeeId: 1, employeeName: 'Late One', serverTs: '2026-12-05T09:00:00Z', punctuality: 'ON_TIME' }),
    ev({ id: '3', employeeId: 2, employeeName: 'On Time', punctuality: 'ON_TIME' }),
    ev({ id: '4', employeeId: 3, employeeName: 'Other Campus', campusName: 'Second', punctuality: 'LATE', lateMinutes: 5 }),
    ev({ id: '5', employeeId: 4, employeeName: 'Went Out', eventType: 'OUT', punctuality: 'LATE' }),
  ];
  const unmarked: UnmarkedEmployee[] = [{ employeeId: 9, employeeCode: 'T9', employeeName: 'Not In', campusName: 'Main' }, { employeeId: 8, employeeCode: 'T8', employeeName: 'Elsewhere', campusName: 'Second' }];
  const main = campusPeople('Main', feed, unmarked);
  assert.deepEqual(main.late.map(p => p.name), ['Late One']);
  assert.deepEqual(main.unmarked.map(p => p.name), ['Not In']);
  assert.deepEqual(campusPeople('Second', feed, unmarked).late.map(p => p.name), ['Other Campus']);
});

test('a campus row opens to show its late and unmarked people', () => {
  const campus = { campusId: 1, campusName: 'Main', expected: 30, present: 28, late: 1, unmarked: 1, onLeave: 0 };
  const dash = { feed: [ev({ punctuality: 'LATE', lateMinutes: 12, employeeName: 'Late One' })], campuses: [campus] } as unknown as Dashboard;
  const unmarked: UnmarkedEmployee[] = [{ employeeId: 9, employeeCode: 'T9', employeeName: 'Not In', campusName: 'Main' }];
  const closed = renderToStaticMarkup(<CampusRow campus={campus} dash={dash} unmarked={unmarked} />);
  assert.match(closed, /28 of 30 in/);
  assert.doesNotMatch(closed, /Late One/);
  const open = renderToStaticMarkup(<CampusRow campus={campus} dash={dash} unmarked={unmarked} startOpen />);
  assert.match(open, /Late One/);
  assert.match(open, /12 min late/);
  assert.match(open, /Not In/);
});

test('greeting and the payroll step', () => {
  assert.equal(greeting(9), 'Good morning'); assert.equal(greeting(14), 'Good afternoon'); assert.equal(greeting(19), 'Good evening');
  assert.equal(payrollStepIndex(null, false), 0);
  assert.equal(payrollStepIndex(null, true), 1);
  assert.equal(payrollStepIndex({ status: 'DRAFT' }, true), 2);
  assert.equal(payrollStepIndex({ status: 'FINALISED' }, true), 5);
  assert.equal(stepsDone('DRAFT'), 2); assert.equal(stepsDone('FINALISED'), 5);
});

test('the employee chips find the people who need attention', () => {
  const base: EmployeeRow = { id: 1, employeeCode: 'T1', employeeName: 'Test', designation: null, branch: null, status: 'ACTIVE', mobileNumber: null, joiningDate: '2024-06-01', whatsapp: '919000000001',
    attendanceApplicable: true, reportsDuringVacations: false, hasRegistration: true, primaryCampusId: 1, primaryCampusName: 'Main', activeTemporary: 0, salarySet: true, bankSet: true };
  assert.equal(needsAttention(base), false);
  assert.equal(chipMatches('BANK', { ...base, bankSet: false }), true);
  assert.equal(chipMatches('BANK', { ...base, bankSet: undefined }), false);
  assert.equal(chipMatches('WHATSAPP', { ...base, whatsapp: null }), true);
  assert.equal(chipMatches('LEAVING', { ...base, lastWorkingDay: '2026-12-20' }), true);
  assert.equal(chipMatches('ATTENTION', { ...base, status: 'INACTIVE', whatsapp: null }), false);
  assert.equal(chipMatches('ALL', base), true);
});

test('search finds pages by every word typed', () => {
  const pages = [{ href: '/payroll-calc', label: 'Payroll Calculator', group: 'Payroll' }, { href: '/attendance/messages', label: 'WhatsApp Messages', group: 'Attendance' }];
  assert.deepEqual(matchPages(pages, 'calc').map(p => p.href), ['/payroll-calc']);
  assert.deepEqual(matchPages(pages, 'att mess').map(p => p.href), ['/attendance/messages']);
  assert.equal(matchPages(pages, '').length, 2);
  assert.equal(matchPages(pages, 'zzz').length, 0);
});

test('CSV cells are quoted and guarded against formulas', () => {
  assert.equal(csvCell('a,b'), '"a,b"');
  assert.equal(csvCell('say "hi"'), '"say ""hi"""');
  assert.equal(csvCell('=SUM(A1)'), "'=SUM(A1)");
  assert.equal(csvCell(null), '');
  assert.equal(toCsv(['A', 'B'], [[1, 'x,y']]), 'A,B\r\n1,"x,y"\r\n');
});

test('the shared page header shows the trail, title, help and actions', () => {
  const html = renderToStaticMarkup(<PageHeader title="Employees" subtitle="Everyone in one list" trail={[{ label: 'Payroll' }, { label: 'Employees' }]} actions={<button>Add</button>} />);
  assert.match(html, /Employees/); assert.match(html, /Everyone in one list/); assert.match(html, /Payroll/); assert.match(html, /Add/);
});
