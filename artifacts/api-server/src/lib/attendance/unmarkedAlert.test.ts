import assert from 'node:assert/strict';
import test from 'node:test';
import type { ServiceDeps } from './attendanceService';
import { asPoolLike } from './db';
import { SETTING_DEFAULTS, validateSettingValue, type AttendanceSettings } from './settings';
import { FakeDb } from './testSupport';
import { istParts } from './time';
import { formatUnmarkedList, inUnmarkedWindow, maybeQueueUnmarkedAlert } from './unmarkedAlert';
import type { WhatsAppConfig } from './whatsappSender';

const wa: WhatsAppConfig = { mode: 'stub', accessToken: null, phoneNumberId: null, graphVersion: null };
const NOW = new Date('2026-03-02T04:45:00Z'); // 10:15 IST, Monday
const ist = istParts(NOW);
const settings = (over: Partial<AttendanceSettings> = {}): AttendanceSettings =>
  ({ ...SETTING_DEFAULTS, directorWhatsapp: '919000000001', unmarkedAlertTime: '10:00', ...over });
const deps = (db: FakeDb, now = NOW): ServiceDeps => ({ pool: asPoolLike(db.asPool()), wa, env: { APP_BASE_URL: 'https://portal.test' }, now: () => now });

const person = (id: number, name: string, campus: string) => ({ id, employee_code: `T${id}`, employee_name: name, campus_name: campus });
/** The unmarked list, nobody excused by morning leave, and the given approved permissions. */
const dbWith = (unmarked: ReturnType<typeof person>[], permissions: { employee_id: number; end_time: string }[] = []) => new FakeDb()
  .on(/r\.day_mode = 'FIRST_HALF'/, { rows: [] })
  .on(/order by e\.id, a\.kind/, { rows: unmarked })
  .on(/from permission_requests/, { rows: permissions })
  .on(/insert into notification_outbox/, { rows: [{ id: 'o1' }] });
const sent = (db: FakeDb) => db.where(/insert into notification_outbox/);

test('names are grouped by campus, capped, and the rest counted', () => {
  const p = (name: string, campus: string) => ({ employeeName: name, campusName: campus });
  assert.equal(formatUnmarkedList([]), 'None');
  assert.equal(formatUnmarkedList([p('Asha', 'Main'), p('Ravi', 'Main'), p('Meena', 'North')]), 'Main: Asha, Ravi; North: Meena');
  const many = Array.from({ length: 11 }, (_, i) => p(`P${i}`, 'Main'));
  assert.equal(formatUnmarkedList(many), 'Main: P0, P1, P2, P3, P4, P5, P6, P7 and 3 more');
});

test('the alert is only due in the hour and a half after the chosen time, and never when off', () => {
  assert.equal(inUnmarkedWindow('10:00', 9 * 60 + 59), false);
  assert.equal(inUnmarkedWindow('10:00', 10 * 60), true);
  assert.equal(inUnmarkedWindow('10:00', 11 * 60 + 29), true);
  assert.equal(inUnmarkedWindow('10:00', 11 * 60 + 30), false);
  assert.equal(inUnmarkedWindow('off', 10 * 60), false);
});

test('the setting accepts off or a time, nothing else', () => {
  assert.equal(validateSettingValue('unmarked_alert_time', 'off'), null);
  assert.equal(validateSettingValue('unmarked_alert_time', '10:30'), null);
  assert.ok(validateSettingValue('unmarked_alert_time', '25:00'));
  assert.ok(validateSettingValue('unmarked_alert_time', 10));
});

test('the Director is told who has not checked in, once, with the date in the key', async () => {
  const db = dbWith([person(1, 'Asha Rao', 'Main Campus'), person(2, 'Ravi Kumar', 'Main Campus'), person(3, 'Meena Devi', 'North Campus')]);
  assert.equal(await maybeQueueUnmarkedAlert(deps(db), settings(), ist), true);
  const row = sent(db)[0]!;
  assert.equal(row.params[5], 'DIRECTOR_UNMARKED');
  assert.equal(row.params[10], 'unmarked:2026-03-02');
  const text = String(row.params[9]);
  assert.ok(text.includes('Main Campus: Asha Rao, Ravi Kumar; North Campus: Meena Devi'));
  assert.ok(text.includes('"3"'));
});

test('nothing is sent when nobody is missing, when it is off, before the time, or without a Director number', async () => {
  assert.equal(await maybeQueueUnmarkedAlert(deps(dbWith([])), settings(), ist), false);
  const off = dbWith([person(1, 'Asha Rao', 'Main Campus')]);
  assert.equal(await maybeQueueUnmarkedAlert(deps(off), settings({ unmarkedAlertTime: 'off' }), ist), false);
  assert.equal(off.calls.length, 0, 'off does not even look');
  assert.equal(await maybeQueueUnmarkedAlert(deps(dbWith([person(1, 'Asha Rao', 'Main Campus')])), settings({ unmarkedAlertTime: '11:00' }), ist), false);
  assert.equal(await maybeQueueUnmarkedAlert(deps(dbWith([person(1, 'Asha Rao', 'Main Campus')])), settings({ directorWhatsapp: null }), ist), false);
});

test('someone on a permission that has not ended is not listed, and one that has ended is', async () => {
  const db = dbWith([person(1, 'Asha Rao', 'Main Campus'), person(2, 'Ravi Kumar', 'Main Campus')], [{ employee_id: 1, end_time: '11:30:00' }, { employee_id: 2, end_time: '10:00:00' }]);
  await maybeQueueUnmarkedAlert(deps(db), settings(), ist);
  const text = String(sent(db)[0]!.params[9]);
  assert.ok(!text.includes('Asha Rao'));
  assert.ok(text.includes('Ravi Kumar'));
});
