import assert from 'node:assert/strict';
import test from 'node:test';
import { listPayrollPeople, normaliseName, suggestCampus } from './payrollPeople';
import { FakeDb } from './testSupport';

const campuses = [{ id: 1, name: 'Main Campus' }, { id: 2, name: 'Junior Wing' }];

test('names are compared ignoring case, spacing and punctuation', () => {
  assert.equal(normaliseName('  Main   Campus. '), 'main campus');
  assert.equal(normaliseName(null), '');
  assert.equal(normaliseName('---'), '');
});

test('a campus is suggested only when exactly one active campus has that name', () => {
  assert.equal(suggestCampus('main campus', campuses), 1);
  assert.equal(suggestCampus('MAIN  CAMPUS.', campuses), 1);
  assert.equal(suggestCampus('Junior Wing', campuses), 2);
  assert.equal(suggestCampus('Senior Wing', campuses), null, 'no match: the Director chooses');
  assert.equal(suggestCampus(null, campuses), null);
  assert.equal(suggestCampus('', campuses), null);
  assert.equal(suggestCampus('Main Campus', [...campuses, { id: 3, name: 'main campus' }]), null, 'two matches are ambiguous');
});

function db(runs: unknown[], records: unknown[], existing: unknown[], campusRows: unknown[] = campuses) {
  return new FakeDb()
    .on(/from payroll_runs/, { rows: runs as never[] })
    .on(/from payroll_records/, { rows: records as never[] })
    .on(/from employees/, { rows: existing as never[] })
    .on(/from campuses/, { rows: campusRows as never[] });
}

test('with no payroll run yet there is nothing to offer', async () => {
  const result = await listPayrollPeople(db([], [], []));
  assert.deepEqual(result, { run: null, people: [] });
});

test('the latest run is used and people are marked when already added', async () => {
  const fake = db(
    [{ id: 30, payroll_month: 11, payroll_year: 2026 }],
    [
      { employee_code: 'S2', employee_name: 'Zoya', designation: 'Teacher', branch: 'Main Campus', mobile_number: '9849136605' },
      { employee_code: 'S1', employee_name: 'Asha', designation: null, branch: 'Unknown Branch', mobile_number: null },
    ],
    [{ employee_code: 'S1' }],
  );
  const result = await listPayrollPeople(fake);
  assert.deepEqual(result.run, { id: 30, month: 11, year: 2026 });
  assert.deepEqual(result.people.map(p => p.employeeName), ['Asha', 'Zoya'], 'sorted by name');
  const asha = result.people[0]!;
  const zoya = result.people[1]!;
  assert.equal(asha.alreadyAdded, true);
  assert.equal(asha.suggestedCampusId, null);
  assert.equal(zoya.alreadyAdded, false);
  assert.equal(zoya.suggestedCampusId, 1);
  assert.equal(zoya.mobileNumber, '9849136605');
});

test('only the chosen run is read, cancelled runs are skipped, and nothing is written', async () => {
  const fake = db([{ id: 7, payroll_month: 3, payroll_year: 2027 }], [{ employee_code: 'A', employee_name: 'A', designation: null, branch: null, mobile_number: null }], []);
  await listPayrollPeople(fake);
  const runQuery = fake.where(/from payroll_runs/)[0]!;
  assert.ok(runQuery.text.includes("status <> 'CANCELLED'"));
  assert.ok(runQuery.text.includes('order by payroll_year desc, payroll_month desc'));
  assert.deepEqual(fake.where(/from payroll_records/)[0]!.params, [7]);
  assert.equal(fake.calls.filter(c => /\b(insert|update|delete)\b/i.test(c.text)).length, 0, 'read-only');
});

test('the code check is skipped when the run has no usable people', async () => {
  const fake = db([{ id: 1, payroll_month: 1, payroll_year: 2027 }], [], []);
  const result = await listPayrollPeople(fake);
  assert.deepEqual(result.people, []);
  assert.equal(fake.where(/from employees/).length, 0);
});
