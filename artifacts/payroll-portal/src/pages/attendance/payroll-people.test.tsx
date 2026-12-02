import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderToStaticMarkup } from 'react-dom/server';
import type { PayrollPeople, PayrollPerson } from './api';
import { addableCodes, bulkSummary, filterPeople, personLine, runLabel } from './payroll-people-helpers';
import { PayrollPicker, payrollPeopleKey } from './payroll-people';

(globalThis as { React?: typeof React }).React = React;

const person = (over: Partial<PayrollPerson>): PayrollPerson => ({
  employeeCode: 'S1', employeeName: 'Asha', designation: 'Teacher', branch: 'Main Campus', mobileNumber: '9849136605',
  alreadyAdded: false, suggestedCampusId: 1, ...over,
});

test('the payroll month reads naturally', () => {
  assert.equal(runLabel({ month: 11, year: 2026 }), 'November 2026');
  assert.equal(runLabel({ month: 1, year: 2027 }), 'January 2027');
  assert.equal(runLabel({ month: 13, year: 2026 }), '');
  assert.equal(runLabel(null), '');
});

test('search matches name or code, ignoring case', () => {
  const people = [person({}), person({ employeeCode: 'T9', employeeName: 'Zoya' })];
  assert.deepEqual(filterPeople(people, 'zoy').map(p => p.employeeCode), ['T9']);
  assert.deepEqual(filterPeople(people, 's1').map(p => p.employeeName), ['Asha']);
  assert.equal(filterPeople(people, '  ').length, 2, 'blank search keeps everyone');
  assert.equal(filterPeople(people, 'nobody').length, 0);
});

test('select all never includes people who are already added', () => {
  const people = [person({}), person({ employeeCode: 'S2', alreadyAdded: true }), person({ employeeCode: 'S3' })];
  assert.deepEqual(addableCodes(people), ['S1', 'S3']);
});

test('the line under a name shows code, designation and branch, skipping blanks', () => {
  assert.equal(personLine(person({})), 'S1 · Teacher · Main Campus');
  assert.equal(personLine(person({ designation: null, branch: null })), 'S1');
});

test('the result of adding several is a plain sentence', () => {
  assert.equal(bulkSummary({ added: 3, incomplete: [], failed: [] }), '3 added');
  assert.equal(bulkSummary({ added: 2, incomplete: [{ name: 'A', problems: ['x'] }], failed: [{ name: 'B', reason: 'y' }] }), '2 added · 1 added but need setup · 1 not added');
});

function render(data: PayrollPeople | undefined) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  if (data) client.setQueryData(payrollPeopleKey, data);
  return renderToStaticMarkup(
    <QueryClientProvider client={client}><PayrollPicker onPick={() => {}} onSeveral={() => {}} /></QueryClientProvider>,
  );
}

test('the picker lists people, greys out those already added, and offers adding several', () => {
  const html = render({
    run: { id: 1, month: 11, year: 2026 },
    people: [person({}), person({ employeeCode: 'S2', employeeName: 'Bala', alreadyAdded: true })],
  });
  assert.ok(html.includes('Pick from November 2026 payroll'));
  assert.ok(html.includes('Asha') && html.includes('Bala'));
  assert.equal((html.match(/Already added/g) ?? []).length, 1);
  assert.equal((html.match(/disabled=""/g) ?? []).length, 1, 'only the already-added person is disabled');
  assert.ok(html.includes('Add several at once'));
  assert.ok(html.includes('Search by name or code'));
});

test('with no payroll uploaded the picker says so and the form still works', () => {
  const html = render({ run: null, people: [] });
  assert.ok(html.includes('No payroll has been uploaded yet'));
  assert.ok(!html.includes('Add several at once'));
});

test('while loading, or if the list cannot be read, nothing blocks the form', () => {
  assert.ok(render(undefined).includes('Loading people from payroll'));
});
