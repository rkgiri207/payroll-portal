import assert from 'node:assert/strict';
import test from 'node:test';
import { forecastPending, type PaidType, type PendingFacts } from './forecast';

const PAID: PaidType = { id: 1, name: 'Paid Leave', rule: 'LOP' };
const UNPAID = 2;
const req = (id: string, typeId: number, date: string, days: number): PendingFacts => ({ id, leaveTypeId: typeId, startDate: date, endDate: date, totalDays: days, usesPaidLeave: typeId === UNPAID });

test('a later request sees what the earlier one will use', () => {
  const f = forecastPending([req('a', 1, '2026-12-14', 1), req('b', UNPAID, '2026-12-16', 2)], [PAID], () => 2);
  assert.deepEqual(f.get('a'), { earlierDays: 0, earlierDate: null, remaining: 2, leftAfter: 1, paidDays: 1, lopDays: 0 });
  assert.deepEqual(f.get('b'), { earlierDays: 1, earlierDate: '2026-12-14', remaining: 1, leftAfter: null, paidDays: 1, lopDays: 1 });
});

test('unpaid leave uses paid days too, unless the Director chose that type', () => {
  const auto = forecastPending([req('a', UNPAID, '2026-12-14', 2), req('b', 1, '2026-12-16', 1)], [PAID], () => 2);
  assert.deepEqual([auto.get('a')!.paidDays, auto.get('b')!.remaining, auto.get('b')!.paidDays], [2, 0, 0]);
  const chosen = forecastPending([{ ...req('a', UNPAID, '2026-12-14', 2), usesPaidLeave: false }, req('b', 1, '2026-12-16', 1)], [PAID], () => 2);
  assert.deepEqual([chosen.get('a')!.paidDays, chosen.get('b')!.remaining], [null, 2]);
});

test('two paid requests cannot both count the same days', () => {
  const f = forecastPending([req('a', 1, '2026-12-14', 2), req('b', 1, '2026-12-16', 2)], [PAID], () => 2);
  assert.deepEqual([f.get('b')!.remaining, f.get('b')!.paidDays, f.get('b')!.lopDays], [0, 0, 2]);
});

test('a later month keeps its own credit, and a refusing policy uses nothing', () => {
  const monthly = (r: PendingFacts) => (r.startDate < '2027-01-01' ? 1 : 2);
  const f = forecastPending([req('a', 1, '2026-12-14', 1), req('b', 1, '2027-01-12', 1)], [PAID], monthly);
  assert.deepEqual([f.get('b')!.remaining, f.get('b')!.paidDays], [1, 1]);
  const strict = forecastPending([req('a', 1, '2026-12-14', 3), req('b', 1, '2026-12-16', 1)], [{ ...PAID, rule: 'REJECT' }], () => 2);
  assert.deepEqual([strict.get('b')!.remaining, strict.get('b')!.earlierDays], [2, 0]);
});
