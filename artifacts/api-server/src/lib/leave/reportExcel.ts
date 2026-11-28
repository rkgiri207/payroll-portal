import * as XLSX from 'xlsx';
import type { MonthlyReport, OnLeaveReport, RegisterReport } from './reportStore';

/**
 * Turns a report into an Excel file. The same table that is shown on screen is written to the sheet:
 * a title, a line saying what it covers, the column headings, the rows, and totals where they make sense.
 */

type Cell = string | number | null;
type Kind = 'text' | 'days' | 'int';
interface Column { header: string; width: number; kind: Kind }
export interface Table { title: string; lines: string[]; columns: Column[]; rows: Cell[][]; totals: Cell[][] }

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** "02 Mar 2026" for "2026-03-02", the same in every locale. */
export const dateText = (date: string): string => `${date.slice(8, 10)} ${MONTHS[Number(date.slice(5, 7)) - 1]} ${date.slice(0, 4)}`;
export const monthText = (month: string): string => `${MONTH_NAMES[Number(month.slice(5, 7)) - 1]} ${month.slice(0, 4)}`;

/**
 * A cell that starts with = + - or @ would be run as a formula by Excel. Text from the database (a name,
 * a leave type) is made safe by putting an apostrophe in front, which Excel then hides.
 */
export function safeText(value: string): string {
  return /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
}

const DAY_MODE: Record<string, string> = { FULL: 'Full day', FIRST_HALF: 'First half', SECOND_HALF: 'Second half' };

export function registerTable(r: RegisterReport): Table {
  const columns: Column[] = [
    { header: 'Employee code', width: 14, kind: 'text' }, { header: 'Employee', width: 28, kind: 'text' }, { header: 'Campus', width: 20, kind: 'text' },
    { header: 'Leave type', width: 18, kind: 'text' }, { header: 'Opening (incl. carried in)', width: 16, kind: 'days' }, { header: 'Credited', width: 11, kind: 'days' },
    { header: 'Adjustments', width: 12, kind: 'days' }, { header: 'Taken', width: 10, kind: 'days' }, { header: 'Of which without pay', width: 14, kind: 'days' },
    { header: 'Encashed', width: 11, kind: 'days' }, { header: 'Lapsed', width: 10, kind: 'days' }, { header: 'Carried to next year', width: 14, kind: 'days' },
    { header: 'Closing balance', width: 14, kind: 'days' },
  ];
  return {
    title: `Leave register ${r.year.label}`,
    lines: [`Academic year ${r.year.label}: ${dateText(r.year.startDate)} to ${dateText(r.year.endDate)}. Days. Closing = opening + credited + adjustments - taken - encashed - lapsed - carried to next year.`,
      ...(r.truncated ? ['Only the first rows are listed. Narrow the search to see the rest.'] : [])],
    columns,
    rows: r.rows.map(x => [x.employeeCode, x.employeeName + (x.active ? '' : ' (inactive)'), x.campusName ?? '', x.leaveType, x.opening, x.credited, x.adjustments, x.taken, x.lop, x.encashed, x.lapsed, x.carriedOut, x.closing]),
    totals: r.totals.map(t => [`Total (${t.employees} employees)`, '', '', t.leaveType, t.opening, t.credited, t.adjustments, t.taken, t.lop, t.encashed, t.lapsed, t.carriedOut, t.closing]),
  };
}

export function monthlyTable(r: MonthlyReport): Table {
  const columns: Column[] = [
    { header: 'Employee code', width: 14, kind: 'text' }, { header: 'Employee', width: 28, kind: 'text' }, { header: 'Campus', width: 20, kind: 'text' },
    { header: 'Days checked in', width: 14, kind: 'int' }, { header: 'Late days', width: 11, kind: 'int' }, { header: 'Missing check-out', width: 16, kind: 'int' },
    { header: 'Leave days (approved)', width: 18, kind: 'days' }, { header: 'Of which unpaid leave type', width: 20, kind: 'days' }, { header: 'Permissions', width: 12, kind: 'int' },
  ];
  const sum = (pick: (x: MonthlyReport['rows'][number]) => number) => Math.round(r.rows.reduce((s, x) => s + pick(x), 0) * 100) / 100;
  return {
    title: `Leave and attendance summary, ${monthText(r.month)}`,
    lines: [`${dateText(r.from)} to ${dateText(r.to)}. Attendance counts valid check-ins only. A day with no check-in is not an absence: leave is shown separately.`,
      ...(r.truncated ? ['Only the first rows are listed. Narrow the search to see the rest.'] : [])],
    columns,
    rows: r.rows.map(x => [x.employeeCode, x.employeeName + (x.active ? '' : ' (inactive)'), x.campusName ?? '', x.daysCheckedIn, x.lateDays, x.missingCheckOut, x.leaveDays, x.unpaidLeaveDays, x.permissions]),
    totals: [[`Total (${r.rows.length} employees)`, '', '', sum(x => x.daysCheckedIn), sum(x => x.lateDays), sum(x => x.missingCheckOut), sum(x => x.leaveDays), sum(x => x.unpaidLeaveDays), sum(x => x.permissions)]],
  };
}

export function onLeaveTable(r: OnLeaveReport): Table {
  const columns: Column[] = [
    { header: 'Employee code', width: 14, kind: 'text' }, { header: 'Employee', width: 28, kind: 'text' }, { header: 'Campus', width: 20, kind: 'text' },
    { header: 'Leave type', width: 18, kind: 'text' }, { header: 'Status', width: 11, kind: 'text' }, { header: 'Day', width: 12, kind: 'text' },
    { header: 'From', width: 13, kind: 'text' }, { header: 'To', width: 13, kind: 'text' }, { header: 'Days in this period', width: 16, kind: 'days' }, { header: 'Days in whole leave', width: 16, kind: 'days' },
  ];
  const total = Math.round(r.rows.reduce((s, x) => s + x.daysInRange, 0) * 100) / 100;
  return {
    title: `Leave from ${dateText(r.from)} to ${dateText(r.to)}`,
    lines: [r.includePending ? 'Approved and pending requests.' : 'Approved leave only.', ...(r.truncated ? ['Only the first rows are listed. Narrow the dates to see the rest.'] : [])],
    columns,
    rows: r.rows.map(x => [x.employeeCode, x.employeeName, x.campusName, x.leaveType, x.status === 'APPROVED' ? 'Approved' : 'Pending', DAY_MODE[x.dayMode] ?? x.dayMode, dateText(x.startDate), dateText(x.endDate), x.daysInRange, x.totalDays]),
    totals: [[`Total (${r.rows.length} leaves)`, '', '', '', '', '', '', '', total, null]],
  };
}

/** The finished .xlsx file as bytes. */
export function tableToXlsx(table: Table, sheetName: string): Buffer {
  const width = table.columns.length;
  const text = (v: Cell): Cell => (typeof v === 'string' ? safeText(v) : v);
  const aoa: Cell[][] = [
    [safeText(table.title)],
    ...table.lines.map(l => [safeText(l)]),
    [],
    table.columns.map(c => c.header),
    ...table.rows.map(r => r.map(text)),
    ...(table.totals.length > 0 ? [[], ...table.totals.map(r => r.map(text))] : []),
  ];
  const sheet = XLSX.utils.aoa_to_sheet(aoa);
  sheet['!cols'] = table.columns.map(c => ({ wch: c.width }));
  const headerRow = 1 + table.lines.length + 1;                       // zero-based index of the heading row
  // Days show with two decimals and whole counts with none, wherever they sit in the sheet.
  for (let r = headerRow + 1; r < aoa.length; r += 1) {
    table.columns.forEach((c, col) => {
      const cell = sheet[XLSX.utils.encode_cell({ r, c: col })];
      if (cell && cell.t === 'n') cell.z = c.kind === 'days' ? '0.00' : '0';
    });
  }
  sheet['!merges'] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: Math.max(width - 1, 0) } }];
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, sheet, sheetName.slice(0, 31));
  return XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
}

/** A file name that is safe everywhere: letters, digits, dot, dash. */
export const fileSafe = (name: string): string =>
  name.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/\.{2,}/g, '.').replace(/^[-.]+|[-.]+$/g, '');
