import assert from 'node:assert/strict';
import test from 'node:test';
import { coveredDays, type OtherShift } from './shiftChange';
import { validateAssign, validateGroupName } from './shiftGroups';
import { groupOf } from './shiftGroupSql';

test('group names are tidied and checked', () => {
  assert.deepEqual(validateGroupName('  Morning   B '), { ok: true, name: 'Morning B' });
  for (const bad of ['', '   ', null, undefined, 5, 'x'.repeat(41), 'a<b', 'a>b']) assert.equal(validateGroupName(bad).ok, false, String(bad));
  assert.equal(validateGroupName('x'.repeat(40)).ok, true);
});

test('an assignment request is checked before anything is read', () => {
  const ok = validateAssign({ groupId: 3, employeeIds: [1, 2, 2], startDate: '2026-09-01' });
  assert.ok(ok.ok && ok.value.employeeIds.length === 2 && ok.value.endDate === null);
  assert.ok(validateAssign({ groupId: 3, employeeIds: [1], startDate: '2026-09-01', endDate: '' }).ok, 'an empty end date is permanent');
  const temporary = validateAssign({ groupId: 3, employeeIds: [1], startDate: '2026-09-01', endDate: '2026-09-07' });
  assert.ok(temporary.ok && temporary.value.endDate === '2026-09-07');
  const refusals: [unknown, string][] = [
    [null, 'assignment'], [{ groupId: 0, employeeIds: [1], startDate: '2026-09-01' }, 'shift group'], [{ groupId: 3, employeeIds: [], startDate: '2026-09-01' }, 'at least one'],
    [{ groupId: 3, employeeIds: ['x'], startDate: '2026-09-01' }, 'from the list'], [{ groupId: 3, employeeIds: [1], startDate: 'soon' }, 'start date'],
    [{ groupId: 3, employeeIds: [1], startDate: '2026-02-30' }, 'start date'], [{ groupId: 3, employeeIds: [1], startDate: '2026-09-01', endDate: '2026-08-31' }, 'before the start'],
    [{ groupId: 3, employeeIds: [1], startDate: '2026-09-01', endDate: '2027-12-01' }, 'about a year'], [{ groupId: 3, employeeIds: [1], startDate: '2026-09-01', endDate: 'x' }, 'end date'],
    [{ groupId: 3, employeeIds: Array.from({ length: 301 }, (_, i) => i + 1), startDate: '2026-09-01' }, 'at most 300'],
  ];
  for (const [body, text] of refusals) {
    const r = validateAssign(body);
    assert.ok(!r.ok && r.error.includes(text), `${JSON.stringify(body)?.slice(0, 60)} -> ${!r.ok ? r.error : 'accepted'}`);
  }
});

test('a dropped weekday stays a working day only when another shift of the timetable still covers it', () => {
  const o = (id: number, from: string, days: number[], end: string | null = null): OtherShift => ({ id, loginTime: '09:00', logoutTime: '17:00', weekdays: days, effectiveFrom: from, endDate: end });
  assert.deepEqual(coveredDays([6], [o(1, '2026-06-01', [1, 2, 3, 4, 5, 6])], '2026-09-15'), [6], 'an open shift that includes Saturday covers it');
  assert.deepEqual(coveredDays([6], [o(1, '2026-06-01', [1, 2, 3, 4, 5, 6], '2026-09-14')], '2026-09-15'), [], 'one that ended the day before does not');
  assert.deepEqual(coveredDays([6], [o(1, '2026-10-01', [6])], '2026-09-15'), [], 'one that only starts later does not cover the days before');
  assert.deepEqual(coveredDays([6], [o(1, '2026-06-01', [1, 2, 3])], '2026-09-15'), [], 'one without Saturday does not');
  assert.deepEqual(coveredDays([5, 6], [o(1, '2026-06-01', [5])], '2026-09-15'), [5]);
  assert.deepEqual(coveredDays([6], [], '2026-09-15'), []);
});

test('the shared "which timetable" SQL uses its own aliases and puts a temporary swap first', () => {
  const sql = groupOf('a.employee_id', 'a.campus_id', '$1::date');
  assert.ok(sql.includes('esa.employee_id = a.employee_id') && sql.includes('sg.campus_id = a.campus_id') && sql.includes('dg.campus_id = a.campus_id'));
  assert.ok(sql.includes("order by (esa.kind = 'TEMPORARY') desc, esa.start_date desc, esa.id desc"), 'a temporary swap wins, then the latest start');
  assert.ok(sql.includes('dg.is_default'), 'with no assignment, the campus default');
  assert.ok(!/\bfrom employee_shift_assignments a\b/.test(sql), 'no alias that could clash with the query it is placed in');
});
