import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Shift, ShiftChangePreview } from './api';
import { ChangeReview } from './shift-edit';
import { bodyOf, defaultStart, formOf, modeTitle, nextDay, sameForm, saveState } from './shift-edit-helpers';

(globalThis as { React?: typeof React }).React = React;

const shift: Shift = { id: 7, campusId: 1, loginTime: '09:00', logoutTime: '17:00', graceMinutes: 10, weekdays: [1, 2, 3, 4, 5, 6], effectiveFrom: '2026-06-12' };
const preview = (over: Partial<ShiftChangePreview> = {}): ShiftChangePreview => ({
  mode: 'NEW_VERSION', lock: { locked: true, reason: 'x' }, blockers: [], warnings: [],
  impact: { employees: 3, checkIns30d: 5, lateNow: 3, lateAfter: 0, newlyLatePeople: 0 }, ...over,
});

test('the next day is worked out without the time zone getting in the way', () => {
  assert.equal(nextDay('2026-08-20'), '2026-08-21');
  assert.equal(nextDay('2026-08-31'), '2026-09-01');
  assert.equal(nextDay('2026-12-31'), '2027-01-01');
  assert.equal(nextDay('2028-02-28'), '2028-02-29');
});

test('the start date offered: tomorrow for a started shift, its own date for one that has not started', () => {
  assert.equal(defaultStart({ locked: true, reason: null }, shift, '2026-08-20'), '2026-08-21');
  assert.equal(defaultStart({ locked: false, reason: null }, { ...shift, effectiveFrom: '2026-09-01' }, '2026-08-20'), '2026-09-01');
  assert.equal(defaultStart({ locked: false, reason: null }, { ...shift, effectiveFrom: '2026-08-01' }, '2026-08-20'), '2026-08-20', 'never a date in the past');
  assert.equal(defaultStart(undefined, shift, '2026-08-20'), '2026-08-21', 'unknown lock is treated as started, the safe choice');
});

test('the form starts from the shift and sends exactly what the server expects', () => {
  const form = formOf(shift, { locked: true, reason: null }, '2026-08-20');
  assert.deepEqual(form, { loginTime: '09:00', logoutTime: '17:00', grace: '10', days: [1, 2, 3, 4, 5, 6], from: '2026-08-21' });
  assert.deepEqual(bodyOf(form), { loginTime: '09:00', logoutTime: '17:00', graceMinutes: '10', weekdays: [1, 2, 3, 4, 5, 6], effectiveFrom: '2026-08-21' });
  assert.equal(sameForm(form, { ...form, days: [6, 5, 4, 3, 2, 1] }), true);
  assert.equal(sameForm(form, { ...form, loginTime: '09:30' }), false);
  assert.equal(sameForm(form, { ...form, from: '2026-08-22' }), false);
});

test('Save is available only after a review with no problems, and warnings are acknowledged', () => {
  assert.equal(saveState(null, true).canSave, false);
  assert.equal(saveState(preview({ blockers: ['A start date in the past'] }), true).canSave, false, 'a blocker cannot be acknowledged away');
  assert.equal(saveState(preview({ warnings: ['3 people'] }), false).canSave, false);
  assert.match(saveState(preview({ warnings: ['3 people'] }), false).reason!, /Tick the box/);
  assert.equal(saveState(preview({ warnings: ['3 people'] }), true).canSave, true);
  assert.equal(saveState(preview(), false).canSave, true, 'nothing to warn about, nothing to tick');
});

test('the dialog title says whether it is a direct edit or a change from a date', () => {
  assert.equal(modeTitle('EDIT', undefined), 'Edit this shift');
  assert.equal(modeTitle('NEW_VERSION', undefined), 'Change this shift from a date');
  assert.equal(modeTitle(null, { locked: true, reason: null }), 'Change this shift from a date');
  assert.equal(modeTitle(null, { locked: false, reason: null }), 'Edit this shift');
});

test('the review lists blockers in red and warnings with a box to confirm them', () => {
  const html = renderToStaticMarkup(<ChangeReview preview={preview({ blockers: ['The start date is in the past.'], warnings: ['3 people will follow the new times.'] })} acknowledged={false} onAcknowledge={() => {}} />);
  assert.ok(html.includes('cannot be saved yet') && html.includes('The start date is in the past.'));
  assert.ok(html.includes('3 people will follow the new times.'));
  assert.ok(!html.includes('I have read these'), 'no confirm box while something blocks the change');

  const warned = renderToStaticMarkup(<ChangeReview preview={preview({ warnings: ['3 people will follow the new times.'] })} acknowledged onAcknowledge={() => {}} />);
  assert.ok(warned.includes('I have read these and want to go ahead') && warned.includes('checked'));
  assert.ok(!warned.includes('cannot be saved'));

  const clean = renderToStaticMarkup(<ChangeReview preview={preview()} acknowledged={false} onAcknowledge={() => {}} />);
  assert.ok(clean.includes('No problems found'));
});
