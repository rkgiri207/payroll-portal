import assert from 'node:assert/strict';
import test from 'node:test';
import type { DayHistory, MonthStats } from './api';
import { CORRECTION_DAYS, dayActions, historyMonths, statCards, stepDays, withinCorrectionWindow } from './history-helpers';

const day = (over: Partial<DayHistory> = {}): DayHistory => ({
  date: '2026-09-10', weekday: 4, future: false, notice: null, status: 'P', halfLeave: false, inTime: '09:00', outTime: '16:00', lateMinutes: null,
  inEventId: 'in-1', outEventId: 'out-1', location: null, source: 'WHATSAPP_LINK', manualReason: null, review: 'APPROVED', ...over,
});
const TODAY = '2026-09-18';

test('the correction window is the last 62 days, never the future', () => {
  assert.equal(CORRECTION_DAYS, 62);
  assert.equal(withinCorrectionWindow('2026-09-18', TODAY), true);
  assert.equal(withinCorrectionWindow('2026-09-19', TODAY), false);
  assert.equal(withinCorrectionWindow(stepDays(TODAY, -62), TODAY), true);
  assert.equal(withinCorrectionWindow(stepDays(TODAY, -63), TODAY), false);
  assert.equal(stepDays('2026-03-01', -1), '2026-02-28');
});

test('the Director can add what is missing and cancel what is wrong; nobody else sees buttons', () => {
  assert.deepEqual(dayActions(day({ outEventId: null, outTime: null }), TODAY, true), ['ADD_OUT', 'CORRECT_IN', 'CANCEL_IN'], 'checked in, no check-out yet');
  assert.deepEqual(dayActions(day(), TODAY, true), ['CORRECT_IN', 'CORRECT_OUT', 'CANCEL_OUT'], 'both there: either can be corrected; only the check-out can be deleted');
  assert.deepEqual(dayActions(day({ status: 'N', inEventId: null, outEventId: null, inTime: null, outTime: null }), TODAY, true), ['ADD_IN'], 'expected, no check-in');
  assert.deepEqual(dayActions(day({ status: 'V', inEventId: null, outEventId: null }), TODAY, true), [], 'on leave: nothing to add');
  assert.deepEqual(dayActions(day({ status: 'O', inEventId: null, outEventId: null }), TODAY, true), [], 'a day off: nothing to add');
  assert.deepEqual(dayActions(day(), TODAY, false), [], 'an administrator only looks');
  assert.deepEqual(dayActions(day({ future: true }), TODAY, true), [], 'a day still to come');
  assert.deepEqual(dayActions(day({ date: stepDays(TODAY, -70) }), TODAY, true), [], 'too long ago to correct');
});

test('the months offered are this month and the 23 before it, across the year end', () => {
  const months = historyMonths('2027-02-10');
  assert.equal(months.length, 24);
  assert.equal(months[0], '2027-02');
  assert.equal(months[1], '2027-01');
  assert.equal(months[2], '2026-12');
  assert.equal(months[23], '2025-03');
});

const stats = (over: Partial<MonthStats> = {}): MonthStats => ({
  workingDays: 22, presentDays: 18, onTimeDays: 15, lateDays: 3, approvedLeaveDays: 1.5, unpaidLeaveDays: 0, lopDays: 0, noCheckInDays: 2, missingCheckOuts: 1,
  averageCheckIn: '09:07', permissionCount: 2, attendancePercent: 90, ...over,
});

test('the stat cards are in reading order, say what they mean, and colour only what needs a look', () => {
  const cards = statCards(stats());
  assert.deepEqual(cards.map(c => c.key), ['percent', 'working', 'present', 'ontime', 'late', 'leave', 'lop', 'nocheckin', 'missingout', 'average', 'permissions']);
  const by = (k: string) => cards.find(c => c.key === k)!;
  assert.equal(by('percent').value, '90%');
  assert.equal(by('percent').tone, 'good');
  assert.equal(by('leave').value, '1.5');
  assert.equal(by('average').value, '09:07');
  assert.match(by('nocheckin').hint ?? '', /not an absence/);
  assert.equal(by('late').tone, 'warn');
  assert.equal(statCards(stats({ lateDays: 0 })).find(c => c.key === 'late')!.tone, undefined, 'a calm number stays calm');
  assert.equal(statCards(stats({ attendancePercent: 75 })).find(c => c.key === 'percent')!.tone, 'warn');
  assert.equal(statCards(stats({ attendancePercent: 40 })).find(c => c.key === 'percent')!.tone, 'bad');
  const none = statCards(stats({ attendancePercent: null, averageCheckIn: null }));
  assert.equal(none[0].value, '-');
  assert.equal(none.find(c => c.key === 'average')!.value, '-');
  assert.match(statCards(stats({ unpaidLeaveDays: 1 })).find(c => c.key === 'leave')!.hint ?? '', /1 of an unpaid type/);
});
