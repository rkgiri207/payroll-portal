import { test } from 'node:test';
import assert from 'node:assert/strict';
import { permittedStart } from './permissionLate';

const at = (h: number, m = 0) => h * 60 + m;

test('a permission covering the start of the shift moves the start; others do nothing', () => {
  assert.equal(permittedStart(at(9), []), at(9));
  assert.equal(permittedStart(at(9), [{ start: at(9), end: at(10) }]), at(10));
  assert.equal(permittedStart(at(9), [{ start: at(8, 30), end: at(9, 30) }]), at(9, 30));
  assert.equal(permittedStart(at(9), [{ start: at(14), end: at(15) }]), at(9));
  assert.equal(permittedStart(at(9), [{ start: at(9, 5), end: at(10) }]), at(9), 'it must cover the start itself');
  assert.equal(permittedStart(at(9), [{ start: at(9, 30), end: at(10) }, { start: at(9), end: at(9, 30) }]), at(10), 'back to back');
});
