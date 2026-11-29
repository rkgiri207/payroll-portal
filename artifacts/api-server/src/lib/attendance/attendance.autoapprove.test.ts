import assert from 'node:assert/strict';
import test from 'node:test';
import { AUTO_APPROVED_NOTE, decideReview } from './autoApprove';
import { recordAttendanceEvent, type NewAttendanceEvent } from './eventStore';
import { parseSettings, validateSettingValue } from './settings';
import { FakeDb } from './testSupport';

const on = { enabled: true, outsideAcademicYear: false } as const;

test('a normal check-in or check-out approves itself; the unusual ones wait for a person', () => {
  assert.deepEqual(decideReview({ ...on, eventType: 'IN', punctuality: 'ON_TIME' }), { status: 'APPROVED', note: AUTO_APPROVED_NOTE });
  assert.deepEqual(decideReview({ ...on, eventType: 'OUT', punctuality: 'NOT_APPLICABLE' }), { status: 'APPROVED', note: AUTO_APPROVED_NOTE });
  assert.deepEqual(decideReview({ ...on, eventType: 'IN', punctuality: 'LATE' }), { status: 'PENDING', note: null }, 'a late arrival is looked at');
  assert.deepEqual(decideReview({ ...on, eventType: 'IN', punctuality: 'NO_SHIFT' }), { status: 'PENDING', note: null }, 'a day with no shift is looked at');
  assert.equal(decideReview({ ...on, eventType: 'IN', punctuality: 'NOT_APPLICABLE' }).status, 'PENDING');
  assert.equal(decideReview({ ...on, eventType: 'IN', punctuality: 'ON_TIME', outsideAcademicYear: true }).status, 'PENDING', 'outside the academic year is looked at');
  assert.equal(decideReview({ ...on, eventType: 'OUT', punctuality: 'NOT_APPLICABLE', outsideAcademicYear: true }).status, 'PENDING');
});

test('with the switch off, everything waits for review as before', () => {
  for (const eventType of ['IN', 'OUT'] as const) {
    assert.deepEqual(decideReview({ enabled: false, outsideAcademicYear: false, eventType, punctuality: 'ON_TIME' }), { status: 'PENDING', note: null });
  }
});

test('the switch is a setting, on by default, and only a yes or no is accepted', () => {
  assert.equal(parseSettings([]).autoApproveNormalCheckins, true, 'on until the admin switches it off');
  assert.equal(parseSettings([{ key: 'auto_approve_normal_checkins', value: false }]).autoApproveNormalCheckins, false);
  assert.equal(parseSettings([{ key: 'auto_approve_normal_checkins', value: 'maybe' }]).autoApproveNormalCheckins, true, 'a wrong stored value falls back to on');
  assert.equal(validateSettingValue('auto_approve_normal_checkins', true), null);
  assert.equal(validateSettingValue('auto_approve_normal_checkins', false), null);
  assert.match(validateSettingValue('auto_approve_normal_checkins', 'yes') ?? '', /on or off/);
});

const event = (over: Partial<NewAttendanceEvent> = {}): NewAttendanceEvent => ({
  employeeId: 1, campusId: 1, eventType: 'IN', workDate: '2026-03-02', punctuality: 'ON_TIME', lateMinutes: null,
  shift: { loginTime: '09:00', logoutTime: '16:00', graceMinutes: 10 }, gps: { lat: 17.1, lng: 78.1, accuracyM: 10, distanceM: 13 },
  selfiePath: 'a.jpg', tokenId: '11111111-1111-1111-1111-111111111111', serverTs: new Date('2026-03-02T03:35:00Z'), ...over,
});

const stored = () => new FakeDb()
  .on(/insert into attendance_events/, { rows: [{ id: 'ev-1', server_ts: new Date('2026-03-02T03:35:00Z') }] })
  .on(/update attendance_tokens set used_at/, { rowCount: 1 });

test('the review decision is saved with the record, with matching placeholders', async () => {
  const approved = stored();
  const done = await recordAttendanceEvent(approved.asPool(), event({ review: { status: 'APPROVED', note: AUTO_APPROVED_NOTE } }));
  assert.equal(done.status, 'RECORDED');
  const insert = approved.where(/insert into attendance_events/)[0];
  assert.equal(insert.params[17], 'APPROVED');
  assert.equal(insert.params[18], AUTO_APPROVED_NOTE);
  assert.match(insert.text, /review_status, reviewed_at, review_note/);
  assert.ok(insert.text.includes("case when $18::text = 'APPROVED' then now() else null end"), 'the review time is set only when approved');

  const waiting = stored();
  await recordAttendanceEvent(waiting.asPool(), event());
  const w = waiting.where(/insert into attendance_events/)[0];
  assert.equal(w.params[17], 'PENDING', 'no decision means it waits');
  assert.equal(w.params[18], null);
});
