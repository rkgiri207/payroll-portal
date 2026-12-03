import assert from 'node:assert/strict';
import test from 'node:test';
import * as XLSX from 'xlsx';
import { accountFromCell, parseBankWorkbook, publicRow, type BankMatchedRow } from './bankExcel';

function book(rows: unknown[][], sheet = 'Bank'): Buffer {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), sheet);
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
}

test('an account cell: text is kept as typed, exact whole numbers are fine, anything Excel mangled is refused', () => {
  assert.deepEqual(accountFromCell('003100000000834'), { account: '003100000000834', problem: null }, 'leading zeros survive in text');
  assert.deepEqual(accountFromCell(' 5010 0000-009999 '), { account: '50100000009999', problem: null }, 'spaces and hyphens are tidied');
  assert.deepEqual(accountFromCell(50100000009999), { account: '50100000009999', problem: null }, 'a number Excel kept exactly');
  for (const damaged of ['5.01E+13', '5.01e13', 1.2345678901234567e18, 12.5, -5, 1e16]) {
    const r = accountFromCell(damaged);
    assert.equal(r.account, null, String(damaged));
    assert.match(r.problem!, /Format the column as Text|5 to 20 digits/, String(damaged));
  }
  assert.match(accountFromCell(5.01e13 * 1e3).problem!, /Format the column as Text/);
  for (const missing of [null, undefined, '', '   ']) assert.match(accountFromCell(missing).problem!, /missing/);
  assert.match(accountFromCell('abc').problem!, /5 to 20 digits/);
  assert.match(accountFromCell('1234').problem!, /5 to 20 digits/);
});

test('the sheet is read by its headers, wherever they are, and extra columns are ignored', () => {
  const r = parseBankWorkbook(book([
    ['Bank details for salary'], [],
    ['S.No', 'Emp ID', 'Employee Name', 'Bank A/c No.', 'IFSC Code', 'Branch', 'Remarks'],
    [1, 'S1', 'Asha Test', '50100000000111', 'sbin0001234', 'Main', 'x'],
    [2, 'S2', 'Bala Test', 50100000000222, 'ICIC0007203', 'North', 'y'],
    [null, null, null, null, null, null, null],
    [3, 'S3', null, '003100000000333', 'IOBA0000031', null, null],
  ]));
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.deepEqual(r.rows.map(x => [x.row, x.code, x.account, x.ifsc, x.sheetName, x.problems.length]), [
    [4, 'S1', '50100000000111', 'SBIN0001234', 'Asha Test', 0],
    [5, 'S2', '50100000000222', 'ICIC0007203', 'Bala Test', 0],
    [7, 'S3', '003100000000333', 'IOBA0000031', null, 0],
  ], 'row numbers are the sheet rows, a blank row is skipped, and the IFSC is capitalised');
});

test('header names are matched loosely, case and dots ignored', () => {
  for (const headers of [['Employee ID', 'Account Number', 'IFSC'], ['employee code', 'account no', 'ifsc code'], ['EMP ID', 'A/C NO.', 'IFSC'], ['Staff ID', 'Bank Account Number', 'Bank IFSC']]) {
    const r = parseBankWorkbook(book([headers, ['S1', '50100000000111', 'SBIN0001234']]));
    assert.ok(r.ok && r.rows[0]!.account === '50100000000111' && r.rows[0]!.ifsc === 'SBIN0001234', headers.join(' | '));
  }
});

test('a row with a problem is read anyway, with the reasons, so the screen can show it', () => {
  const r = parseBankWorkbook(book([
    ['Employee ID', 'Account Number', 'IFSC'],
    ['S1', '5.01E+13', 'SBIN0001234'], ['S2', '50100000000222', 'IOB79698'], ['S3', '', ''], [null, '50100000000444', 'SBIN0001234'],
  ]));
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.match(r.rows[0]!.problems[0]!, /Format the column as Text/);
  assert.match(r.rows[1]!.problems[0]!, /has 8 characters, but an IFSC code has 11/);
  assert.deepEqual(r.rows[2]!.problems, ['The account number is missing.', 'The IFSC code is missing.']);
  assert.deepEqual(r.rows[3]!.problems, ['The Employee ID is missing.']);
  assert.equal(r.rows[0]!.account, null, 'a mangled account number is never kept');
});

test('a wrong file is refused with a plain message', () => {
  assert.ok(!parseBankWorkbook(Buffer.alloc(0)).ok);
  assert.ok(!parseBankWorkbook(Buffer.from('not an excel file')).ok);
  const noHeader = parseBankWorkbook(book([['a', 'b'], [1, 2]]));
  assert.ok(!noHeader.ok && noHeader.error.includes('Employee ID, Account Number and IFSC'));
  const missingIfsc = parseBankWorkbook(book([['Employee ID', 'Account Number'], ['S1', '50100000000111']]));
  assert.ok(!missingIfsc.ok);
  const empty = parseBankWorkbook(book([['Employee ID', 'Account Number', 'IFSC']]));
  assert.ok(!empty.ok && empty.error.includes('No rows'));
});

test('the screen never receives the full account number', () => {
  const row: BankMatchedRow = {
    row: 2, code: 'S1', status: 'READY', problem: null, employeeId: 1, employeeName: 'Asha', sheetName: null,
    accountLast4: '0111', ifsc: 'SBIN0001234', replaces: false, account: '50100000000111',
  };
  const shown = JSON.stringify(publicRow(row));
  assert.ok(!shown.includes('50100000000111') && !('account' in publicRow(row)) && shown.includes('0111'));
});
