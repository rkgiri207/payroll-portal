import assert from 'node:assert/strict';
import test from 'node:test';
import { purgeCutoff, purgeExpiredSelfies, purgeOncePerHour } from './selfiePurge';
import type { SelfieStorage } from './selfieStorage';
import { FakeDb } from './testSupport';

const NOW = new Date('2026-12-01T10:00:00Z');

function storage(failFor: string[] = []): SelfieStorage & { removed: string[] } {
  const removed: string[] = [];
  return {
    removed,
    async upload() { /* not used */ },
    async remove(path) { if (failFor.includes(path)) throw new Error('storage down'); removed.push(path); },
    async signedUrl() { return 'x'; },
  };
}

const eventsDb = (paths: string[]) => new FakeDb()
  .on(/from attendance_events\s+where selfie_path is not null/, { rows: paths.map((p, i) => ({ id: `ev-${i}`, selfie_path: p })) })
  .on(/update attendance_events set selfie_deleted_at/, { rowCount: 1 })
  .on(/insert into attendance_audit_log/, { rowCount: 1 });

test('the cutoff is now minus the retention days', () => {
  assert.equal(purgeCutoff(NOW, 90).toISOString(), '2026-09-02T10:00:00.000Z');
  assert.equal(purgeCutoff(NOW, 1).toISOString(), '2026-11-30T10:00:00.000Z');
});

test('selfies past the retention are removed from storage and then marked deleted, with one audit entry of counts only', async () => {
  const db = eventsDb(['2026/08/a.jpg', '2026/08/b.jpg']);
  const s = storage();
  const r = await purgeExpiredSelfies(db.asPool(), s, { retentionDays: 90, now: NOW });
  assert.deepEqual(r, { deleted: 2, failed: 0, more: false });
  assert.deepEqual(s.removed, ['2026/08/a.jpg', '2026/08/b.jpg']);
  const select = db.where(/selfie_path is not null/)[0];
  assert.equal(select.params[0], '2026-09-02T10:00:00.000Z', 'the cutoff');
  assert.equal(select.params[1], 100, 'a batch');
  assert.equal(db.where(/update attendance_events set selfie_deleted_at/).length, 2);
  const audit = db.where(/insert into attendance_audit_log/);
  assert.equal(audit.length, 1);
  assert.ok(!JSON.stringify(audit[0].params).includes('a.jpg'), 'no file names in the audit entry');
  assert.match(JSON.stringify(audit[0].params), /SELFIES_PURGED/);
});

test('a file storage cannot delete is NOT marked deleted, and is tried again later', async () => {
  const db = eventsDb(['ok.jpg', 'stuck.jpg']);
  const s = storage(['stuck.jpg']);
  const r = await purgeExpiredSelfies(db.asPool(), s, { retentionDays: 90, now: NOW });
  assert.deepEqual([r.deleted, r.failed], [1, 1]);
  const updates = db.where(/update attendance_events set selfie_deleted_at/);
  assert.equal(updates.length, 1);
  assert.equal(updates[0].params[0], 'ev-0', 'only the one that was really deleted');
});

test('nothing to delete does nothing and writes nothing', async () => {
  const db = eventsDb([]);
  const r = await purgeExpiredSelfies(db.asPool(), storage(), { retentionDays: 90, now: NOW });
  assert.deepEqual(r, { deleted: 0, failed: 0, more: false });
  assert.equal(db.where(/insert into attendance_audit_log/).length, 0);
});

test('a full batch says there is more, so the next pass carries on', async () => {
  const db = eventsDb(['a', 'b', 'c']);
  const r = await purgeExpiredSelfies(db.asPool(), storage(), { retentionDays: 90, now: NOW, limit: 3 });
  assert.equal(r.more, true);
});

test('the time budget stops a long clean-up part-way; the rest waits for the next pass', async () => {
  const db = eventsDb(['a', 'b', 'c', 'd']);
  const slow: SelfieStorage = { async upload() {}, async remove() { await new Promise(r => setTimeout(r, 15)); }, async signedUrl() { return ''; } };
  const r = await purgeExpiredSelfies(db.asPool(), slow, { retentionDays: 90, now: NOW, budgetMs: 20 });
  assert.ok(r.deleted >= 1 && r.deleted < 4, `stopped early: ${r.deleted}`);
});

test('the hourly runner skips the hour it already finished, and only marks an hour done when everything cleared', async () => {
  const hour = '2026-12-01T15';                                       // 10:00 UTC is 15:30 in India
  const done = new FakeDb().on(/select value from attendance_settings/, { rows: [{ value: hour }] });
  assert.equal(await purgeOncePerHour(done.asPool(), storage(), NOW, 90), null);
  assert.equal(done.where(/from attendance_events/).length, 0, 'it did not even look');

  const fresh = eventsDb(['a.jpg']).on(/insert into attendance_settings/, { rowCount: 1 });
  const ran = await purgeOncePerHour(fresh.asPool(), storage(), NOW, 90);
  assert.equal(ran?.deleted, 1);
  const marker = fresh.where(/insert into attendance_settings/)[0];
  assert.equal(marker.params[1], hour);

  const stuck = eventsDb(['a.jpg']).on(/insert into attendance_settings/, { rowCount: 1 });
  await purgeOncePerHour(stuck.asPool(), storage(['a.jpg']), NOW, 90);
  assert.equal(stuck.where(/insert into attendance_settings/).length, 0, 'a failure leaves the hour open so it is retried');
});
