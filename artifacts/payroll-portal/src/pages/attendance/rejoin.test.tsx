import React from 'react';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';
import { serviceEndDate, serviceEndsThisMonth } from '@/lib/service-end';
import { RejoinList, rejoinItems } from './rejoin-dialog';

(globalThis as { React?: typeof React }).React = React;

test('service ends on the coming 30 April, never before 2027', () => {
  assert.equal(serviceEndDate('2026-12-08', '2024-06-10'), '2027-04-30');
  assert.equal(serviceEndDate('2026-03-01', null), '2027-04-30');
  assert.equal(serviceEndDate('2027-04-30', '2024-06-10'), '2027-04-30');
  assert.equal(serviceEndDate('2027-06-12', '2027-06-12'), '2028-04-30');
  assert.equal(serviceEndDate('2027-04-10', '2027-06-14'), '2028-04-30');
  assert.ok(serviceEndsThisMonth('2027-04-01') && !serviceEndsThisMonth('2026-04-10') && !serviceEndsThisMonth('2027-05-01'));
});

test('nobody is ticked to begin with, and each person can have their own date', () => {
  const candidates = [{ employeeId: 1, employeeCode: 'E101', employeeName: 'Sample Teacher', joinedOn: '2024-06-10', endedOn: '2027-04-30', monthlyGross: 15000 }];
  const html = renderToStaticMarkup(<RejoinList candidates={candidates} picked={new Set()} own={{}} common="2027-06-12" onPick={() => {}} onPickAll={() => {}} onDate={() => {}} />);
  assert.ok(html.includes('Sample Teacher') && html.includes('30 Apr 2027') && html.includes('15,000'));
  assert.ok(!html.includes('aria-checked="true"'));
  assert.deepEqual(rejoinItems(new Set([1, 2]), { 2: '2027-07-01' }, '2027-06-12'), [{ employeeId: 1, date: '2027-06-12' }, { employeeId: 2, date: '2027-07-01' }]);
});
