/**
 * The payroll calculation, as pure functions (no database, no clock). It follows the "AP Payroll with Ceilings"
 * workbook, so the app and the workbook give the same figures:
 *
 *   The amount set up for a person is their monthly CTC. From it the full-month gross is worked back, so that
 *   gross + employer PF + employer ESI = CTC (PF and ESI have ceilings, so the back-working has two cases).
 *   attendance        = days present / working days, never more than 1; days present = working days - LOP days
 *   each earning      = ROUND(full-month gross x its share x attendance, 0)
 *   statutory wages   = Basic + DA + whatever of (HRA + other) is more than half of the earned gross
 *   PF (each side)    = ROUND(MIN(statutory wages, PF wage ceiling) x rate, 0)            when PF applies
 *   ESI               = statutory wages x rate, rounded UP; only when the full-month statutory wages are within the
 *                       ESI ceiling (higher for a person with a disability) or the person is continuing in ESI;
 *                       the employee share is nil when the daily wage is at or below the exempt limit
 *   PT                = by slab, on the earned gross
 *   net               = earned gross - employee PF - employee ESI - PT - other deductions
 *   The employer's PF and ESI are never taken from the employee: they are part of the CTC.
 *
 * For people who joined or left in the month, "days payable" (out of the standard days) first cuts the month to the
 * days they were employed. In the amounts: gross = pay for the days employed, lop = what absence takes off it, so
 * gross - lop is the earned gross.
 */

export interface CalcSettings {
  basicPct: number; daPct: number; hraPct: number; otherPct: number;
  standardDays: number;
  pfEmployeeRate: number; pfEmployerRate: number;
  /** The most wages PF is worked on in a month (the statutory ceiling). */
  pfCap: number;
  esiEmployeeRate: number; esiEmployerRate: number;
  /** ESI applies when the full-month statutory wages are within this (the second figure for a person with a disability). */
  esiCeiling: number; esiCeilingPwd: number;
  /** A person whose average daily wage is at or below this pays no employee ESI (the employer still pays). */
  esiExemptDailyWage: number;
  ptSlab1Upper: number; ptSlab2Upper: number; ptSlab2Amount: number; ptAboveAmount: number;
  /** Every N valid late check-ins in a month cost `lateDeductionDays`. 0 switches the late rule off. */
  latesPerDeduction: number; lateDeductionDays: number;
}

export interface LineInputs {
  /** The monthly CTC set up for the person (the name is kept from the earlier version of the sheet). */
  monthlyGross: number;
  /** Out of the standard days: fewer than the standard days for someone who joined or left in the month. */
  daysPayable: number;
  workingDays: number;
  /** Days of pay lost: absent days, approved unpaid leave and the late rule, or whatever an admin corrected it to. */
  lopDays: number;
  /** In EPFO (PF applies). */
  pfApplicable: boolean;
  /** ESI may apply to this person (it still depends on the ceiling). False switches ESI off for them. */
  esiApplicable: boolean;
  /** A person with a disability: the higher ESI ceiling. */
  pwd?: boolean;
  /** Already covered by ESI from before: stays covered even above the ceiling. */
  esiContinue?: boolean;
  otherDeductions: number;
}

export interface LineAmounts {
  /** The full-month earnings, worked from the CTC and cut to the days employed. */
  basic: number; da: number; hra: number; otherEarnings: number; gross: number;
  pfEmployee: number; pfEmployer: number; esiEmployee: number; esiEmployer: number;
  pt: number; lop: number; otherDeductions: number; net: number;
  /** The wages PF and ESI were worked on (after absence). */
  statWages: number;
  /** The amounts actually earned this month (after attendance), and the days the person was present. */
  earnedBasic: number; earnedDa: number; earnedHra: number; earnedOther: number; earnedGross: number; daysPresent: number;
  /** Whether ESI applied to this person this month. */
  esiCovered: boolean;
  warnings: string[];
}

/** Two decimals, halves rounded up (paise). */
export const round2 = (value: number): number => Math.round((value + Number.EPSILON) * 100) / 100;

/** Excel's ROUND(x, 0): halves go away from zero. */
const roundWhole = (value: number): number => Math.sign(value) * Math.round(Math.abs(value));

/** Excel's ROUNDUP(x, 0) for a positive number, ignoring floating-point dust. */
const roundUp = (value: number): number => Math.ceil(value - 1e-9);

/** The share of a full-month gross that counts as statutory wages: Basic + DA + the part of HRA and other above half. */
const statutoryShare = (s: CalcSettings): number => s.basicPct + s.daPct + Math.max(0, s.hraPct + s.otherPct - 0.5 * (s.basicPct + s.daPct + s.hraPct + s.otherPct));

/** Work the full-month gross back from the CTC, with or without ESI (the employer's ESI is part of the CTC). */
function grossFromCtc(ctc: number, share: number, pfOn: boolean, esiOn: boolean, s: CalcSettings): number {
  const esi = esiOn ? s.esiEmployerRate : 0;
  const pf = pfOn ? s.pfEmployerRate : 0;
  const uncapped = ctc / (1 + share * esi + share * pf);
  if (!pfOn || share * uncapped <= s.pfCap) return uncapped;
  // Above the ceiling the employer's PF is a fixed amount, so only the ESI part scales.
  return (ctc - pf * s.pfCap) / (1 + share * esi);
}

export function calculateLine(input: LineInputs, s: CalcSettings): LineAmounts {
  const warnings: string[] = [];
  const share = statutoryShare(s);
  const ctc = input.monthlyGross;

  // ESI covers the person when their full-month statutory wages are within the ceiling, or they are continuing.
  const withEsi = grossFromCtc(ctc, share, input.pfApplicable, true, s);
  const ceiling = input.pwd ? s.esiCeilingPwd : s.esiCeiling;
  const esiCovered = input.esiApplicable && (Boolean(input.esiContinue) || share * withEsi <= ceiling);
  const fullGross = round2(esiCovered ? withEsi : grossFromCtc(ctc, share, input.pfApplicable, false, s));

  let lopDays = input.lopDays;
  if (lopDays < 0) { lopDays = 0; warnings.push('LOP days cannot be negative; 0 used'); }
  if (lopDays > 0 && input.workingDays <= 0) {
    lopDays = 0; warnings.push('There are no working days this month, so LOP could not be worked out');
  } else if (lopDays > input.workingDays) {
    lopDays = input.workingDays; warnings.push(`LOP days are more than the ${input.workingDays} working days; capped`);
  }
  // With no working days known there is nothing to measure absence against: pay in full and say so (never pay nothing by accident).
  const noCalendar = input.workingDays <= 0;
  if (noCalendar && lopDays === 0) warnings.push('There are no working days this month, so absence could not be worked out');
  const daysPresent = noCalendar ? s.standardDays : Math.max(0, input.workingDays - lopDays);
  const attendance = noCalendar ? 1 : Math.min(daysPresent / input.workingDays, 1);
  const employed = s.standardDays > 0 ? Math.min(input.daysPayable / s.standardDays, 1) : 0;

  const earn = (pct: number, factor: number): number => roundWhole(fullGross * pct * factor);
  const basic = earn(s.basicPct, employed); const da = earn(s.daPct, employed); const hra = earn(s.hraPct, employed); const otherEarnings = earn(s.otherPct, employed);
  const gross = basic + da + hra + otherEarnings;
  const eBasic = earn(s.basicPct, employed * attendance); const eDa = earn(s.daPct, employed * attendance);
  const eHra = earn(s.hraPct, employed * attendance); const eOther = earn(s.otherPct, employed * attendance);
  const earned = eBasic + eDa + eHra + eOther;
  const statWages = roundWhole(eBasic + eDa + Math.max(0, eHra + eOther - 0.5 * earned));

  const pfBase = Math.min(statWages, s.pfCap);
  const pfEmployee = input.pfApplicable ? roundWhole(pfBase * s.pfEmployeeRate) : 0;
  const pfEmployer = input.pfApplicable ? roundWhole(pfBase * s.pfEmployerRate) : 0;
  const dailyWage = daysPresent > 0 ? statWages / daysPresent : 0;
  const esiEmployee = esiCovered && dailyWage > s.esiExemptDailyWage ? roundUp(statWages * s.esiEmployeeRate) : 0;
  const esiEmployer = esiCovered ? roundUp(statWages * s.esiEmployerRate) : 0;
  const pt = earned <= s.ptSlab1Upper ? 0 : earned <= s.ptSlab2Upper ? s.ptSlab2Amount : s.ptAboveAmount;

  const lop = gross - earned;
  const otherDeductions = round2(input.otherDeductions);
  const net = round2(earned - pfEmployee - esiEmployee - pt - otherDeductions);
  if (net < 0) warnings.push('Net pay is negative: the deductions are more than the pay');
  if (input.daysPayable <= 0) warnings.push('Days payable is 0');
  return {
    basic, da, hra, otherEarnings, gross, pfEmployee, pfEmployer, esiEmployee, esiEmployer, pt, lop: round2(lop), otherDeductions, net,
    statWages, esiCovered, warnings,
    earnedBasic: eBasic, earnedDa: eDa, earnedHra: eHra, earnedOther: eOther, earnedGross: earned, daysPresent,
  };
}

/** Days of pay lost to lates: every `latesPerDeduction` lates cost `lateDeductionDays`. Fewer than that cost nothing. */
export function lateLopDays(lateCount: number, s: Pick<CalcSettings, 'latesPerDeduction' | 'lateDeductionDays'>): number {
  if (s.latesPerDeduction <= 0 || s.lateDeductionDays <= 0 || lateCount <= 0) return 0;
  return round2(Math.floor(lateCount / s.latesPerDeduction) * s.lateDeductionDays);
}

const daysInMonth = (year: number, month: number): number => new Date(Date.UTC(year, month, 0)).getUTCDate();

function parseDay(value: string | null): { key: number; day: number } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value ?? '');
  if (!match) return null;
  const [y, m, d] = [Number(match[1]), Number(match[2]), Number(match[3])];
  if (m < 1 || m > 12 || d < 1 || d > daysInMonth(y, m)) return null;
  return { key: y * 12 + m, day: d };
}

/**
 * Days payable: the standard days for everyone, except someone who joined or left during the month, who is paid for the
 * share of the month they were employed (the days from the joining date to the last working day, rounded to a whole
 * day). A date that is not a real date counts as no date. Someone who joins after the month, or whose last working day
 * was before it, is not paid for it (null).
 */
export function daysPayableFor(
  joiningDate: string | null, year: number, month: number, standardDays: number, lastWorkingDay: string | null = null,
): number | null {
  const target = year * 12 + month;
  const length = daysInMonth(year, month);
  let first = 1;
  let last = length;
  const joined = parseDay(joiningDate);
  if (joined) {
    if (joined.key > target) return null;
    if (joined.key === target) first = joined.day;
  }
  const left = parseDay(lastWorkingDay);
  if (left) {
    if (left.key < target) return null;
    if (left.key === target) last = left.day;
  }
  if (last < first) return null;
  if (first === 1 && last === length) return standardDays;
  return Math.round((standardDays * (last - first + 1)) / length);
}
