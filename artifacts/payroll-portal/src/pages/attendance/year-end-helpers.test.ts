import assert from 'node:assert/strict';
import test from 'node:test';
import type { YearEndLine } from './year-end-api';
import { daysText, filterLines, NO_LINE_FILTER, outcomeText, phraseMatches } from './year-end-helpers';

const line = (over: Partial<YearEndLine> = {}): YearEndLine => ({
  employeeId: 1, employeeCode: 'T001', employeeName: 'Asha Rao', active: true, leaveTypeId: 1, leaveType: 'Casual Leave',
  balance: 7.5, encash: 0, carry: 3, lapse: 4.5, negative: false, ...over,
});

test('days read the way people write them', () => {
  assert.equal(daysText(3), '3');
  assert.equal(daysText(4.5), '4.5');
  assert.equal(daysText(0.25), '0.25');
  assert.equal(daysText(1.1 + 2.2), '3.3');
});

test('each outcome is a plain sentence', () => {
  assert.equal(outcomeText(line()), 'Carry forward 3, lapse 4.5');
  assert.equal(outcomeText(line({ encash: 2, carry: 0, lapse: 3 })), 'Encash 2, lapse 3');
  assert.equal(outcomeText(line({ encash: 0, carry: 0, lapse: 6 })), 'Lapse 6');
  assert.equal(outcomeText(line({ encash: 1, carry: 2, lapse: 0.5 })), 'Encash 1, carry forward 2, lapse 0.5');
  assert.equal(outcomeText(line({ negative: true, balance: -1.5, carry: 0, lapse: 0 })), 'Below zero: left as it is');
  assert.equal(outcomeText(line({ encash: 0, carry: 0, lapse: 0 })), 'Nothing to do');
});

test('the review list can be searched and narrowed', () => {
  const lines = [
    line(), line({ employeeId: 2, employeeCode: 'T002', employeeName: 'Bala Kumar', leaveType: 'Sick Leave', leaveTypeId: 3 }),
    line({ employeeId: 3, employeeCode: 'T003', employeeName: 'Chitra Devi', negative: true, balance: -1 }),
    line({ employeeId: 4, employeeCode: 'T004', employeeName: 'Dev Anand', active: false }),
  ];
  assert.equal(filterLines(lines, NO_LINE_FILTER).length, 4);
  assert.deepEqual(filterLines(lines, { ...NO_LINE_FILTER, search: ' bala ' }).map(l => l.employeeCode), ['T002']);
  assert.deepEqual(filterLines(lines, { ...NO_LINE_FILTER, search: 't003' }).map(l => l.employeeName), ['Chitra Devi']);
  assert.deepEqual(filterLines(lines, { ...NO_LINE_FILTER, leaveType: 'Sick Leave' }).map(l => l.employeeCode), ['T002']);
  assert.deepEqual(filterLines(lines, { ...NO_LINE_FILTER, attentionOnly: true }).map(l => l.employeeCode), ['T003', 'T004']);
});

test('the confirmation must match exactly (spaces around it are forgiven, case is not)', () => {
  assert.equal(phraseMatches('CLOSE 2026-27', 'CLOSE 2026-27'), true);
  assert.equal(phraseMatches('  CLOSE 2026-27 ', 'CLOSE 2026-27'), true);
  assert.equal(phraseMatches('close 2026-27', 'CLOSE 2026-27'), false);
  assert.equal(phraseMatches('CLOSE 2026-28', 'CLOSE 2026-27'), false);
  assert.equal(phraseMatches('', 'CLOSE 2026-27'), false);
  assert.equal(phraseMatches('CLOSE 2026-27', null), false);
});
