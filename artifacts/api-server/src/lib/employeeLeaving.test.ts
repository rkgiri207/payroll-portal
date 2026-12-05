import assert from 'node:assert/strict';
import test from 'node:test';
import { validateLastDay } from './employeeLeaving';

test('the last working day must be a real date, not too far ahead', () => {
  assert.deepEqual(validateLastDay(undefined, '2026-12-05'), { ok: true, date: null });
  assert.deepEqual(validateLastDay('', '2026-12-05'), { ok: true, date: null });
  assert.deepEqual(validateLastDay('2026-12-20', '2026-12-05'), { ok: true, date: '2026-12-20' });
  assert.deepEqual(validateLastDay('2026-11-30', '2026-12-05'), { ok: true, date: '2026-11-30' });
  assert.equal(validateLastDay('2026-02-30', '2026-12-05').ok, false);
  assert.equal(validateLastDay('tomorrow', '2026-12-05').ok, false);
  assert.equal(validateLastDay(5, '2026-12-05').ok, false);
  assert.equal(validateLastDay('2027-06-01', '2026-12-05').ok, false);
});
