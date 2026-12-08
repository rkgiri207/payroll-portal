import React from 'react';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';
import { DeclareDayFields, declareBody, emptyDeclareForm } from './declare-day-dialog';

(globalThis as { React?: typeof React }).React = React;

const campuses = [{ id: 1, name: 'Campus A' }, { id: 2, name: 'Campus B' }];
const render = (patch = {}) => renderToStaticMarkup(
  <DeclareDayFields form={{ ...emptyDeclareForm(), ...patch }} campuses={campuses} recipients={12} onChange={() => {}} />,
);

test('the declare form offers the campuses and does not notify unless ticked', () => {
  const html = render();
  assert.ok(html.includes('All campuses') && html.includes('Campus A only') && html.includes('Campus B only'));
  assert.ok(html.includes('Notify staff on WhatsApp (12 staff)') && html.includes('aria-checked="false"'));
  assert.ok(html.includes('Compensating working day'));
  assert.ok(!render({ kind: 'SPECIAL_WORKING_DAY' }).includes('Compensating working day'));
});

test('what is sent: a campus number or all, and no compensating date on a working day', () => {
  const form = { ...emptyDeclareForm(), date: '2026-12-10', reason: '  Cyclone ', compensationDate: '2027-01-09' };
  assert.deepEqual(declareBody(form), { kind: 'HOLIDAY', date: '2026-12-10', campusId: null, reason: 'Cyclone', compensationDate: '2027-01-09', notify: false });
  assert.deepEqual(declareBody({ ...form, kind: 'SPECIAL_WORKING_DAY', campusId: '2' }).compensationDate, null);
  assert.equal(declareBody({ ...form, campusId: '2' }).campusId, 2);
});
