import assert from 'node:assert/strict';
import test from 'node:test';
import { validateAddExtras, validateAmount, validateLabel } from './extraEarnings';
import { validateDetails } from './employeePanel';
import { monthStartOf, monthsBetween, roundTo, validateIncrement } from './salaryHistory';

test('an earning needs a name and an amount, and Travel Allowance is not available as a name', () => {
  assert.deepEqual(validateLabel('  Diwali   bonus '), { ok: true, label: 'Diwali bonus' });
  for (const bad of ['', '  ', null, 5, 'x'.repeat(41), 'a<b', 'Travel Allowance', ' travel   allowance ']) assert.equal(validateLabel(bad).ok, false, String(bad));
  assert.deepEqual(validateAmount(1500.456), { ok: true, amount: 1500.46 });
  for (const bad of [0, -1, 0.001, Number.NaN, '5', null, 10_000_001]) assert.equal(validateAmount(bad).ok, false, String(bad));
});

test('adding earnings to several people is checked as a whole', () => {
  const ok = validateAddExtras({ month: 10, year: 2026, label: 'Bonus', note: '  Diwali ', amounts: [{ employeeId: 1, amount: 100 }, { employeeId: 2, amount: 250.5 }] });
  assert.ok(ok.ok && ok.value.note === 'Diwali' && ok.value.amounts.length === 2);
  const refusals: [unknown, string][] = [
    [null, 'earning details'], [{ month: 13, year: 2026, label: 'Bonus', amounts: [{ employeeId: 1, amount: 1 }] }, 'month'], [{ month: 10, year: 1999, label: 'Bonus', amounts: [{ employeeId: 1, amount: 1 }] }, 'month'],
    [{ month: 10, year: 2026, label: '', amounts: [{ employeeId: 1, amount: 1 }] }, 'name'], [{ month: 10, year: 2026, label: 'Bonus', amounts: [] }, 'at least one'],
    [{ month: 10, year: 2026, label: 'Bonus', amounts: [{ employeeId: 'x', amount: 1 }] }, 'from the list'], [{ month: 10, year: 2026, label: 'Bonus', amounts: [{ employeeId: 1, amount: 0 }] }, 'more than 0'],
    [{ month: 10, year: 2026, label: 'Bonus', amounts: [{ employeeId: 1, amount: 1 }, { employeeId: 1, amount: 2 }] }, 'twice'],
    [{ month: 10, year: 2026, label: 'Bonus', amounts: Array.from({ length: 301 }, (_, i) => ({ employeeId: i + 1, amount: 1 })) }, 'at most 300'],
  ];
  for (const [body, text] of refusals) {
    const r = validateAddExtras(body);
    assert.ok(!r.ok && r.error.includes(text), `${JSON.stringify(body)?.slice(0, 60)} -> ${!r.ok ? r.error : 'accepted'}`);
  }
});

test('an increment is a percentage or a new salary, from a real month, rounded to 1, 10 or 100', () => {
  const ok = validateIncrement({ employeeIds: [1, 2, 2], mode: 'PERCENT', value: 7.5, effectiveMonth: '2026-06', arrears: { month: 11, year: 2026 }, note: ' yearly ' });
  assert.ok(ok.ok && ok.value.employeeIds.length === 2 && ok.value.round === 10 && ok.value.arrears?.month === 11 && ok.value.note === 'yearly');
  const refusals: [Record<string, unknown>, string][] = [
    [{ employeeIds: [], mode: 'PERCENT', value: 5, effectiveMonth: '2026-06' }, 'at least one'], [{ employeeIds: [1], mode: 'FIXED', value: 5, effectiveMonth: '2026-06' }, 'percentage or a new salary'],
    [{ employeeIds: [1], mode: 'PERCENT', value: 0, effectiveMonth: '2026-06' }, 'more than 0'], [{ employeeIds: [1], mode: 'PERCENT', value: 101, effectiveMonth: '2026-06' }, 'at most 100'],
    [{ employeeIds: [1], mode: 'NEW_AMOUNT', value: -5, effectiveMonth: '2026-06' }, 'more than 0'], [{ employeeIds: [1], mode: 'PERCENT', value: 5, effectiveMonth: '2026-13' }, 'month'],
    [{ employeeIds: [1], mode: 'PERCENT', value: 5, effectiveMonth: '2026-06', round: 7 }, 'nearest'], [{ employeeIds: [1], mode: 'PERCENT', value: 5, effectiveMonth: '2026-06', arrears: { month: 0, year: 2026 } }, 'arrears are paid'],
    [{ employeeIds: [1], mode: 'PERCENT', value: 'a', effectiveMonth: '2026-06' }, 'Enter'],
  ];
  for (const [body, text] of refusals) {
    const r = validateIncrement(body);
    assert.ok(!r.ok && r.error.includes(text), `${JSON.stringify(body)} -> ${!r.ok ? r.error : 'accepted'}`);
  }
});

test('months and rounding for increments', () => {
  assert.equal(monthStartOf('2026-06'), '2026-06-01');
  for (const bad of ['2026-6', '2026-13', '2026-00', 'June', '', null, undefined]) assert.equal(monthStartOf(bad), null, String(bad));
  assert.equal(monthsBetween('2026-06', '2026-12'), 6);
  assert.equal(monthsBetween('2026-11', '2027-02'), 3);
  assert.equal(monthsBetween('2026-06', '2026-06'), 0);
  assert.equal(roundTo(22_004, 10), 22_000);
  assert.equal(roundTo(22_005, 10), 22_010);
  assert.equal(roundTo(16_549, 100), 16_500);
  assert.equal(roundTo(21_999.4, 1), 21_999);
});

test('employee details are tidied and checked before they touch the shared record', () => {
  const ok = validateDetails({ employeeName: '  Asha   Rani ', mobileNumber: '+91 98491 36600', email: ' ', designation: '', branch: ' Main ', joiningDate: '2023-06-01' }, '2026-12-04');
  assert.ok(ok.ok);
  if (ok.ok) assert.deepEqual(ok.value, { employeeName: 'Asha Rani', mobileNumber: '9849136600', email: null, designation: null, branch: 'Main', joiningDate: '2023-06-01' });
  const refusals: [Record<string, unknown>, string][] = [
    [{}, 'Nothing'], [{ employeeName: ' ' }, 'name is required'], [{ employeeName: 'x'.repeat(121) }, 'name is required'], [{ mobileNumber: '12345' }, '10-digit'],
    [{ email: 'nope' }, 'email'], [{ email: 'a@b' }, 'email'], [{ designation: 'x'.repeat(121) }, '120 letters'], [{ joiningDate: '2026-02-30' }, 'real date'],
    [{ joiningDate: '1950-01-01' }, 'real date'], [{ joiningDate: '2099-01-01' }, 'real date'],
  ];
  for (const [body, text] of refusals) {
    const r = validateDetails(body, '2026-12-04');
    assert.ok(!r.ok && r.error.includes(text), `${JSON.stringify(body)} -> ${!r.ok ? r.error : 'accepted'}`);
  }
  const clear = validateDetails({ mobileNumber: '', email: null, joiningDate: '' }, '2026-12-04');
  assert.ok(clear.ok && clear.value.mobileNumber === null && clear.value.email === null && clear.value.joiningDate === null, 'empty values clear a field');
  const noCode = validateDetails({ employeeCode: 'NEW', designation: 'Clerk' }, '2026-12-04');
  assert.ok(noCode.ok && !('employeeCode' in noCode.value), 'the employee code can never be changed from here');
});

import { validateAddDeduction } from './extraDeductions';

test('a named deduction needs a person on the sheet, a name and an amount', () => {
  const ok = validateAddDeduction({ lineId: 7, label: '  Salary   advance ', amount: 1000.456, note: ' Diwali ' });
  assert.ok(ok.ok && ok.value.label === 'Salary advance' && ok.value.amount === 1000.46 && ok.value.note === 'Diwali');
  const refusals: [unknown, string][] = [
    [null, 'deduction details'], [{ label: 'Fine', amount: 5 }, 'person'], [{ lineId: 1, label: '', amount: 5 }, 'name the deduction'.replace('name the deduction', 'name')],
    [{ lineId: 1, label: 'Fine', amount: 0 }, 'more than 0'], [{ lineId: 1, label: 'Fine', amount: 'x' }, 'number'],
  ];
  for (const [body, text] of refusals) {
    const r = validateAddDeduction(body);
    assert.ok(!r.ok && r.error.includes(text), `${JSON.stringify(body)} -> ${!r.ok ? r.error : 'accepted'}`);
  }
  const named = validateAddDeduction({ lineId: 1, label: '', amount: 5 });
  assert.ok(!named.ok && /deduction/.test(named.error) && !/earning/.test(named.error));
});
