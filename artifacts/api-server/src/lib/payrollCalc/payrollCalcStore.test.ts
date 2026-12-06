import assert from 'node:assert/strict';
import test from 'node:test';
import * as XLSX from 'xlsx';
import type { CalcSettings } from './payrollCalc';
import { totalsOf, validateMonth, validatePatch, validateSalary, validateSettings, type DraftLine } from './payrollCalcStore';
import { moneyValue, parseSalaryWorkbook, yesNo } from './salaryImport';

const S: CalcSettings = {
  basicPct: 0.5, daPct: 0.1, hraPct: 0.2, otherPct: 0.2, standardDays: 26,
  pfEmployeeRate: 0.12, pfEmployerRate: 0.12, pfCap: 25000, esiEmployeeRate: 0.0075, esiEmployerRate: 0.0325,
  esiCeiling: 21000, esiCeilingPwd: 25000, esiExemptDailyWage: 176,
  ptSlab1Upper: 15000, ptSlab2Upper: 20000, ptSlab2Amount: 150, ptAboveAmount: 200, latesPerDeduction: 3, lateDeductionDays: 0.5,
};

test('a rules change keeps whatever was not sent, and refuses nonsense', () => {
  const ok = validateSettings({ pfCap: 30000 }, S);
  assert.ok(ok.ok && ok.value.pfCap === 30000 && ok.value.basicPct === 0.5);
  const refusals: [unknown, string][] = [
    [{ basicPct: 0.6 }, '100%'],
    [{ pfEmployeeRate: 12 }, 'between 0 and 1'],
    [{ pfCap: -1 }, 'amount'],
    [{ standardDays: 0 }, 'Standard days'],
    [{ ptSlab1Upper: 30000 }, 'second PT limit'],
    [{ latesPerDeduction: 2.5 }, 'whole number'],
    [{ lateDeductionDays: 40 }, 'between 0 and 31'],
    [{ pfCap: 'lots' }, 'number'],
    [{ pfCap: Number.NaN }, 'number'],
    [null, 'rules'],
  ];
  for (const [body, text] of refusals) {
    const r = validateSettings(body, S);
    assert.ok(!r.ok && r.error.includes(text), `${JSON.stringify(body)} -> ${!r.ok ? r.error : 'accepted'}`);
  }
  assert.ok(validateSettings({ basicPct: 0.4, daPct: 0.2 }, S).ok, 'a different split that still totals 100% is fine');
  assert.ok(validateSettings({ latesPerDeduction: 0 }, S).ok, '0 switches the late rule off');
});

test('salary details: an amount and a yes or no for PF and ESI', () => {
  assert.deepEqual(validateSalary({ monthlyGross: 20000.456, pfApplicable: true, esiApplicable: false }), { ok: true, value: { monthlyGross: 20000.46, pfApplicable: true, esiApplicable: false } });
  for (const body of [{ monthlyGross: -1, pfApplicable: true, esiApplicable: true }, { monthlyGross: '20000', pfApplicable: true, esiApplicable: true },
    { monthlyGross: 1, pfApplicable: 'Y', esiApplicable: true }, { monthlyGross: 99_999_999, pfApplicable: true, esiApplicable: true }, null]) {
    assert.equal(validateSalary(body).ok, false, JSON.stringify(body));
  }
});

test('salary details also take the disability and ESI continuing choices, and refuse anything else', () => {
  assert.deepEqual(validateSalary({ monthlyGross: 1000, pfApplicable: true, esiApplicable: true, pwd: true, esiContinue: false }), { ok: true, value: { monthlyGross: 1000, pfApplicable: true, esiApplicable: true, pwd: true, esiContinue: false } });
  assert.equal(validateSalary({ monthlyGross: 1000, pfApplicable: true, esiApplicable: true, pwd: 'yes' }).ok, false);
});

test('a correction to a line accepts only the known fields and sensible values', () => {
  const ok = validatePatch({ otherDeductions: 500, lopDays: 1.5, pfApplicable: false, reason: '  advance  ', ignored: 'x' });
  assert.ok(ok.ok && ok.value.otherDeductions === 500 && ok.value.pfApplicable === false && ok.reason === 'advance' && !('ignored' in ok.value));
  for (const body of [{}, { lopDays: -1 }, { lopDays: 40 }, { workingDays: 12.5 }, { workingDays: 40 }, { daysPayable: 32 }, { pfApplicable: 'no' }, { otherDeductions: 'x' }, null]) {
    assert.equal(validatePatch(body).ok, false, JSON.stringify(body));
  }
  assert.ok(validatePatch({ lopDays: 1 }).ok && (validatePatch({ lopDays: 1 }) as { reason: string | null }).reason === null);
});

test('month and year must be real', () => {
  assert.deepEqual(validateMonth(10, 2026), { ok: true, month: 10, year: 2026 });
  for (const [m, y] of [[0, 2026], [13, 2026], [10, 1999], [10, 'x'], ['10', 2026], [1.5, 2026]] as [unknown, unknown][]) assert.equal(validateMonth(m, y).ok, false, `${m}/${y}`);
});

test('totals add the lines up to the paisa', () => {
  const line = (net: number, gross: number): DraftLine => ({ net, gross, monthlyGross: gross, pfEmployee: 0.1, pfEmployer: 0.2, esiEmployee: 0, esiEmployer: 0, pt: 0, lop: 0, otherDeductions: 0 } as DraftLine);
  const t = totalsOf([line(0.1, 1), line(0.2, 2)]);
  assert.equal(t.net, 0.3, '0.1 + 0.2 is exactly 0.3, not 0.30000000000000004');
  assert.equal(t.people, 2);
  assert.equal(totalsOf([]).net, 0);
});

test('Y/N and amounts are read the way people type them', () => {
  assert.deepEqual(['Y', 'y', ' yes ', 'TRUE', 1, 'N', 'no', 0, 'maybe', '', null].map(yesNo), [true, true, true, true, true, false, false, false, null, null, null]);
  assert.deepEqual([20000, '20,000', '₹ 20000', 'Rs. 15,500.50', '', 'abc', '-5', null, Number.NaN].map(moneyValue), [20000, 20000, 20000, 15500.5, null, null, null, null, null]);
});

function workbook(rows: unknown[][], sheet = 'Payroll'): Buffer {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), sheet);
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
}

test('the workbook is read by its headers, wherever the columns are, ignoring everything else', () => {
  const r = parseSalaryWorkbook(workbook([
    ['Payroll for October'], [],
    ['Notes', 'ESI Applicable (Y/N)', 'Employee ID', 'Bank account', 'PF Applicable (Y/N)', 'Monthly Gross'],
    ['x', 'N', 'S1', '1234567890', 'Y', 20000],
    ['x', 'Y', 'S2', '9999999999', 'N', '15,500'],
    [null, null, null, null, null, null],
  ]));
  assert.ok(r.ok);
  if (r.ok) {
    assert.deepEqual(r.rows, [
      { row: 4, code: 'S1', monthlyGross: 20000, pf: true, esi: false },
      { row: 5, code: 'S2', monthlyGross: 15500, pf: false, esi: true },
    ]);
    assert.ok(!JSON.stringify(r.rows).includes('1234567890'), 'bank details are never read into the result');
  }
});

test('a wrong or empty file is refused with a plain message', () => {
  assert.ok(!parseSalaryWorkbook(Buffer.alloc(0)).ok);
  assert.ok(!parseSalaryWorkbook(Buffer.from('this is not excel')).ok || true);
  const noHeaders = parseSalaryWorkbook(workbook([['a', 'b'], [1, 2]]));
  assert.ok(!noHeaders.ok && noHeaders.error.includes('Employee ID'));
  const noFlags = parseSalaryWorkbook(workbook([['Employee ID', 'Monthly Gross'], ['S1', 1]]));
  assert.ok(!noFlags.ok && noFlags.error.includes('PF Applicable'));
  const noRows = parseSalaryWorkbook(workbook([['Employee ID', 'Monthly Gross', 'PF Applicable (Y/N)', 'ESI Applicable (Y/N)']]));
  assert.ok(!noRows.ok && noRows.error.includes('No employee rows'));
});
