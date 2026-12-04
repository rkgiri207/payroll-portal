import assert from 'node:assert/strict';
import test from 'node:test';
import { calculateLine, daysPayableFor, lateLopDays, round2, type CalcSettings, type LineInputs } from './payrollCalc';

/** The values on the Settings sheet of the October workbook. */
const S: CalcSettings = {
  basicPct: 0.5, daPct: 0.1, hraPct: 0.2, otherPct: 0.2, standardDays: 26,
  pfEmployeeRate: 0.12, pfEmployerRate: 0.12, pfCap: 3000, esiEmployeeRate: 0.0075, esiEmployerRate: 0.0325,
  ptSlab1Upper: 15000, ptSlab2Upper: 20000, ptSlab2Amount: 150, ptAboveAmount: 200,
  latesPerDeduction: 3, lateDeductionDays: 0.5,
};
const line = (over: Partial<LineInputs>): LineInputs => ({
  monthlyGross: 20000, daysPayable: 26, workingDays: 13, lopDays: 0, pfApplicable: true, esiApplicable: true, otherDeductions: 0, ...over,
});

test('a full month with PF and ESI, worked out by hand', () => {
  const r = calculateLine(line({}), S);
  assert.deepEqual([r.basic, r.da, r.hra, r.otherEarnings, r.gross], [10000, 2000, 4000, 4000, 20000]);
  assert.deepEqual([r.pfEmployee, r.pfEmployer, r.esiEmployee, r.esiEmployer], [1440, 1440, 90, 390]);
  assert.equal(r.pt, 150, 'gross of exactly 20,000 is still in the middle slab');
  assert.equal(r.lop, 0);
  assert.equal(r.net, 16490);   // 20000 - 1440 - 1440 - 90 - 390 - 150
  assert.deepEqual(r.warnings, []);
});

test('LOP is gross divided by working days times LOP days, and PT looks at pay after LOP', () => {
  const r = calculateLine(line({ monthlyGross: 15000, lopDays: 5 }), S);
  assert.equal(r.lop, 5769.23);                 // 15000 / 13 x 5
  assert.equal(r.pt, 0, '15000 - 5769.23 is under the first slab');
  assert.equal(r.esiEmployee, 67.5);
  assert.equal(r.esiEmployer, 292.5);
  assert.equal(r.net, 6710.77);                 // 15000 - 5769.23 - 1080 - 1080 - 67.5 - 292.5
});

test('half a day of LOP works', () => {
  const r = calculateLine(line({ monthlyGross: 26000, lopDays: 0.5 }), S);
  assert.equal(r.lop, 1000);                    // 26000 / 13 x 0.5
});

test('PF is capped, ESI can be switched off, and a high salary pays the top PT', () => {
  const r = calculateLine(line({ monthlyGross: 52500, esiApplicable: false }), S);
  assert.equal(r.pfEmployee, 3000);
  assert.equal(r.pfEmployer, 3000);
  assert.equal(r.esiEmployee, 0);
  assert.equal(r.esiEmployer, 0);
  assert.equal(r.pt, 200);
  assert.equal(r.net, 46300);                   // 52500 - 3000 - 3000 - 200
});

test('PF off means no PF at all, and other deductions come off the net', () => {
  const r = calculateLine(line({ pfApplicable: false, otherDeductions: 500 }), S);
  assert.equal(r.pfEmployee, 0);
  assert.equal(r.pfEmployer, 0);
  assert.equal(r.net, 20000 - 90 - 390 - 150 - 500);
});

test('days payable pro-rates every component, and a half rupee rounds up like Excel', () => {
  const r = calculateLine(line({ monthlyGross: 15001, daysPayable: 13 }), S);
  assert.equal(r.basic, 3750.5);                // ROUND(7500.5, 0) = 7501; 7501 / 26 x 13 = 3750.5
});

test('PT slab edges', () => {
  const pt = (gross: number) => calculateLine(line({ monthlyGross: gross, workingDays: 26 }), S).pt;
  assert.equal(pt(15000), 0);
  assert.equal(pt(15001), 150);
  assert.equal(pt(20000), 150);
  assert.equal(pt(20001), 200);
});

test('every amount has at most two decimals, and the rows add up to the net exactly', () => {
  for (const gross of [10001, 13333, 17777, 19999.99, 23456.78, 41234.5]) {
    for (const lopDays of [0, 0.5, 1, 3.5]) {
      const r = calculateLine(line({ monthlyGross: gross, lopDays, daysPayable: 24 }), S);
      for (const v of [r.basic, r.da, r.hra, r.otherEarnings, r.gross, r.pfEmployee, r.pfEmployer, r.esiEmployee, r.esiEmployer, r.pt, r.lop, r.net]) {
        assert.equal(round2(v), v, `${v} has more than two decimals`);
      }
      assert.equal(round2(r.basic + r.da + r.hra + r.otherEarnings), r.gross);
      assert.equal(round2(r.gross - r.lop - r.pfEmployee - r.pfEmployer - r.esiEmployee - r.esiEmployer - r.pt - r.otherDeductions), r.net);
    }
  }
});

test('LOP more than the working days is capped, and a month with no working days has no LOP', () => {
  const capped = calculateLine(line({ lopDays: 20 }), S);
  assert.equal(capped.lop, 20000);
  assert.ok(capped.warnings.some(w => w.includes('capped')));
  const none = calculateLine(line({ workingDays: 0, lopDays: 2 }), S);
  assert.equal(none.lop, 0);
  assert.ok(none.warnings.length > 0);
  const negative = calculateLine(line({ lopDays: -1 }), S);
  assert.equal(negative.lop, 0);
});

test('a negative net is flagged, never hidden', () => {
  const r = calculateLine(line({ otherDeductions: 99999 }), S);
  assert.ok(r.net < 0);
  assert.ok(r.warnings.some(w => w.includes('negative')));
});

test('the late rule: every third late costs half a day', () => {
  assert.equal(lateLopDays(0, S), 0);
  assert.equal(lateLopDays(2, S), 0);
  assert.equal(lateLopDays(3, S), 0.5);
  assert.equal(lateLopDays(5, S), 0.5);
  assert.equal(lateLopDays(6, S), 1);
  assert.equal(lateLopDays(10, S), 1.5);
  assert.equal(lateLopDays(9, { latesPerDeduction: 0, lateDeductionDays: 0.5 }), 0, '0 switches the rule off');
  assert.equal(lateLopDays(9, { latesPerDeduction: 3, lateDeductionDays: 0 }), 0);
  assert.equal(lateLopDays(4, { latesPerDeduction: 2, lateDeductionDays: 1 }), 2);
});

test('days payable: full for everyone, pro-rated for someone who joined this month, none before they join', () => {
  assert.equal(daysPayableFor(null, 2026, 10, 26), 26);
  assert.equal(daysPayableFor('2024-06-01', 2026, 10, 26), 26);
  assert.equal(daysPayableFor('2026-10-01', 2026, 10, 26), 26, 'joined on the first');
  assert.equal(daysPayableFor('2026-10-16', 2026, 10, 26), 13, '16 of 31 days employed: 26 x 16 / 31 = 13.4, rounded to 13');
  assert.equal(daysPayableFor('2026-10-31', 2026, 10, 26), 1, 'one day employed: 0.84 rounds to 1');
  assert.equal(daysPayableFor('2026-11-02', 2026, 10, 26), null, 'joins next month: not paid this month');
  assert.equal(daysPayableFor('2027-01-01', 2026, 12, 26), null, 'across a year end');
  assert.equal(daysPayableFor('2026-02-30', 2026, 2, 26), 26, 'not a real date counts as no joining date');
  assert.equal(daysPayableFor('garbage', 2026, 10, 26), 26);
});

test('days payable for a leaver: paid up to the last working day, and nothing after the month they left', () => {
  assert.equal(daysPayableFor('2024-01-01', 2026, 10, 26, '2026-10-31'), 26, 'last day is the last day of the month: a full month');
  assert.equal(daysPayableFor('2024-01-01', 2026, 10, 26, '2026-10-15'), 13, '15 of 31 days: 26 x 15 / 31 = 12.6, rounded to 13');
  assert.equal(daysPayableFor('2024-01-01', 2026, 10, 26, '2026-10-01'), 1, 'one day worked');
  assert.equal(daysPayableFor('2024-01-01', 2026, 10, 26, '2026-09-30'), null, 'left the month before: not paid');
  assert.equal(daysPayableFor('2024-01-01', 2026, 10, 26, '2026-11-20'), 26, 'leaves next month: full pay this month');
  assert.equal(daysPayableFor('2026-10-10', 2026, 10, 26, '2026-10-20'), 9, 'joined and left in the same month: 11 of 31 days = 9.2');
  assert.equal(daysPayableFor('2026-10-20', 2026, 10, 26, '2026-10-10'), null, 'a last day before the joining day is not paid');
  assert.equal(daysPayableFor('2024-01-01', 2026, 10, 26, 'garbage'), 26, 'not a real date counts as no date');
  assert.equal(daysPayableFor('2024-01-01', 2026, 10, 26, null), 26);
});
