import assert from 'node:assert/strict';
import test from 'node:test';
import { bankDate, buildCbx, CBX_FIELDS, cbxFileName, cbxLine, cleanAccount, cleanIfsc, cleanName, formatAmount, maskAccount, matchName, nameWords, parseCbx } from './cbx';

test('a line has 28 fields in the bank file layout', () => {
  const line = cbxLine({ account: '50100000000001', amount: 12930, name: 'Test One', ifsc: 'HDFC0000001' }, '2026-12-02');
  assert.equal(line, 'N,,50100000000001,12930,Test One,,,,,,,,,SALARY,,,,,,,,,02/12/2026,,HDFC0000001,,,');
  assert.equal(line.split(',').length, CBX_FIELDS);
});

test('the file has one line per person, Windows line breaks, no header and no footer', () => {
  const text = buildCbx([
    { account: '1', amount: 1, name: 'A', ifsc: 'SBIN0000001' }, { account: '2', amount: 2, name: 'B', ifsc: 'SBIN0000002' },
  ].map(p => ({ ...p, account: p.account.padStart(6, '0') })), '2026-12-02');
  const lines = text.split('\r\n');
  assert.equal(lines.length, 3, 'two lines and a final empty piece after the last CRLF');
  assert.equal(lines[2], '');
  assert.ok(lines.slice(0, 2).every(l => l.startsWith('N,,') && l.includes(',SALARY,')));
  assert.ok(!text.replace(/\r\n/g, '').includes('\n'), 'no bare line feeds');
  assert.equal(buildCbx([], '2026-12-02'), '');
});

test('amounts: whole rupees without decimals, otherwise exactly two decimals', () => {
  assert.equal(formatAmount(12930), '12930');
  assert.equal(formatAmount(15602.73), '15602.73');
  assert.equal(formatAmount(15602.7), '15602.70');
  assert.equal(formatAmount(0.1 + 0.2), '0.30');
  assert.equal(formatAmount(19096.005), '19096.01');
  assert.equal(formatAmount(100), '100');
});

test('the date and the file name follow the day the file is made', () => {
  assert.equal(bankDate('2026-12-02'), '02/12/2026');
  assert.equal(cbxFileName('2026-12-02'), 'CBX_02122026.txt');
  assert.equal(cbxFileName('2027-01-31'), 'CBX_31012027.txt');
  assert.throws(() => bankDate('2 Dec 2026'));
});

test('names cannot break the line', () => {
  assert.equal(cleanName('  Sk   Haleema,  Bibi "X"\r\n'), 'Sk Haleema Bibi X');
  const line = cbxLine({ account: '12345', amount: 1, name: 'A, B', ifsc: 'SBIN0000001' }, '2026-12-02');
  assert.equal(line.split(',').length, CBX_FIELDS, 'a comma in a name does not add a field');
});

test('account numbers and IFSC codes are checked', () => {
  assert.equal(cleanAccount('5010 0000-009999'), '50100000009999');
  assert.equal(cleanAccount('000012345678901'), '000012345678901', 'leading zeros are kept');
  for (const bad of ['1234', '12AB45', '', null, '1'.repeat(21)]) assert.equal(cleanAccount(bad), null, String(bad));
  assert.equal(cleanIfsc(' hdfc0000099 '), 'HDFC0000099');
  for (const bad of ['HDFC1000099', 'HDF0000099', 'HDFC000009', 'HDFC0000099X', '', null]) assert.equal(cleanIfsc(bad), null, String(bad));
  assert.equal(maskAccount('50100000009999'), 'XXXX9999');
});

function file(rows: string[][]): string {
  return rows.map(r => `N,,${r[0]},${r[1]},${r[2]},,,,,,,,,SALARY,,,,,,,,,07/09/2026,,${r[3]},,,\r\n`).join('');
}

test('an existing bank file is read, and a bad line is explained', () => {
  const r = parseCbx(file([['50100000000001', '1000', 'Test One ', 'HDFC0000001'], ['12', '1', 'Short', 'XXXX']]) + '\r\n');
  assert.ok(r.ok);
  if (r.ok) {
    assert.equal(r.lines.length, 2, 'blank lines are skipped');
    assert.deepEqual([r.lines[0]!.account, r.lines[0]!.ifsc, r.lines[0]!.name, r.lines[0]!.problems], ['50100000000001', 'HDFC0000001', 'Test One', []]);
    assert.deepEqual(r.lines[1]!.problems, ['The account number is not valid', 'The IFSC code is not valid']);
    assert.equal(r.lines[1]!.row, 2);
  }
  const short = parseCbx('N,,123456,100,Name\r\n');
  assert.ok(short.ok && short.lines[0]!.problems[0]!.includes('fields'));
  assert.ok(!parseCbx('').ok && !parseCbx('\r\n\r\n').ok);
  assert.ok(!parseCbx('x'.repeat(2_000_001)).ok);
});

test('names are compared by their words, ignoring case, dots and spacing', () => {
  assert.deepEqual(nameWords(' Y.  Sudha   Sravanthi '), ['y', 'sudha', 'sravanthi']);
  assert.deepEqual(nameWords('---'), []);
});

test('matching names to employees: exact, same words in another order, ambiguous or none', () => {
  const people = [{ id: 1, name: 'Y. Sudha Sravanthi' }, { id: 2, name: 'Harika T' }, { id: 3, name: 'K Renuka' }, { id: 4, name: 'K  Renuka' }, { id: 5, name: 'Anil Kumar' }];
  assert.deepEqual(matchName('Y Sudha sravanthi ', people), { status: 'MATCHED', employeeId: 1, candidates: [1] });
  assert.deepEqual(matchName('T Harika', people), { status: 'SUGGESTED', employeeId: 2, candidates: [2] });
  assert.deepEqual(matchName('K Renuka', people), { status: 'AMBIGUOUS', employeeId: null, candidates: [3, 4] });
  assert.deepEqual(matchName('Someone Else', people), { status: 'UNMATCHED', employeeId: null, candidates: [] });
  assert.deepEqual(matchName('', people), { status: 'UNMATCHED', employeeId: null, candidates: [] });
  assert.equal(matchName('Kumar', people).status, 'UNMATCHED', 'a part of a name is not a match');
});

test('an IFSC problem is explained, and any bank is accepted', async () => {
  const { ifscProblemText } = await import('./cbx');
  assert.match(ifscProblemText('IOB79698'), /has 8 characters, but an IFSC code has 11/);
  assert.match(ifscProblemText('1BIN0001234'), /first four characters must be letters/);
  assert.match(ifscProblemText('SBIN1001234'), /fifth character must be the digit zero/);
  assert.match(ifscProblemText('SBIN0001-34'), /last six characters/);
  assert.match(ifscProblemText(null), /has 0 characters/);
  for (const bank of ['SBIN0001234', 'ICIC0007203', 'UBIN0802565', 'BKID0008675', 'IOBA0000031', 'HDFC0000099']) assert.equal(cleanIfsc(bank), bank, bank);
});
