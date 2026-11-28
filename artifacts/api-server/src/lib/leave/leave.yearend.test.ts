import assert from 'node:assert/strict';
import test from 'node:test';
import { closePhrase, closingEntries, planYearEnd, type YearEndInput } from './yearEnd';

const base: YearEndInput = { balance: 7.5, carryMode: 'NONE', carryLimit: null, encashAllowed: false, encashLimit: null };
const sum = (p: { encash: number; carry: number; lapse: number }) => Math.round((p.encash + p.carry + p.lapse) * 100) / 100;

test('by default unused days lapse', () => {
  assert.deepEqual(planYearEnd(base), { encash: 0, carry: 0, lapse: 7.5, negative: false });
});

test('carry forward: all, or up to a limit, the rest lapses', () => {
  assert.deepEqual(planYearEnd({ ...base, carryMode: 'ALL' }), { encash: 0, carry: 7.5, lapse: 0, negative: false });
  assert.deepEqual(planYearEnd({ ...base, carryMode: 'LIMIT', carryLimit: 5 }), { encash: 0, carry: 5, lapse: 2.5, negative: false });
  assert.deepEqual(planYearEnd({ ...base, carryMode: 'LIMIT', carryLimit: 10 }), { encash: 0, carry: 7.5, lapse: 0, negative: false }, 'limit above the balance carries the balance');
  assert.deepEqual(planYearEnd({ ...base, carryMode: 'LIMIT', carryLimit: null }), { encash: 0, carry: 0, lapse: 7.5, negative: false }, 'a missing limit carries nothing');
});

test('encashment comes first, only where allowed, up to its limit, then carry applies to the rest', () => {
  assert.deepEqual(planYearEnd({ ...base, encashAllowed: true }), { encash: 7.5, carry: 0, lapse: 0, negative: false }, 'no limit: everything');
  assert.deepEqual(planYearEnd({ ...base, encashAllowed: true, encashLimit: 3 }), { encash: 3, carry: 0, lapse: 4.5, negative: false });
  assert.deepEqual(planYearEnd({ ...base, encashAllowed: true, encashLimit: 3, carryMode: 'LIMIT', carryLimit: 2 }), { encash: 3, carry: 2, lapse: 2.5, negative: false });
  assert.deepEqual(planYearEnd({ ...base, encashAllowed: true, encashLimit: 3, carryMode: 'ALL' }), { encash: 3, carry: 4.5, lapse: 0, negative: false });
  assert.deepEqual(planYearEnd({ ...base, encashAllowed: true, encashLimit: 20 }), { encash: 7.5, carry: 0, lapse: 0, negative: false }, 'never more than the balance');
  assert.deepEqual(planYearEnd({ ...base, encashAllowed: false, encashLimit: 3 }), { encash: 0, carry: 0, lapse: 7.5, negative: false }, 'a limit means nothing when not allowed');
});

test('encashed + carried + lapsed always equals the balance, with two decimals', () => {
  for (const balance of [0.01, 0.1, 1.1, 1.15, 2.675, 3.33, 9.99, 12.25, 100]) {
    for (const carryMode of ['NONE', 'LIMIT', 'ALL'] as const) {
      for (const encashAllowed of [false, true]) {
        const p = planYearEnd({ balance, carryMode, carryLimit: 1.1, encashAllowed, encashLimit: 0.7 });
        assert.equal(sum(p), Math.round(balance * 100) / 100, `${balance} ${carryMode} ${encashAllowed}`);
        assert.ok(p.encash >= 0 && p.carry >= 0 && p.lapse >= 0);
      }
    }
  }
});

test('zero does nothing and a negative balance is flagged and left alone', () => {
  assert.deepEqual(planYearEnd({ ...base, balance: 0, carryMode: 'ALL' }), { encash: 0, carry: 0, lapse: 0, negative: false });
  assert.deepEqual(planYearEnd({ ...base, balance: -1.5, carryMode: 'ALL', encashAllowed: true }), { encash: 0, carry: 0, lapse: 0, negative: true });
});

test('the ledger entries follow the ledger sign rules and balance out in the closing year', () => {
  const labels = { thisYear: '2026-27', nextYear: '2027-28' };
  const plan = planYearEnd({ ...base, encashAllowed: true, encashLimit: 3, carryMode: 'LIMIT', carryLimit: 2 });
  const entries = closingEntries(plan, labels);
  assert.deepEqual(entries.map(e => [e.yearSide, e.entryType, e.amount]), [
    ['THIS_YEAR', 'ENCASHMENT', -3], ['THIS_YEAR', 'LAPSE', -2.5], ['THIS_YEAR', 'ADJUSTMENT', -2], ['NEXT_YEAR', 'CARRY_FORWARD', 2],
  ]);
  const closing = entries.filter(e => e.yearSide === 'THIS_YEAR').reduce((s, e) => s + e.amount, 0);
  assert.equal(closing, -7.5, 'the closing year is brought to zero');
  for (const e of entries) {
    if (['ENCASHMENT', 'LAPSE'].includes(e.entryType)) assert.ok(e.amount < 0 && e.reason.length > 0);
    if (e.entryType === 'CARRY_FORWARD') assert.ok(e.amount > 0);
    if (e.entryType === 'ADJUSTMENT') assert.match(e.reason, /carried forward to 2027-28/);
  }
  assert.match(entries[0].reason, /no payroll effect/);
  assert.deepEqual(closingEntries({ encash: 0, carry: 0, lapse: 0, negative: true }, labels), []);
});

test('the confirmation phrase names the year', () => {
  assert.equal(closePhrase('2026-27'), 'CLOSE 2026-27');
});
