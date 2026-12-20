import assert from 'node:assert/strict';
import test from 'node:test';
import { SETTING_DEFAULTS, parseSettings, validateSettingValue, type AttendanceSettings } from '../attendance/settings';
import { FakeDb } from '../attendance/testSupport';
import { chargeText, planCharge, postCharge, reverseCharge } from './permissionCharge';

const on = (over: Partial<AttendanceSettings> = {}) => ({ ...SETTING_DEFAULTS, permissionFreeMinutesPerMonth: 90, ...over });
const input = { employeeId: 7, date: '2026-12-22', thisMinutes: 60, statuses: ['APPROVED'], excludeId: null };

/** The database stands in: the month's used minutes, one academic year, one paid type (Earned Leave), and its balance. */
const db = (used: number, balance: number | null) => new FakeDb()
  .on(/from permission_requests/, { rows: [{ minutes: used }] })
  .on(/from academic_years/, { rows: [{ id: 1 }] })
  .on(/from leave_types t left join leave_policies/, { rows: [{ id: 3, name: 'Earned Leave', rule: 'LOP', allow_half_day: true }] })
  .on(/from leave_balances/, { rows: balance === null ? [] : [{ balance, by_month: balance }] });

test('no free-time rule, or still inside the free time: nothing is charged', async () => {
  assert.equal(await planCharge(db(0, 5), on({ permissionFreeMinutesPerMonth: null }), input), null);
  assert.equal(await planCharge(db(30, 5), on(), input), null, '30 + 60 = 90, exactly the free time');
});

test('going over the free time costs half a day, taken from paid leave when there is a balance', async () => {
  const plan = (await planCharge(db(60, 4.5), on(), input))!;
  assert.equal(plan.days, 0.5);
  assert.equal(plan.paidDays, 0.5);
  assert.equal(plan.lopDays, 0);
  assert.equal(plan.leaveTypeName, 'Earned Leave');
  assert.equal(plan.usedMinutes, 60);
  assert.equal(chargeText(plan), '0.5 days will be taken from Earned Leave');
});

test('less than half a day of balance: that part is paid, the rest is loss of pay', async () => {
  const plan = (await planCharge(db(60, 0.3), on(), input))!;
  assert.equal(plan.paidDays, 0.3);
  assert.equal(plan.lopDays, 0.2);
  assert.equal(chargeText(plan), '0.3 days will be taken from Earned Leave, and 0.2 days will be loss of pay');
});

test('no balance, or paid-first switched off: the whole cost is loss of pay', async () => {
  const none = (await planCharge(db(60, 0), on(), input))!;
  assert.equal(none.paidDays, 0);
  assert.equal(none.lopDays, 0.5);
  assert.equal(chargeText(none), '0.5 days will be loss of pay');
  const off = (await planCharge(db(60, 4.5), on({ permissionOverPaidFirst: false }), input))!;
  assert.equal(off.paidDays, 0);
  assert.equal(off.lopDays, 0.5);
  assert.equal(off.leaveTypeName, null);
});

test('a full-day cost is used when the Director sets it', async () => {
  const plan = (await planCharge(db(60, 0), on({ permissionOverCostDays: 1 }), input))!;
  assert.equal(plan.lopDays, 1);
  assert.equal(chargeText(plan), '1 day will be loss of pay');
});

test('only the chosen statuses count, and the request itself is left out', async () => {
  const d = db(60, 4.5);
  await planCharge(d, on(), { ...input, statuses: ['APPROVED'], excludeId: 'abc' });
  const call = d.calls.find(c => /from permission_requests/.test(c.text))!;
  assert.deepEqual(call.params, [7, '2026-12-22', ['APPROVED'], 'abc']);
});

test('approving posts the paid part to the ledger and records the plan on the request', async () => {
  const d = new FakeDb().on(/from academic_years/, { rows: [{ id: 1 }] });
  await postCharge(d, { id: 'p1', employeeId: 7, date: '2026-12-22' },
    { usedMinutes: 60, thisMinutes: 60, freeMinutes: 90, days: 0.5, paidDays: 0.3, lopDays: 0.2, leaveTypeId: 3, leaveTypeName: 'Earned Leave', balance: 0.3 }, 1);
  const ledger = d.where(/insert into leave_ledger/)[0]!;
  assert.match(ledger.text, /'ADJUSTMENT'/);
  assert.deepEqual(ledger.params.slice(0, 5), [7, 3, 1, -0.3, '2026-12-22']);
  const update = d.where(/update permission_requests/)[0]!;
  assert.deepEqual(update.params, ['p1', 0.5, 0.3, 0.2, 3]);
  assert.ok(d.where(/insert into attendance_audit_log/).length === 1);
});

test('a charge with no paid part writes nothing to the ledger', async () => {
  const d = new FakeDb();
  await postCharge(d, { id: 'p1', employeeId: 7, date: '2026-12-22' },
    { usedMinutes: 60, thisMinutes: 60, freeMinutes: 90, days: 0.5, paidDays: 0, lopDays: 0.5, leaveTypeId: null, leaveTypeName: null, balance: null }, 1);
  assert.equal(d.where(/insert into leave_ledger/).length, 0);
});

test('cancelling gives the paid part back once', async () => {
  const d = new FakeDb()
    .on(/charge_paid_days::float8 as paid/, { rows: [{ paid: 0.5, type_id: 3 }] })
    .on(/from academic_years/, { rows: [{ id: 1 }] });
  await reverseCharge(d, { id: 'p1', employeeId: 7, date: '2026-12-22' }, null);
  assert.deepEqual(d.where(/insert into leave_ledger/)[0]!.params.slice(0, 5), [7, 3, 1, 0.5, '2026-12-22']);
  assert.equal(d.where(/set charge_reversed_at/).length, 1);
  const nothing = new FakeDb().on(/charge_paid_days::float8 as paid/, { rows: [] });
  await reverseCharge(nothing, { id: 'p2', employeeId: 7, date: '2026-12-22' }, null);
  assert.equal(nothing.where(/insert into leave_ledger/).length, 0, 'an uncharged or already reversed request changes nothing');
});

test('the new settings are checked, and the count limit follows the saved number until it is switched', () => {
  assert.equal(validateSettingValue('permission_free_minutes_per_month', 90), null);
  assert.equal(validateSettingValue('permission_free_minutes_per_month', null), null);
  assert.ok(validateSettingValue('permission_free_minutes_per_month', 92));
  assert.equal(validateSettingValue('permission_over_cost_days', 0.5), null);
  assert.ok(validateSettingValue('permission_over_cost_days', 0.75));
  assert.equal(parseSettings([{ key: 'permission_max_per_month', value: 3 }]).permissionCountLimitOn, true, 'a number saved before the switch existed stays on');
  assert.equal(parseSettings([{ key: 'permission_max_per_month', value: null }]).permissionCountLimitOn, false);
  assert.equal(parseSettings([{ key: 'permission_max_per_month', value: 3 }, { key: 'permission_count_limit_on', value: false }]).permissionCountLimitOn, false);
});
