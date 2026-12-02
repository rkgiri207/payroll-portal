import type { PayrollPerson } from './api';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** "November 2026", or "" when the month is not a real one. */
export function runLabel(run: { month: number; year: number } | null): string {
  if (!run || run.month < 1 || run.month > 12) return '';
  return `${MONTHS[run.month - 1]} ${run.year}`;
}

/** People whose name or code contains the typed text, ignoring case. An empty search keeps everyone. */
export function filterPeople(people: PayrollPerson[], search: string): PayrollPerson[] {
  const needle = search.trim().toLowerCase();
  if (!needle) return people;
  return people.filter(p => p.employeeName.toLowerCase().includes(needle) || p.employeeCode.toLowerCase().includes(needle));
}

/** The codes that can still be added, from the people currently shown. */
export function addableCodes(people: PayrollPerson[]): string[] {
  return people.filter(p => !p.alreadyAdded).map(p => p.employeeCode);
}

/** The text shown beside someone in the list. */
export function personLine(p: PayrollPerson): string {
  return [p.employeeCode, p.designation, p.branch].filter(Boolean).join(' · ');
}

export interface BulkResult { added: number; incomplete: { name: string; problems: string[] }[]; failed: { name: string; reason: string }[] }

/** A plain sentence for the result of adding several people at once. */
export function bulkSummary(r: BulkResult): string {
  const parts = [`${r.added} added`];
  if (r.incomplete.length) parts.push(`${r.incomplete.length} added but need setup`);
  if (r.failed.length) parts.push(`${r.failed.length} not added`);
  return parts.join(' · ');
}
