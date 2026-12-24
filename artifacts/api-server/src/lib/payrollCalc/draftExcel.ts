import * as XLSX from 'xlsx';
import { safeText } from '../leave/reportExcel';
import type { CalcSettings } from './payrollCalc';
import { monthName, type DraftView } from './payrollCalcStore';

/**
 * The payroll sheet as an Excel file. The first sheet has the same 23 columns, in the same order, as the school's
 * "Payroll Simplified" workbook: a header row, then one row per person, no title and no totals row, so the file can
 * also be uploaded through Upload Payroll. Totals, the people left out and the rules used are on later sheets.
 * All figures are values (the app has already worked them out); text from the database is made safe from formulas.
 */

export const SHEET_HEADERS = [
  'Employee ID', 'Employee Name', 'Mobile', 'Branch', 'Monthly Gross', 'Days Payable', 'Working Days', 'LOP Days', 'PF Applicable (Y/N)', 'ESI Applicable (Y/N)',
  'Basic', 'DA', 'HRA', 'Travel Allowance', 'Gross Salary', 'Employee PF', 'Employer PF', 'Employee ESI', 'Employer ESI', 'PT', 'LOP', 'Other Deductions', 'Net Salary',
] as const;

/** Columns that hold rupee amounts (0-based), shown with two decimals. */
const MONEY_COLUMNS = new Set([4, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22]);
const WIDTHS = [12, 28, 14, 16, 14, 12, 13, 10, 12, 12, 12, 12, 12, 14, 14, 12, 12, 12, 12, 10, 12, 16, 14];

const RULE_LABELS: [keyof CalcSettings, string][] = [
  ['basicPct', 'Basic (share of gross)'], ['daPct', 'DA (share of gross)'], ['hraPct', 'HRA (share of gross)'], ['otherPct', 'Travel / other (share of gross)'],
  ['standardDays', 'Standard days in a month'], ['pfEmployeeRate', 'Employee PF rate'], ['pfEmployerRate', 'Employer PF rate'], ['pfCap', 'PF wage ceiling per month'], ['esiCeiling', 'ESI wage ceiling'], ['esiCeilingPwd', 'ESI wage ceiling (person with a disability)'], ['esiExemptDailyWage', 'No employee ESI at or below a daily wage of'],
  ['esiEmployeeRate', 'Employee ESI rate'], ['esiEmployerRate', 'Employer ESI rate'], ['ptSlab1Upper', 'No PT up to'], ['ptSlab2Upper', 'Middle PT slab up to'],
  ['ptSlab2Amount', 'PT in the middle slab'], ['ptAboveAmount', 'PT above the middle slab'], ['latesPerDeduction', 'Lates that cost pay (0 = no rule)'],
  ['lateDeductionDays', 'Days lost for that many lates'],
];

export function fileNameFor(month: number, year: number): string {
  return `Payroll_${monthName(month, year).replace(/\s+/g, '_')}.xlsx`;
}

function styled(sheet: XLSX.WorkSheet, widths: number[], moneyCols: Set<number>, firstDataRow = 1): void {
  sheet['!cols'] = widths.map(wch => ({ wch }));
  const range = XLSX.utils.decode_range(sheet['!ref'] ?? 'A1');
  for (let r = firstDataRow; r <= range.e.r; r += 1) {
    for (const c of moneyCols) {
      const cell = sheet[XLSX.utils.encode_cell({ r, c })];
      if (cell && cell.t === 'n') cell.z = '#,##0.00';
    }
  }
}

export function buildDraftWorkbook(view: DraftView, mobiles: Map<number, string | null>): Buffer {
  const { draft, lines, totals } = view;
  const label = monthName(draft.payMonth, draft.payYear);
  const wb = XLSX.utils.book_new();

  // 1. The sheet, laid out like the workbook.
  const rows: (string | number)[][] = [[...SHEET_HEADERS]];
  for (const l of lines) {
    rows.push([
      safeText(l.employeeCode), safeText(l.employeeName), safeText(mobiles.get(l.employeeId) ?? ''), safeText(l.branch ?? ''),
      l.monthlyGross, l.daysPayable, l.workingDays, l.lopDays, l.pfApplicable ? 'Y' : 'N', l.esiApplicable ? 'Y' : 'N',
      l.basic, l.da, l.hra, l.otherEarnings, l.gross, l.pfEmployee, l.pfEmployer, l.esiEmployee, l.esiEmployer, l.pt, l.lop, l.otherDeductions, l.net,
    ]);
  }
  const main = XLSX.utils.aoa_to_sheet(rows);
  styled(main, WIDTHS, MONEY_COLUMNS);
  XLSX.utils.book_append_sheet(wb, main, `Payroll ${label}`.slice(0, 31));

  // 2. Totals and who was left out.
  const summary: (string | number)[][] = [
    [`Payroll for ${label}`], [draft.status === 'FINALISED' ? 'Finalised' : 'DRAFT: not final, amounts may still change'], [`Calculated ${draft.createdAt}`], [],
    ['People paid', totals.people], ['Total monthly gross', totals.monthlyGross], ['Total gross salary', totals.gross], ['Total employee PF', totals.pfEmployee],
    ['Total employer PF', totals.pfEmployer], ['Total employee ESI', totals.esiEmployee], ['Total employer ESI', totals.esiEmployer], ['Total PT', totals.pt],
    ['Total LOP', totals.lop], ['Total other deductions', totals.otherDeductions], ['Total net pay', totals.net],
    ['Total extra earnings (added after net pay)', totals.extras ?? 0], ['Total payable (net pay + extra earnings)', totals.payable ?? totals.net],
  ];
  if (draft.skipped.length > 0) {
    summary.push([], ['Not on the sheet', 'Reason']);
    for (const s of draft.skipped) summary.push([safeText(`${s.employeeName} (${s.employeeCode})`), safeText(s.reason)]);
  }
  const sum = XLSX.utils.aoa_to_sheet(summary);
  sum['!cols'] = [{ wch: 34 }, { wch: 40 }];
  styled(sum, [34, 40], new Set([1]), 4);
  XLSX.utils.book_append_sheet(wb, sum, 'Summary');

  // 3. Why each person's LOP days are what they are.
  const detail: (string | number)[][] = [['Employee ID', 'Employee Name', 'Unpaid leave days', 'Days lost for permissions over the free time', 'Lates', 'Days lost for lates', 'LOP days used', 'Corrected by hand', 'Notes']];
  for (const l of lines) {
    detail.push([safeText(l.employeeCode), safeText(l.employeeName), l.leaveLopDays, l.permissionLopDays ?? 0, l.lateCount, l.lateLopDays, l.lopDays, safeText(l.editedFields.join(', ')), safeText(l.warnings.join('. '))]);
  }
  const det = XLSX.utils.aoa_to_sheet(detail);
  det['!cols'] = [{ wch: 12 }, { wch: 28 }, { wch: 16 }, { wch: 22 }, { wch: 8 }, { wch: 18 }, { wch: 14 }, { wch: 24 }, { wch: 60 }];
  XLSX.utils.book_append_sheet(wb, det, 'LOP details');

  // 4. Bonus, incentive, arrears and so on: paid on top of the net pay (the payslip says "added after net pay").
  const extraRows: (string | number)[][] = [['Employee ID', 'Employee Name', 'Earning', 'Amount', 'Net pay', 'Total payable', 'Note']];
  for (const l of lines) {
    for (const e of l.extras ?? []) extraRows.push([safeText(l.employeeCode), safeText(l.employeeName), safeText(e.label), e.amount, l.net, l.payable ?? l.net, safeText(e.note ?? '')]);
  }
  const ex = XLSX.utils.aoa_to_sheet(extraRows);
  styled(ex, [12, 28, 24, 14, 14, 16, 40], new Set([3, 4, 5]));
  XLSX.utils.book_append_sheet(wb, ex, 'Extra earnings');

  // 4b. What each person's "Other deductions" is made of: the named ones, and anything typed in without a name.
  const dedRows: (string | number)[][] = [['Employee ID', 'Employee Name', 'Deduction', 'Amount', 'Total other deductions', 'Note']];
  for (const l of lines) {
    const named = l.deductions ?? [];
    for (const d of named) dedRows.push([safeText(l.employeeCode), safeText(l.employeeName), safeText(d.label), d.amount, l.otherDeductions, safeText(d.note ?? '')]);
    const rest = Math.round((l.otherDeductions - named.reduce((t, d) => t + d.amount, 0)) * 100) / 100;
    if (rest > 0) dedRows.push([safeText(l.employeeCode), safeText(l.employeeName), 'Not named', rest, l.otherDeductions, '']);
  }
  const ded = XLSX.utils.aoa_to_sheet(dedRows);
  styled(ded, [12, 28, 24, 14, 22, 40], new Set([3, 4]));
  XLSX.utils.book_append_sheet(wb, ded, 'Other deductions');

  // 5. The rules this sheet used.
  const rules: (string | number)[][] = [['Rule', 'Value']];
  for (const [key, text] of RULE_LABELS) rules.push([text, draft.settings[key]]);
  const rs = XLSX.utils.aoa_to_sheet(rules);
  rs['!cols'] = [{ wch: 36 }, { wch: 14 }];
  XLSX.utils.book_append_sheet(wb, rs, 'Rules used');

  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
}
