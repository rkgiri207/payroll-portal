import { test } from 'node:test';
import assert from 'node:assert/strict';
import { latestPassedEnd, rejoinOpen } from './serviceEnd';

test('nobody is ever ended before 1 May 2027', () => {
  assert.equal(latestPassedEnd('2026-12-08'), null);
  assert.equal(latestPassedEnd('2026-05-01'), null);
  assert.equal(latestPassedEnd('2027-04-30'), null);
  assert.deepEqual(latestPassedEnd('2027-05-01'), { year: 2027, date: '2027-04-30' });
  assert.deepEqual(latestPassedEnd('2028-04-30'), { year: 2027, date: '2027-04-30' });
  assert.deepEqual(latestPassedEnd('2028-05-01'), { year: 2028, date: '2028-04-30' });
});

test('rejoining is closed in May only', () => {
  assert.equal(rejoinOpen('2027-05-31'), false);
  assert.equal(rejoinOpen('2027-06-01'), true);
  assert.equal(rejoinOpen('2028-02-10'), true);
});
