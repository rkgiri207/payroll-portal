/**
 * The payroll calculation, as pure functions (no database, no clock). It follows the formulas of the
 * "Payroll Simplified" workbook line for line, so the app and the workbook give the same figures:
 *
 *   each component  = ROUND(monthly gross x its share, 0) / standard days x days payable
 *   employee / employer PF = MIN(ROUND((basic + DA) x rate, 0), cap)        when PF applies
 *   employee / employer ESI = (basic + DA) x rate                            when ESI applies
 *   LOP             = gross / working days x LOP days
 *   PT              = by slab, on gross after LOP
 *   net             = gross - LOP - employee PF - employer PF - employee ESI - employer ESI - PT - other deductions
 *
 * Every amount is then kept to two decimals (paise) and the net is worked out from those rounded
 * amounts, so the rows on screen and on the payslip always add up exactly.
 */

export interface CalcSettings {
  basicPct: number; daPct: number; hraPct: number; otherPct: number;
  standardDays: number;
  pfEmployeeRate: number; pfEmployerRate: number; pfCap: number;
  esiEmployeeRate: number; esiEmployerRate: number;
  ptSlab1Upper: number; ptSlab2Upper: number; ptSlab2Amount: number; ptAboveAmount: number;
  /** Every N valid late check-ins in a month cost `lateDeductionDays`. 0 switches the late rule off. */
  latesPerDeduction: number; lateDeductionDays: number;
}

export interface LineInputs {
  monthlyGross: number;
  daysPayable: number;
  workingDays: number;
  /** Days of pay lost: approved unpaid leave plus the late rule, or whatever an admin corrected it to. */
  lopDays: number;
  pfApplicable: boolean;
  esiApplicable: boolean;
  otherDeductions: number;
}

export interface LineAmounts {
  basic: number; da: number; hra: number; otherEarnings: number; gross: number;
  pfEmployee: number; pfEmployer: number; esiEmployee: number; esiEmployer: number;
  pt: number; lop: number; otherDeductions: number; net: number;
  warnings: string[];
}

/** Two decimals, halves rounded up (paise). */
export const round2 = (value: number): number => Math.round((value + Number.EPSILON) * 100) / 100;

/** Excel's ROUND(x, 0): halves go away from zero. */
const roundWhole = (value: number): number => Math.sign(value) * Math.round(Math.abs(value));

export function calculateLine(input: LineInputs, s: CalcSettings): LineAmounts {
  const warnings: string[] = [];
  const part = (share: number): number => (roundWhole(input.monthlyGross * share) / s.standardDays) * input.daysPayable;

  const basicRaw = part(s.basicPct);
  const daRaw = part(s.daPct);
  const hraRaw = part(s.hraPct);
  const otherRaw = part(s.otherPct);
  const grossRaw = basicRaw + daRaw + hraRaw + otherRaw;

  const pfBase = basicRaw + daRaw;
  const pfEmployee = input.pfApplicable ? Math.min(roundWhole(pfBase * s.pfEmployeeRate), s.pfCap) : 0;
  const pfEmployer = input.pfApplicable ? Math.min(roundWhole(pfBase * s.pfEmployerRate), s.pfCap) : 0;
  const esiEmployee = input.esiApplicable ? pfBase * s.esiEmployeeRate : 0;
  const esiEmployer = input.esiApplicable ? pfBase * s.esiEmployerRate : 0;

  let lopDays = input.lopDays;
  if (lopDays < 0) { lopDays = 0; warnings.push('LOP days cannot be negative; 0 used'); }
  if (lopDays > 0 && input.workingDays <= 0) {
    lopDays = 0; warnings.push('There are no working days this month, so LOP could not be worked out');
  } else if (lopDays > input.workingDays) {
    lopDays = input.workingDays; warnings.push(`LOP days are more than the ${input.workingDays} working days; capped`);
  }
  const lopRaw = input.workingDays > 0 ? (grossRaw / input.workingDays) * lopDays : 0;

  const ptBase = grossRaw - lopRaw;
  const ptRaw = ptBase <= s.ptSlab1Upper ? 0 : ptBase <= s.ptSlab2Upper ? s.ptSlab2Amount : s.ptAboveAmount;

  const basic = round2(basicRaw); const da = round2(daRaw); const hra = round2(hraRaw); const otherEarnings = round2(otherRaw);
  const gross = round2(basic + da + hra + otherEarnings);
  const out = {
    pfEmployee: round2(pfEmployee), pfEmployer: round2(pfEmployer), esiEmployee: round2(esiEmployee), esiEmployer: round2(esiEmployer),
    pt: round2(ptRaw), lop: round2(lopRaw), otherDeductions: round2(input.otherDeductions),
  };
  const net = round2(gross - out.lop - out.pfEmployee - out.pfEmployer - out.esiEmployee - out.esiEmployer - out.pt - out.otherDeductions);
  if (net < 0) warnings.push('Net pay is negative: the deductions are more than the pay');
  if (input.daysPayable <= 0) warnings.push('Days payable is 0');
  return { basic, da, hra, otherEarnings, gross, ...out, net, warnings };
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
