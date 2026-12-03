import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderToStaticMarkup } from 'react-dom/server';
import { shiftStatuses, type AssignPreview, type EmployeeShifts, type Shift, type ShiftGroup } from './api';
import { EmployeeShiftSection, GroupBar } from './shift-groups-ui';
import { assignBody, assignCampus, assignSaveState, defaultAssignDates, groupLine } from './shift-groups-helpers';
import { keys } from './use-attendance';

(globalThis as { React?: typeof React }).React = React;

const group = (over: Partial<ShiftGroup> = {}): ShiftGroup => ({ id: 1, campusId: 1, name: 'Morning A', isDefault: true, shiftCount: 1, employees: 3, ...over });

test('a group says how many people follow it and whether it can be used', () => {
  assert.equal(groupLine({ employees: 3, shiftCount: 1 }), '3 people, 1 shift');
  assert.equal(groupLine({ employees: 1, shiftCount: 2 }), '1 person, 2 shifts');
  assert.equal(groupLine({ employees: 0, shiftCount: 0 }), '0 people, no shift yet');
});

test('people can be assigned together only from one campus, and only with a campus', () => {
  const e = (name: string, campus: number | null) => ({ employeeName: name, primaryCampusId: campus, primaryCampusName: campus ? `Campus ${campus}` : null });
  assert.deepEqual(assignCampus([e('A', 1), e('B', 1)]), { campusId: 1, problem: null });
  assert.match(assignCampus([e('A', 1), e('B', 2)]).problem!, /different campuses/);
  assert.match(assignCampus([e('A', 1), e('Bala', null)]).problem!, /Bala has no main campus/);
  assert.match(assignCampus([]).problem!, /at least one/);
  assert.equal(assignCampus([e('A', 1), e('B', 2)]).campusId, null);
});

test('the dates start tomorrow, a temporary swap lasts a week, and only a swap sends an end date', () => {
  assert.deepEqual(defaultAssignDates('2026-08-20'), { startDate: '2026-08-21', endDate: '2026-08-27' });
  assert.deepEqual(defaultAssignDates('2026-12-28'), { startDate: '2026-12-29', endDate: '2027-01-04' });
  const form = { groupId: '7', temporary: false, startDate: '2026-09-01', endDate: '2026-09-07' };
  assert.deepEqual(assignBody(form, [1, 2]), { groupId: 7, employeeIds: [1, 2], startDate: '2026-09-01', endDate: null });
  assert.deepEqual(assignBody({ ...form, temporary: true }, [1]), { groupId: 7, employeeIds: [1], startDate: '2026-09-01', endDate: '2026-09-07' });
});

test('Save needs a review with no problems, and warnings acknowledged', () => {
  const p = (over: Partial<AssignPreview> = {}): AssignPreview => ({ kind: 'PERMANENT', group: { id: 1, name: 'B', campusName: 'Main' }, blockers: [], warnings: [], willChange: [], skipped: [], ...over });
  assert.equal(assignSaveState(null, true).canSave, false);
  assert.equal(assignSaveState(p({ blockers: ['x'] }), true).canSave, false);
  assert.equal(assignSaveState(p({ warnings: ['w'] }), false).canSave, false);
  assert.equal(assignSaveState(p({ warnings: ['w'] }), true).canSave, true);
  assert.equal(assignSaveState(p(), false).canSave, true);
});

test('an older shift that a later one replaces on every day is history', () => {
  const s = (id: number, from: string, days: number[], end: string | null = null): Shift => ({ id, campusId: 1, loginTime: '09:00', logoutTime: '17:00', graceMinutes: 10, weekdays: days, effectiveFrom: from, endDate: end });
  const statuses = shiftStatuses([s(1, '2026-01-01', [1, 2, 3, 4, 5, 6], '2026-08-31'), s(2, '2026-09-01', [1, 2, 3, 4, 5]), s(3, '2026-06-01', [1, 2, 3, 4, 5, 6])], '2026-08-20');
  assert.deepEqual(statuses, { 1: 'PAST', 2: 'UPCOMING', 3: 'CURRENT' });
});

test('a shift whose end date has passed shows as history, one that ends later does not', () => {
  const s = (id: number, end: string | null): Shift => ({ id, campusId: 1, loginTime: '09:00', logoutTime: '17:00', graceMinutes: 10, weekdays: [1, 2, 3, 4, 5, 6], effectiveFrom: '2026-01-01', endDate: end });
  assert.equal(shiftStatuses([s(1, '2026-08-19')], '2026-08-20')[1], 'PAST');
  assert.equal(shiftStatuses([s(1, '2026-08-20')], '2026-08-20')[1], 'CURRENT', 'its last day is today, so it still applies');
  assert.equal(shiftStatuses([s(1, null)], '2026-08-20')[1], 'CURRENT');
});

function render(el: React.ReactElement, setup?: (c: QueryClient) => void): string {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  setup?.(client);
  return renderToStaticMarkup(<QueryClientProvider client={client}>{el}</QueryClientProvider>);
}

test('the group bar shows every timetable with its numbers, and the Director\'s actions', () => {
  const groups = [group(), group({ id: 2, name: 'Morning B', isDefault: false, employees: 2, shiftCount: 0 })];
  const director = render(<GroupBar campusId={1} groups={groups} selectedId={2} onSelect={() => {}} isDirector onChanged={() => {}} />);
  assert.ok(director.includes('Morning A') && director.includes('Default') && director.includes('3 people, 1 shift'));
  assert.ok(director.includes('Morning B') && director.includes('2 people, no shift yet'));
  assert.ok(director.includes('New shift group') && director.includes('Rename') && director.includes('Delete this group'), 'a non-default group can be renamed or deleted');
  const onDefault = render(<GroupBar campusId={1} groups={groups} selectedId={1} onSelect={() => {}} isDirector onChanged={() => {}} />);
  assert.ok(onDefault.includes('Rename') && !onDefault.includes('Delete this group'), 'the default group cannot be deleted');
  const viewer = render(<GroupBar campusId={1} groups={groups} selectedId={1} onSelect={() => {}} isDirector={false} onChanged={() => {}} />);
  assert.ok(viewer.includes('Morning B') && !viewer.includes('New shift group') && !viewer.includes('Rename'), 'others only look');
  assert.ok(director.includes('aria-pressed="true"'), 'the chosen timetable is marked');
});

test('a person\'s shift section shows what they follow, temporary swaps, and planned changes that can be removed', () => {
  const data: EmployeeShifts = {
    current: { groupId: 2, groupName: 'Morning B', temporary: true },
    assignments: [
      { id: 1, groupId: 2, groupName: 'Morning B', campusName: 'Main', kind: 'TEMPORARY', startDate: '2026-09-14', endDate: '2026-09-18', upcoming: false },
      { id: 2, groupId: 1, groupName: 'Morning A', campusName: 'Main', kind: 'PERMANENT', startDate: '2026-11-01', endDate: null, upcoming: true },
    ],
  };
  const html = render(<EmployeeShiftSection employeeId={9} isDirector />, c => c.setQueryData(keys.employeeShifts(9), data));
  assert.ok(html.includes('Follows') && html.includes('Morning B') && html.includes('Temporary swap'));
  assert.ok(html.includes('From 2026-09-14 to 2026-09-18') && html.includes('From 2026-11-01 (not started)'));
  assert.equal((html.match(/aria-label="Remove the change/g) ?? []).length, 1, 'only the change that has not started can be removed');
  const viewer = render(<EmployeeShiftSection employeeId={9} isDirector={false} />, c => c.setQueryData(keys.employeeShifts(9), data));
  assert.ok(!viewer.includes('aria-label="Remove the change'));
  const none = render(<EmployeeShiftSection employeeId={10} isDirector />, c => c.setQueryData(keys.employeeShifts(10), { current: null, assignments: [] }));
  assert.ok(none.includes('no timetable'));
});
