import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { renderToBuffer } from '@react-pdf/renderer';
import * as XLSX from 'xlsx';
import { PayslipDocument, registerPayslipFonts } from '../../../../payroll-portal/src/lib/payslip/PayslipDocument';
import { summarizePdf } from '../pdfDiagnostics';
import { buildDraftWorkbook, fileNameFor, SHEET_HEADERS } from './draftExcel';
import { recordFromLine, runTotals, TRAVEL_LABEL } from './finalise';
import type { DraftLine, DraftView } from './payrollCalcStore';

const here = path.dirname(fileURLToPath(import.meta.url));
const fontDirectory = path.resolve(here, '../../../../payroll-portal/public/fonts');

const line = (over: Partial<DraftLine> = {}): DraftLine => ({
  id: 1, employeeId: 1, employeeCode: 'S1', employeeName: 'Asha Test', branch: 'Main', monthlyGross: 20000, daysPayable: 26, workingDays: 22,
  leaveLopDays: 1, lateCount: 4, lateLopDays: 0.5, lopDays: 1.5, pfApplicable: true, esiApplicable: true, pwd: false, esiContinue: false, absentDays: 0, absentDates: [], statWages: 12000, otherDeductions: 0,
  basic: 10000, da: 2000, hra: 4000, otherEarnings: 4000, gross: 20000, pfEmployee: 1440, pfEmployer: 1440, esiEmployee: 90, esiEmployer: 390,
  pt: 150, lop: 1363.64, net: 15126.36, editedFields: [], warnings: [], ...over,
});

test('a sheet line becomes a payroll record in the shape an upload produces', () => {
  const r = recordFromLine(line(), { designation: ' Teacher ', email: 'a@example.test', mobile: '+91 98491 36605', joiningDate: '2024-01-01' });
  assert.equal(r.mobileNumber, '9849136605', 'the mobile number is normalised the way an upload does');
  assert.deepEqual([r.designation, r.email, r.joiningDate, r.branch], ['Teacher', 'a@example.test', '2024-01-01', 'Main']);
  assert.deepEqual([r.basic, r.da, r.hra, r.grossSalary, r.netSalary], ['10000.00', '2000.00', '4000.00', '20000.00', '15126.36']);
  assert.deepEqual([r.pfEmployee, r.pfEmployer, r.esiEmployee, r.esiEmployer, r.pt, r.lop, r.otherDeductions], ['1440.00', null, '90.00', null, '150.00', '1363.64', '0.00']);   // the employer's share is part of the CTC, so it is not on the payslip
  assert.equal(r.otherEarnings, null, 'the fourth earning is not "Other Earnings"');
  assert.deepEqual(r.additionalComponents, { [TRAVEL_LABEL]: '4000.00' });
  assert.equal(TRAVEL_LABEL.toLowerCase(), 'travel allowance', 'the exact name the payslip looks for');
});

test('missing or invalid personal details become empty, never invented', () => {
  const r = recordFromLine(line(), { designation: '', email: '  ', mobile: 'not a number', joiningDate: null });
  assert.deepEqual([r.mobileNumber, r.email, r.designation, r.joiningDate], [null, null, null, null]);
  assert.equal(recordFromLine(line(), { designation: null, email: null, mobile: null, joiningDate: null }).mobileNumber, null);
});

test('run totals are worked out like an upload: deductions are the employee PF and ESI, PT, LOP and other deductions', () => {
  const t = runTotals([line(), line({ id: 2, gross: 15000.5, net: 9000.25, pfEmployee: 1080, pfEmployer: 1080, esiEmployee: 67.5, esiEmployer: 292.5, pt: 0, lop: 5769.23, otherDeductions: 10 })]);
  assert.equal(t.totalGross, '35000.50');
  assert.equal(t.totalNet, '24126.61');
  assert.equal(t.totalDeductions, (1440 + 90 + 150 + 1363.64 + 0 + 1080 + 67.5 + 0 + 5769.23 + 10).toFixed(2));
  assert.deepEqual(runTotals([]), { totalGross: '0.00', totalDeductions: '0.00', totalNet: '0.00' });
});

test('the EXISTING payslip renderer makes a valid PDF from a finalised record', async () => {
  const regular = path.join(fontDirectory, 'NotoSans-Regular.ttf');
  const bold = path.join(fontDirectory, 'NotoSans-Bold.ttf');
  assert.ok(existsSync(regular) && existsSync(bold), 'the payslip fonts are present');
  registerPayslipFonts(regular, bold);
  const values = recordFromLine(line(), { designation: 'Teacher', email: null, mobile: '9849136605', joiningDate: '2024-01-01' });
  const pdf = await renderToBuffer(React.createElement(PayslipDocument, {
    record: { id: 1, ...values },
    run: { payrollMonth: 10, payrollYear: 2026 },
    company: { companyName: 'Synthetic School', address: 'Test address' },
  }) as React.ReactElement<any>);
  const summary = summarizePdf(pdf);
  assert.equal(summary.validPdfHeader, true);
  assert.equal(summary.parseError, null);
  assert.ok(summary.textShowOperatorCount > 0 && summary.pageObjectCount >= 1);
});

const view = (lines: DraftLine[], status = 'DRAFT'): DraftView => ({
  draft: {
    id: 5, payMonth: 10, payYear: 2026, status, createdAt: '2026-11-01 10:00', finalisedAt: null, finalisedRunId: null,
    chainLog: [], skipped: [{ employeeCode: 'S9', employeeName: 'Zed', reason: 'No salary set-up yet' }],
    settings: { basicPct: 0.5, daPct: 0.1, hraPct: 0.2, otherPct: 0.2, standardDays: 26, pfEmployeeRate: 0.12, pfEmployerRate: 0.12, pfCap: 25000, esiEmployeeRate: 0.0075, esiEmployerRate: 0.0325, esiCeiling: 21000, esiCeilingPwd: 25000, esiExemptDailyWage: 176, ptSlab1Upper: 15000, ptSlab2Upper: 20000, ptSlab2Amount: 150, ptAboveAmount: 200, latesPerDeduction: 3, lateDeductionDays: 0.5 },
  },
  lines,
  totals: { people: lines.length, monthlyGross: 20000, gross: 20000, pfEmployee: 1440, pfEmployer: 1440, esiEmployee: 90, esiEmployer: 390, pt: 150, lop: 1363.64, otherDeductions: 0, net: 15126.36 },
});

test('the Excel file has the workbook layout on sheet one and the extras on later sheets', () => {
  const book = XLSX.read(buildDraftWorkbook(view([line()]), new Map([[1, '9849136605']])), { type: 'buffer' });
  assert.deepEqual(book.SheetNames, ['Payroll October 2026', 'Summary', 'LOP details', 'Extra earnings', 'Rules used']);
  const grid = XLSX.utils.sheet_to_json<unknown[]>(book.Sheets['Payroll October 2026']!, { header: 1 });
  assert.deepEqual(grid[0], [...SHEET_HEADERS]);
  assert.equal(SHEET_HEADERS.length, 23);
  assert.equal(grid.length, 2, 'a header and one person: no title row and no totals row');
  assert.deepEqual([grid[1]![0], grid[1]![2], grid[1]![8], grid[1]![9], grid[1]![13], grid[1]![22]], ['S1', '9849136605', 'Y', 'Y', 4000, 15126.36]);
  const summary = XLSX.utils.sheet_to_json<unknown[]>(book.Sheets['Summary']!, { header: 1 }).map(r => r.join('|')).join('\n');
  assert.ok(summary.includes('DRAFT: not final') && summary.includes('Total net pay|15126.36') && summary.includes('Zed (S9)|No salary set-up yet'));
  const final = XLSX.read(buildDraftWorkbook(view([line()], 'FINALISED'), new Map()), { type: 'buffer' });
  assert.ok(XLSX.utils.sheet_to_json<unknown[]>(final.Sheets['Summary']!, { header: 1 }).flat().includes('Finalised'));
  const detail = XLSX.utils.sheet_to_json<unknown[]>(book.Sheets['LOP details']!, { header: 1 });
  assert.deepEqual([detail[1]![2], detail[1]![3], detail[1]![4], detail[1]![5]], [1, 4, 0.5, 1.5], 'why the LOP days are what they are');
  assert.equal(fileNameFor(10, 2026), 'Payroll_October_2026.xlsx');
});

test('names that start like a formula are made safe in the Excel file', () => {
  const book = XLSX.read(buildDraftWorkbook(view([line({ employeeName: '=1+1', branch: '@x' })]), new Map()), { type: 'buffer' });
  const grid = XLSX.utils.sheet_to_json<unknown[]>(book.Sheets['Payroll October 2026']!, { header: 1 });
  assert.equal(grid[1]![1], "'=1+1");
  assert.equal(grid[1]![3], "'@x");
});

test('extra earnings go onto the record by name, the net is untouched, and the existing payslip renderer still makes a valid PDF', async () => {
  const withExtras = line({ extras: [{ id: 1, employeeId: 1, label: 'Bonus', amount: 2000, note: null }, { id: 2, employeeId: 1, label: 'Increment arrears', amount: 10000.5, note: 'from June' }], payable: 27126.86 });
  const r = recordFromLine(withExtras, { designation: 'Teacher', email: null, mobile: '9849136605', joiningDate: '2024-01-01' });
  assert.deepEqual(r.additionalComponents, { [TRAVEL_LABEL]: '4000.00', Bonus: '2000.00', 'Increment arrears': '10000.50' });
  assert.equal(r.netSalary, '15126.36', 'the net salary does not include the extras: the payslip adds them "after net pay"');
  assert.equal(r.otherEarnings, null);
  assert.deepEqual(recordFromLine(line(), { designation: null, email: null, mobile: null, joiningDate: null }).additionalComponents, { [TRAVEL_LABEL]: '4000.00' }, 'no extras, nothing extra');

  const regular = path.join(fontDirectory, 'NotoSans-Regular.ttf');
  const bold = path.join(fontDirectory, 'NotoSans-Bold.ttf');
  registerPayslipFonts(regular, bold);
  const pdf = await renderToBuffer(React.createElement(PayslipDocument, {
    record: { id: 1, ...r }, run: { payrollMonth: 10, payrollYear: 2026 }, company: { companyName: 'Synthetic School', address: 'Test address' },
  }) as React.ReactElement<any>);
  const summary = summarizePdf(pdf);
  assert.equal(summary.validPdfHeader, true);
  assert.equal(summary.parseError, null);
  assert.ok(summary.textShowOperatorCount > 0);
});
