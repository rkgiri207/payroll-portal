import assert from 'node:assert/strict';
import test from 'node:test';
import { actOnAlert } from './alertActions';
import { FakeDb } from './testSupport';

test('send again puts a failed alert back in the queue and is written to the audit log', async () => {
  const db = new FakeDb()
    .on(/update notification_outbox/, { rows: [{ status: 'QUEUED' }] })
    .on(/insert into attendance_audit_log/, { rowCount: 1 });
  assert.equal(await actOnAlert(db, { id: 'a1', action: 'RETRY', userId: 1 }), 'DONE');
  const update = db.calls.find(c => /update notification_outbox/.test(c.text))!.text;
  assert.match(update, /status = 'QUEUED', attempts = 0/);
  assert.match(update, /status = 'FAILED' returning/);
  assert.ok(db.calls.some(c => /insert into attendance_audit_log/.test(c.text)));
});

test('dismiss cancels the alert and never sends it', async () => {
  const db = new FakeDb()
    .on(/update notification_outbox/, { rows: [{ status: 'CANCELLED' }] })
    .on(/insert into attendance_audit_log/, { rowCount: 1 });
  assert.equal(await actOnAlert(db, { id: 'a1', action: 'DISMISS', userId: 1 }), 'DONE');
  assert.match(db.calls.find(c => /update notification_outbox/.test(c.text))!.text, /status = 'CANCELLED'/);
});

test('an alert that is already gone or sent changes nothing and is not audited', async () => {
  const db = new FakeDb().on(/update notification_outbox/, { rows: [] });
  assert.equal(await actOnAlert(db, { id: 'a1', action: 'RETRY', userId: 1 }), 'NOT_FOUND');
  assert.ok(!db.calls.some(c => /insert into attendance_audit_log/.test(c.text)));
});
