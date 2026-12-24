import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderToStaticMarkup } from 'react-dom/server';
import { calcKeys, type CalcSettings, type DraftLine, type DraftView } from './api';
import { daysText, editedText, editFormOf, fromForm, monthLabel, patchFromForm, previousMonth, rupees, toForm, yearChoices } from './helpers';
import PayrollCalcPage from './index';
import { SheetTable } from './sheet-tab';
import { WarningsSection } from './warnings-section';

(globalThis as { React?: typeof React }).React = React;

const SETTINGS: CalcSettings = {
  basicPct: 0.5, daPct: 0.1, hraPct: 0.2, otherPct: 0.2, standardDays: 26, pfEmployeeRate: 0.12, pfEmployerRate: 0.12, pfCap: 25000,
  esiEmployeeRate: 0.0075, esiEmployerRate: 0.0325, esiCeiling: 21000, esiCeilingPwd: 25000, esiExemptDailyWage: 176, ptSlab1Upper: 15000, ptSlab2Upper: 20000, ptSlab2Amount: 150, ptAboveAmount: 200,
  latesPerDeduction: 3, lateDeductionDays: 0.5,
};

const line = (over: Partial<DraftLine> = {}): DraftLine => ({
  id: 1, employeeId: 1, employeeCode: 'S1', employeeName: 'Asha', branch: 'Main', monthlyGross: 20000, daysPayable: 26, workingDays: 22,
  leaveLopDays: 1, lateCount: 4, lateLopDays: 0.5, lopDays: 1.5, pfApplicable: true, esiApplicable: true, pwd: false, esiContinue: false, absentDays: 0, absentDates: [], statWages: 12000, otherDeductions: 0,
  basic: 10000, da: 2000, hra: 4000, otherEarnings: 4000, gross: 20000, pfEmployee: 1440, pfEmployer: 1440, esiEmployee: 90, esiEmployer: 390,
  pt: 150, lop: 1363.64, net: 15126.36, editedFields: [], warnings: [], ...over,
});

const view = (lines: DraftLine[], status = 'DRAFT'): DraftView => ({
  draft: {
    id: 5, payMonth: 10, payYear: 2026, status, createdAt: '2026-11-01 10:00', finalisedAt: null, finalisedRunId: null, settings: SETTINGS,
    chainLog: [{ step: 1, title: 'Read the payroll rules', detail: 'PF capped at 3000.' }, { step: 2, title: 'Find who is paid', detail: '1 active person.' }],
    skipped: [{ employeeCode: 'S9', employeeName: 'Zed', reason: 'No salary set-up yet' }],
  },
  lines,
  totals: {
    people: lines.length, monthlyGross: 20000, gross: 20000, pfEmployee: 1440, pfEmployer: 1440, esiEmployee: 90, esiEmployer: 390, pt: 150, lop: 1363.64, otherDeductions: 0, net: 15126.36,
  },
});

test('money is shown with two decimals and Indian grouping', () => {
  assert.equal(rupees(1234567.5), '12,34,567.50');
  assert.equal(rupees(0), '0.00');
  assert.equal(rupees(15126.36), '15,126.36');
  assert.equal(daysText(1.5), '1.5');
  assert.equal(daysText(13), '13');
});

test('the default month is last month, including across a year end', () => {
  assert.deepEqual(previousMonth(new Date(2026, 10, 30)), { month: 10, year: 2026 });
  assert.deepEqual(previousMonth(new Date(2027, 0, 5)), { month: 12, year: 2026 });
  assert.deepEqual(previousMonth(new Date(2026, 11, 1)), { month: 11, year: 2026 });
  assert.deepEqual(yearChoices(new Date(2026, 5, 1)), [2026, 2025, 2024]);
  assert.equal(monthLabel(10, 2026), 'October 2026');
});

test('rules are typed as percentages and sent as fractions, without drifting', () => {
  const form = toForm(SETTINGS);
  assert.equal(form.pfEmployeeRate, '12');
  assert.equal(form.esiEmployeeRate, '0.75');
  assert.equal(form.esiEmployerRate, '3.25');
  assert.equal(form.pfCap, '25000');
  const back = fromForm(form);
  assert.ok(back.ok);
  if (back.ok) assert.deepEqual(back.value, SETTINGS);
  assert.ok(fromForm({ ...form, hraPct: '30' }).ok === false, 'a split over 100% is refused');
  const nonsense = fromForm({ ...form, pfCap: 'lots' });
  assert.ok(!nonsense.ok && nonsense.error.includes('PF wage ceiling'));
  const empty = fromForm({ ...form, standardDays: '  ' });
  assert.ok(!empty.ok);
  const other = fromForm({ ...form, basicPct: '40', daPct: '20' });
  assert.ok(other.ok && other.value.basicPct === 0.4 && other.value.daPct === 0.2);
});

test('a correction sends only what changed', () => {
  const l = line();
  const form = editFormOf(l);
  assert.deepEqual(patchFromForm(form, l), { ok: false, error: 'Nothing was changed' });
  const changed = patchFromForm({ ...form, otherDeductions: '500', lopDays: '2', pfApplicable: false, reason: ' advance ' }, l);
  assert.ok(changed.ok);
  if (changed.ok) assert.deepEqual(changed.patch, { otherDeductions: 500, lopDays: 2, pfApplicable: false, reason: 'advance' });
  const bad = patchFromForm({ ...form, lopDays: 'x' }, l);
  assert.ok(!bad.ok && bad.error.includes('LOP days'));
  assert.ok(!patchFromForm({ ...form, monthlyGross: '-5' }, l).ok);
  assert.equal(editedText(['lopDays', 'pfApplicable', 'other']), 'LOP days, PF, other');
});

test('the sheet lists every person with their amounts, a total row, and notes', () => {
  const html = renderToStaticMarkup(
    <SheetTable view={view([line({ warnings: ['No campus or attendance set-up: working days are an assumption'], editedFields: ['lopDays'] }), line({ id: 2, employeeCode: 'S2', employeeName: 'Bala', net: -50 })])} canEdit onEdit={() => {}} />,
  );
  assert.ok(html.includes('Asha') && html.includes('Bala') && html.includes('S1') && html.includes('Main'));
  assert.ok(html.includes('15,126.36'), 'net pay');
  assert.ok(html.includes('1,363.64'), 'LOP amount');
  assert.ok(html.includes('Total (2 people)'));
  assert.ok(html.includes('working days are an assumption'), 'the note is available');
  assert.ok(html.includes('Edited') && html.includes('Corrected: LOP days'));
  assert.ok(html.includes('Absent 0 + unpaid leave 1 + lates 0.5 (4 lates)'), 'the LOP days explain themselves');
  assert.ok(html.includes('text-destructive'), 'a negative net is highlighted');
  assert.equal((html.match(/aria-label="Edit /g) ?? []).length, 2, 'every line has an edit button');
});

test('a finalised sheet has no edit buttons', () => {
  const html = renderToStaticMarkup(<SheetTable view={view([line()], 'FINALISED')} canEdit={false} onEdit={() => {}} />);
  assert.ok(!html.includes('aria-label="Edit '));
});

function page(role: 'DIRECTOR' | 'ADMIN') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(calcKeys.me, { role });
  client.setQueryData(calcKeys.drafts, []);
  return renderToStaticMarkup(<QueryClientProvider client={client}><PayrollCalcPage /></QueryClientProvider>);
}

test('the Director sees the Generate button; an Admin is told only the Director can', () => {
  const director = page('DIRECTOR');
  assert.ok(director.includes('data-testid="generate-payroll"') && director.includes('Generate payroll'));
  assert.ok(director.includes('Payroll sheet') && director.includes('Salary set-up') && director.includes('Rules'));
  assert.ok(director.includes('nothing is paid until you say so'));
  const admin = page('ADMIN');
  assert.ok(!admin.includes('data-testid="generate-payroll"'));
  assert.ok(admin.includes('Only the Director can generate a payroll'));
});

// ── Bank details and the transfer file ─────────────────────────────────────────
import { accountProblem, bankMapping, duplicateChoices, ifscProblem, maskedAccount } from './helpers';
import { bankKeys, type BankRow, type CbxCheck } from './api';
import { BankTab } from './bank-tab';
import { CbxCard } from './sheet-tab';

test('bank details are checked on the screen the same way as on the server', () => {
  assert.equal(accountProblem('5010 0000-009999'), null);
  assert.equal(accountProblem('000012345678901'), null);
  assert.ok(accountProblem('1234') !== null && accountProblem('12AB45') !== null && accountProblem('') !== null);
  assert.equal(ifscProblem(' hdfc0000099 '), null);
  assert.ok(ifscProblem('HDFC1000099') !== null && ifscProblem('HDFC000009') !== null && ifscProblem('') !== null);
  assert.equal(maskedAccount('9999'), 'XXXX9999');
  assert.equal(maskedAccount(null), '—');
});

test('the import sends a line-to-employee mapping, and catches one person chosen twice', () => {
  assert.deepEqual(bankMapping({ 1: '5', 2: '', 3: '7' }), { 1: 5, 2: null, 3: 7 });
  assert.deepEqual(duplicateChoices({ 1: '5', 2: '', 3: '5', 4: '7' }), [5]);
  assert.deepEqual(duplicateChoices({ 1: '5', 2: '6' }), []);
});

function withClient(setup: (c: QueryClient) => void, element: React.ReactElement): string {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  setup(client);
  return renderToStaticMarkup(<QueryClientProvider client={client}>{element}</QueryClientProvider>);
}

test('the bank tab shows only the last four digits of an account, and who has none', () => {
  const rows: BankRow[] = [
    { employeeId: 1, employeeCode: 'S1', employeeName: 'Asha', accountLast4: '9999', ifsc: 'HDFC0000099' },
    { employeeId: 2, employeeCode: 'S2', employeeName: 'Bala', accountLast4: null, ifsc: null },
  ];
  const html = withClient(c => c.setQueryData(bankKeys.bank, rows), <BankTab />);
  assert.ok(html.includes('XXXX9999') && html.includes('HDFC0000099'));
  assert.ok(html.includes('Not set'), 'the person without details is marked');
  assert.ok(html.includes('1 person has no bank details'));
  assert.ok(html.includes('Import from bank file'));
  assert.ok(html.includes('aria-label="Edit bank details of Asha"'));
});

test('only the Director gets the Bank details tab', () => {
  const director = page('DIRECTOR');
  const admin = page('ADMIN');
  assert.ok(director.includes('Bank details'));
  assert.ok(!admin.includes('Bank details'));
});

test('the bank file card says who is in the file and who is left out and why', () => {
  const check: CbxCheck = {
    count: 2, total: 28532.7,
    payable: [], missingBank: [{ employeeCode: 'S3', employeeName: 'Chitra', amount: 5000 }],
    notPayable: [{ employeeCode: 'S4', employeeName: 'Dev', amount: -50, reason: 'Net pay is negative' }],
  };
  const html = withClient(c => c.setQueryData(bankKeys.cbx(5), { status: 'DRAFT', check }), <CbxCard draftId={5} isDraft />);
  assert.ok(html.includes('2</span> people are in the file') && html.includes('28,532.70'));
  assert.ok(html.includes('Chitra (S3)') && html.includes('No bank details, so left out (1)'));
  assert.ok(html.includes('Dev (Net pay is negative)'));
  assert.ok(html.includes('still a draft'));
  assert.ok(html.includes('data-testid="download-cbx"') && !html.includes('disabled=""'), 'download is available');

  const none = withClient(c => c.setQueryData(bankKeys.cbx(6), { status: 'FINALISED', check: { count: 0, total: 0, payable: [], missingBank: [], notPayable: [] } }), <CbxCard draftId={6} isDraft={false} />);
  assert.ok(none.includes('0</span> people are in the file') && none.includes('disabled=""'), 'nothing to download yet');
  assert.ok(!none.includes('still a draft'));
});

// ── Excel download and Finalise ────────────────────────────────────────────────
import { Router } from 'wouter';
import { FinaliseReview, FinaliseSummary, SheetTab } from './sheet-tab';
import type { FinaliseCheck } from './api';

function sheetFor(role: 'DIRECTOR' | 'ADMIN', status: 'DRAFT' | 'FINALISED', runId: number | null = null) {
  const m = previousMonth(new Date());
  const v = view([line()], status);
  v.draft.payMonth = m.month; v.draft.payYear = m.year; v.draft.finalisedRunId = runId;
  return withClient(c => {
    c.setQueryData(calcKeys.drafts, [{ id: 5, payMonth: m.month, payYear: m.year, status, createdAt: '2026-11-01 10:00' }]);
    c.setQueryData(calcKeys.draft(5), v);
    c.setQueryData(bankKeys.cbx(5), { status, check: { count: 1, total: 100, payable: [], missingBank: [], notPayable: [] } });
  }, <Router ssrPath="/"><SheetTab role={role} /></Router>);
}

test('an open draft offers Excel to everyone, and Finalise only to the Director', () => {
  const director = sheetFor('DIRECTOR', 'DRAFT');
  assert.ok(director.includes('data-testid="download-excel"') && director.includes('Download Excel'));
  assert.ok(director.includes('data-testid="finalise-payroll"') && director.includes('Finalise payroll'));
  assert.ok(director.includes('data-testid="cbx-card"'));
  const admin = sheetFor('ADMIN', 'DRAFT');
  assert.ok(admin.includes('data-testid="download-excel"'), 'an Admin can download the sheet');
  assert.ok(!admin.includes('data-testid="finalise-payroll"') && !admin.includes('data-testid="cbx-card"'), 'but cannot finalise or see the bank file');
});

test('a finalised sheet links to its payroll run and can no longer be finalised or edited', () => {
  const html = sheetFor('DIRECTOR', 'FINALISED', 42);
  assert.ok(html.includes('data-testid="open-run"') && html.includes('href="/payroll/runs/42"'));
  assert.ok(!html.includes('data-testid="finalise-payroll"') && !html.includes('aria-label="Edit '));
  assert.ok(html.includes('Finalised'));
  assert.ok(html.includes('data-testid="download-excel"'), 'the Excel file is still available');
});

test('the finalise summary shows what would stop it and what to know first', () => {
  const render = (check: FinaliseCheck) => renderToStaticMarkup(<FinaliseSummary check={check} />);
  const clean = render({ canFinalise: true, problems: [], notes: ['1 person has no mobile number, so their payslip cannot be sent on WhatsApp.'], people: 3, totalNet: '28632.70', month: 10, year: 2026 });
  assert.ok(clean.includes('28,632.70') && clean.includes('no mobile number'));
  assert.ok(!clean.includes('cannot be finalised until'));
  const blocked = render({ canFinalise: false, problems: ['A payroll run for October 2026 already exists (status IMPORTED). Finalising never replaces a run.'], notes: [], people: 1, totalNet: '100.00', month: 10, year: 2026 });
  assert.ok(blocked.includes('already exists') && blocked.includes('1</span> person,') && blocked.includes('It cannot be finalised until this is fixed.'));
});

test('an IFSC problem says what is wrong and never favours one bank', () => {
  assert.match(ifscProblem('IOB79698')!, /has 8 characters, but an IFSC code has 11/);
  assert.match(ifscProblem('SBIN1001234')!, /fifth character must be the digit zero/);
  for (const bank of ['SBIN0001234', 'ICIC0007203', 'UBIN0802565', 'BKID0008675', 'IOBA0000031', 'hdfc0000099']) assert.equal(ifscProblem(bank), null, bank);
});

// ── Bank details from an Excel sheet ───────────────────────────────────────────
import { BankExcelTable } from './bank-excel-dialog';
import { excelSaveCount } from './helpers';
import type { BankExcelRow } from './api';

const excelRow = (over: Partial<BankExcelRow>): BankExcelRow => ({
  row: 2, code: 'S1', status: 'READY', problem: null, employeeId: 1, employeeName: 'Asha', sheetName: null, accountLast4: '0111', ifsc: 'SBIN0001234', replaces: false, ...over,
});

test('the Excel preview shows each row with a result, masks the account, and asks about names that differ', () => {
  const rows = [
    excelRow({}),
    excelRow({ row: 3, code: 'S2', employeeName: 'Bala', accountLast4: '0222', replaces: true }),
    excelRow({ row: 4, code: 'S3', status: 'CHECK', employeeName: 'Chitra', problem: 'The name in the sheet (X) is different from the name in the app (Chitra).' }),
    excelRow({ row: 5, code: 'S4', status: 'INVALID', employeeName: null, accountLast4: null, ifsc: null, problem: 'Excel has changed this account number so it can no longer be read exactly.' }),
    excelRow({ row: 6, code: 'ZZ', status: 'UNKNOWN_CODE', employeeName: null, problem: 'No employee has this code in the app.' }),
  ];
  const html = renderToStaticMarkup(<BankExcelTable rows={rows} confirmed={new Set([4])} onToggle={() => {}} />);
  assert.ok(html.includes('XXXX0111') && html.includes('XXXX0222') && html.includes('SBIN0001234'));
  assert.ok(html.includes('replaces the saved details'));
  assert.ok(html.includes('Check the name') && html.includes('This is the right person') && html.includes('checked'), 'a row to check has a box, ticked here');
  assert.equal((html.match(/This is the right person/g) ?? []).length, 1, 'only the row to check has the box');
  assert.ok(html.includes('Excel has changed this account number') && html.includes('Unknown code'));
  assert.ok(!/[0-9]{9,}/.test(html.replace(/SBIN0001234/g, '')), 'no long number (a full account) on the screen');
});

test('only ready rows and confirmed name checks are saved', () => {
  const rows = [{ row: 2, status: 'READY' }, { row: 3, status: 'CHECK' }, { row: 4, status: 'CHECK' }, { row: 5, status: 'INVALID' }, { row: 6, status: 'DUPLICATE' }];
  assert.equal(excelSaveCount(rows, new Set()), 1);
  assert.equal(excelSaveCount(rows, new Set([3])), 2);
  assert.equal(excelSaveCount(rows, new Set([3, 4, 5, 6])), 3, 'ticking a refused row does nothing');
  assert.equal(excelSaveCount([], new Set()), 0);
});

test('the bank tab offers both imports: Excel and the bank\'s own text file', () => {
  const html = withClient(c => c.setQueryData(bankKeys.bank, []), <BankTab />);
  assert.ok(html.includes('data-testid="import-bank-excel"') && html.includes('Import from Excel') && html.includes('Import from bank file'));
});

test('working days are a whole number from 1 to 31, and dates are shown short', async () => {
  const { parseWorkingDays } = await import('./working-days-dialog');
  const { shortDate } = await import('./helpers');
  assert.equal(parseWorkingDays('22'), 22);
  assert.equal(parseWorkingDays(' 26 '), 26);
  for (const bad of ['', '0', '32', '21.5', 'abc', '-3']) assert.equal(parseWorkingDays(bad), null, bad);
  assert.equal(shortDate('2026-11-03'), 'Tue 3 Nov');
});

test('the sheet shows absent days with their dates, and the employer share is marked as inside the CTC', () => {
  const html = renderToStaticMarkup(
    <SheetTable view={view([line({ absentDays: 2, absentDates: ['2026-11-03', '2026-11-04'], lopDays: 3.5 })])} canEdit onEdit={() => {}} />,
  );
  assert.ok(html.includes('>Absent<'), 'there is an Absent column');
  assert.ok(html.includes('Tue 3 Nov, Wed 4 Nov'), 'the dates are on hover');
  assert.ok(html.includes('Inside the CTC, not taken from the employee'));
  assert.ok(html.includes('Absent 2 + unpaid leave 1 + lates 0.5 (4 lates)'));
});

test('the totals row deducts only what comes off the employee', () => {
  const v = view([line()]);
  const t = v.totals;
  const html = renderToStaticMarkup(<SheetTable view={v} canEdit onEdit={() => {}} />);
  const expected = Math.round((t.lop + t.pfEmployee + t.esiEmployee + t.pt + t.otherDeductions) * 100) / 100;
  assert.ok(html.includes(`Total deductions ${expected.toLocaleString('en-IN', { minimumFractionDigits: 2 })}`), 'employer PF and ESI are not in the deductions');
});

test('the warnings are listed below the sheet, grouped by kind', () => {
  const lines = [
    line({ warnings: ['2 absent days counted as LOP', 'No campus or attendance set-up: working days are an assumption'], absentDays: 2, absentDates: ['2026-11-03', '2026-11-04'] }),
    line({ id: 2, employeeCode: 'S2', employeeName: 'Bala', warnings: ['Left this month: 8 days payable'] }),
    line({ id: 3, employeeCode: 'S3', employeeName: 'Chitra', warnings: ['LOP days are more than the 22 working days; capped'] }),
    line({ id: 4, employeeCode: 'S4', employeeName: 'Devi', warnings: [] }),
  ];
  const html = renderToStaticMarkup(<WarningsSection lines={lines} onOpen={() => {}} />);
  for (const title of ['Absent days counted as loss of pay', 'No campus or attendance set-up', 'Joined or left this month', 'Other notes']) assert.ok(html.includes(title), title);
  assert.ok(!html.includes('Net pay is negative or'), 'an empty group is left out');
  assert.ok(html.includes('3 people') && !html.includes('Devi'));
  assert.ok(html.includes('2 days') && html.includes('>Left<') && html.includes('LOP days are more than'));
  assert.ok(html.includes('aria-label="Open Asha"'));
  assert.ok(!renderToStaticMarkup(<WarningsSection lines={lines} />).includes('aria-label="Open '), 'no Open once finalised');
  assert.equal(renderToStaticMarkup(<WarningsSection lines={[line({ warnings: [] })]} />), '');
  const many = Array.from({ length: 7 }, (_, i) => line({ id: i + 1, warnings: ['Days payable is 0'] }));
  assert.ok(renderToStaticMarkup(<WarningsSection lines={many} />).includes('Show all 7'));
});

test('finalising asks for the details to be checked first', () => {
  const html = renderToStaticMarkup(<FinaliseReview checked={false} onChange={() => {}} />);
  assert.ok(html.includes('Please review before finalising'));
  assert.ok(html.includes('leave, loss of pay (LOP), permissions'));
  assert.ok(html.includes('I have checked these details.') && html.includes('aria-checked="false"'));
});

import { DeductionsTab } from './employee-panel';
import type { EmployeePanel } from './api';

test('the Deductions tab lists the named deductions, the total, and what has no name', () => {
  const l = line({ otherDeductions: 1700 });
  const panel = {
    lineId: l.id, draftStatus: 'DRAFT', month: 10, year: 2026, extras: [],
    deductions: [{ id: 1, employeeId: l.employeeId, label: 'Salary advance', amount: 1000, note: 'Diwali' }, { id: 2, employeeId: l.employeeId, label: 'Fine', amount: 500, note: null }],
  } as unknown as EmployeePanel;
  const client = new QueryClient();
  const html = renderToStaticMarkup(<QueryClientProvider client={client}><DeductionsTab panel={panel} line={l} isDirector canEdit onChanged={() => {}} /></QueryClientProvider>);
  assert.ok(html.includes('Salary advance') && html.includes('Fine') && html.includes('Diwali'));
  assert.ok(html.includes('data-testid="deductions-total"') && html.includes('has no name'), 'the part without a name is explained');
  assert.ok(html.includes('data-testid="add-deduction"'), 'the Director can add one');
  const readOnly = renderToStaticMarkup(<QueryClientProvider client={client}><DeductionsTab panel={panel} line={l} isDirector={false} canEdit onChanged={() => {}} /></QueryClientProvider>);
  assert.ok(!readOnly.includes('data-testid="add-deduction"'), 'only the Director adds');
});
