import assert from 'node:assert/strict';
import test from 'node:test';
import { calculateLine, daysPayableFor, lateLopDays, round2, type CalcSettings, type LineInputs } from './payrollCalc';

/** The values on the Settings sheet of the "AP Payroll with Ceilings" workbook. */
const S: CalcSettings = {
  basicPct: 0.5, daPct: 0.1, hraPct: 0.2, otherPct: 0.2, standardDays: 26,
  pfEmployeeRate: 0.12, pfEmployerRate: 0.12, pfCap: 25000, esiEmployeeRate: 0.0075, esiEmployerRate: 0.0325,
  esiCeiling: 21000, esiCeilingPwd: 25000, esiExemptDailyWage: 176,
  ptSlab1Upper: 15000, ptSlab2Upper: 20000, ptSlab2Amount: 150, ptAboveAmount: 200,
  latesPerDeduction: 3, lateDeductionDays: 0.5,
};
const line = (over: Partial<LineInputs>): LineInputs => ({
  monthlyGross: 15000, daysPayable: 26, workingDays: 22, lopDays: 0, pfApplicable: true, esiApplicable: true, otherDeductions: 0, ...over,
});
const pick = (r: ReturnType<typeof calculateLine>) => [r.gross, r.lop, r.statWages, r.pfEmployee, r.pfEmployer, r.esiEmployee, r.esiEmployer, r.pt, r.net];

// The next four lines are the rows of the workbook, worked out there by its own formulas.
test('a full month matches the workbook: CTC 15,000 gives gross 13,743 and net 12,692', () => {
  const r = calculateLine(line({}), S);
  assert.deepEqual([r.basic, r.da, r.hra, r.otherEarnings], [6871, 1374, 2749, 2749]);
  assert.deepEqual(pick(r), [13743, 0, 8245, 989, 989, 62, 268, 0, 12692]);
  assert.equal(r.gross - r.lop + r.pfEmployer + r.esiEmployer, 15000, 'gross + employer PF + employer ESI is the CTC');
  assert.deepEqual(r.warnings, []);
});

test('two days of LOP cut every earning, and PF and ESI follow the reduced wages', () => {
  const r = calculateLine(line({ lopDays: 2 }), S);
  assert.deepEqual(pick(r), [13743, 1249, 7496, 900, 900, 57, 244, 0, 11537]);   // earned gross 12,494
});

test('a higher CTC pays the top PT and still reconciles to the CTC', () => {
  const r = calculateLine(line({ monthlyGross: 30000 }), S);
  assert.deepEqual(pick(r), [27486, 0, 16492, 1979, 1979, 124, 536, 200, 25183]);
  assert.ok(Math.abs(r.gross + r.pfEmployer + r.esiEmployer - 30000) <= 1);
});

test('19 days of LOP no longer gives a negative net: the absence is taken once', () => {
  const r = calculateLine(line({ lopDays: 19 }), S);
  assert.deepEqual(pick(r), [13743, 11869, 1124, 135, 135, 9, 37, 0, 1730]);
});

test('PF is worked on at most the wage ceiling; above it the employer PF is fixed and the CTC still reconciles', () => {
  const r = calculateLine(line({ monthlyGross: 80000 }), S);
  assert.equal(r.pfEmployee, 3000);
  assert.equal(r.pfEmployer, 3000);
  assert.equal(r.esiCovered, false, 'statutory wages are far above the ESI ceiling');
  assert.deepEqual([r.esiEmployee, r.esiEmployer], [0, 0]);
  assert.equal(r.pt, 200);
  assert.ok(Math.abs(r.gross + r.pfEmployer - 80000) <= 1);
});

test('ESI stops above the ceiling unless the person is continuing, and the disability ceiling is higher', () => {
  const high = calculateLine(line({ monthlyGross: 40000 }), S);
  assert.equal(high.esiCovered, false);
  const continuing = calculateLine(line({ monthlyGross: 40000, esiContinue: true }), S);
  assert.equal(continuing.esiCovered, true);
  assert.ok(continuing.esiEmployer > 0);
  // A CTC of 42,000 gives statutory wages of about 23,000: above 21,000 but within 25,000 for a person with a disability.
  const between = calculateLine(line({ monthlyGross: 42000 }), S);
  assert.equal(between.esiCovered, false);
  assert.equal(calculateLine(line({ monthlyGross: 42000, pwd: true }), S).esiCovered, true);
});

test('ESI can be switched off, and PF off means no PF at all', () => {
  const noEsi = calculateLine(line({ esiApplicable: false }), S);
  assert.deepEqual([noEsi.esiEmployee, noEsi.esiEmployer], [0, 0]);
  assert.ok(Math.abs(noEsi.gross + noEsi.pfEmployer - 15000) <= 1, 'without ESI the whole CTC is gross + employer PF');
  const noPf = calculateLine(line({ pfApplicable: false, otherDeductions: 500 }), S);
  assert.deepEqual([noPf.pfEmployee, noPf.pfEmployer], [0, 0]);
  assert.equal(noPf.net, round2(noPf.gross - noPf.esiEmployee - noPf.pt - 500));
});

test('a low daily wage pays no employee ESI, but the employer still pays', () => {
  const r = calculateLine(line({ monthlyGross: 6000 }), S);   // statutory wages of about 3,300 over 22 days: 150 a day
  assert.equal(r.esiEmployee, 0);
  assert.ok(r.esiEmployer > 0);
});

test('someone who joined mid-month: the days employed cut the earnings first', () => {
  const r = calculateLine(line({ daysPayable: 13 }), S);   // 13 of 26 standard days
  assert.equal(r.gross, 6871);   // each earning is half of the full month, rounded to the rupee
  assert.equal(r.lop, 0, 'not being employed is not LOP');
});

test('PT looks at the earned gross, at the slab edges', () => {
  // A CTC that gives a gross of exactly the edges is hard to hit, so check either side of an edge.
  assert.equal(calculateLine(line({ monthlyGross: 16000, pfApplicable: false, esiApplicable: false }), S).pt, 150);
  assert.equal(calculateLine(line({ monthlyGross: 14000, pfApplicable: false, esiApplicable: false }), S).pt, 0);
  assert.equal(calculateLine(line({ monthlyGross: 22000, pfApplicable: false, esiApplicable: false }), S).pt, 200);
  // Absence can bring the earned gross under a slab.
  assert.equal(calculateLine(line({ monthlyGross: 22000, pfApplicable: false, esiApplicable: false, lopDays: 11 }), S).pt, 0);
});

test('every amount has at most two decimals, and the rows add up to the net exactly', () => {
  for (const ctc of [10001, 13333, 17777, 19999.99, 23456.78, 41234.5, 75000]) {
    for (const lopDays of [0, 0.5, 1, 3.5, 21]) {
      const r = calculateLine(line({ monthlyGross: ctc, lopDays, daysPayable: 24 }), S);
      for (const v of [r.basic, r.da, r.hra, r.otherEarnings, r.gross, r.pfEmployee, r.pfEmployer, r.esiEmployee, r.esiEmployer, r.pt, r.lop, r.net]) {
        assert.equal(round2(v), v, `${v} has more than two decimals`);
      }
      assert.equal(r.basic + r.da + r.hra + r.otherEarnings, r.gross);
      assert.equal(round2(r.gross - r.lop - r.pfEmployee - r.esiEmployee - r.pt - r.otherDeductions), r.net);
      assert.ok(r.lop >= 0, 'absence never adds pay');
    }
  }
});

test('LOP more than the working days is capped, and a month with no working days has no LOP', () => {
  const capped = calculateLine(line({ lopDays: 30 }), S);
  assert.equal(capped.lop, capped.gross, 'every day lost: nothing earned');
  assert.ok(capped.warnings.some(w => w.includes('capped')));
  const none = calculateLine(line({ workingDays: 0, lopDays: 2 }), S);
  assert.equal(none.lop, 0, 'with no working days known, nobody is paid nothing by accident');
  assert.ok(none.warnings.length > 0);
  assert.equal(none.net, calculateLine(line({}), S).net);
  assert.equal(calculateLine(line({ lopDays: -1 }), S).lop, 0);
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
