import assert from 'node:assert/strict';
import test from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { byPerson, dayLabel, entryText, markButtonText, type PlanEntry } from './bulk-helpers';
import { PlanView } from './bulk-present';

const entry = (over: Partial<PlanEntry>): PlanEntry => ({
  date: '2026-12-01', employeeId: 1, name: 'Sample One', code: 'S001', campusId: 1, action: 'MARK', reason: null, inTime: '09:00', outTime: '17:00', ...over,
});
const plan = {
  entries: [
    entry({}),
    entry({ date: '2026-12-04', action: 'SKIP', reason: 'Approved leave', inTime: null, outTime: null }),
    entry({ date: '2026-12-06', action: 'SKIP', reason: 'Weekly off, or not expected to work', inTime: null, outTime: null }),
    entry({ employeeId: 2, name: 'Sample Two', code: 'S002' }),
  ],
  marked: 2, skipped: 2, people: 2,
};

test('days and entries are described in plain words', () => {
  assert.equal(dayLabel('2026-12-01'), 'Tue 01 Dec');
  assert.equal(entryText(plan.entries[0]), 'Marked present 09:00 to 17:00');
  assert.equal(entryText(entry({ outTime: null })), 'Marked present 09:00 (in only)');
  assert.equal(entryText(plan.entries[1]), 'Skipped: Approved leave');
  assert.equal(markButtonText(1), 'Mark 1 day present');
  assert.equal(markButtonText(4), 'Mark 4 days present');
});

test('a group is summarised one line a person, with the skip reasons', () => {
  const people = byPerson(plan.entries);
  assert.deepEqual(people.map(p => [p.name, p.marked, p.skipped]), [['Sample One', 1, 2], ['Sample Two', 1, 0]]);
  assert.deepEqual(people[0].reasons, ['Approved leave', 'Weekly off, or not expected to work']);
});

test('one person is shown day by day, a group person by person', () => {
  const one = renderToStaticMarkup(<PlanView plan={{ ...plan, entries: plan.entries.slice(0, 3) }} single />);
  assert.match(one, /Tue 01 Dec/);
  assert.match(one, /Skipped: Approved leave/);
  const many = renderToStaticMarkup(<PlanView plan={plan} single={false} />);
  assert.match(many, /Sample Two/);
  assert.match(many, /2: Approved leave; Weekly off/);
});
