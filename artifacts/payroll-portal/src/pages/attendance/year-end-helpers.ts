import type { YearEndLine } from './year-end-api';

/** Days as people write them: 3, 4.5, 0.25 (never 3.00). */
export const daysText = (n: number): string => String(Number(n.toFixed(2)));

/** What will happen to one balance, in plain words. */
export function outcomeText(l: Pick<YearEndLine, 'encash' | 'carry' | 'lapse' | 'negative'>): string {
  if (l.negative) return 'Below zero: left as it is';
  const parts: string[] = [];
  if (l.encash > 0) parts.push(`encash ${daysText(l.encash)}`);
  if (l.carry > 0) parts.push(`carry forward ${daysText(l.carry)}`);
  if (l.lapse > 0) parts.push(`lapse ${daysText(l.lapse)}`);
  if (parts.length === 0) return 'Nothing to do';
  const text = parts.join(', ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export interface LineFilter { search: string; leaveType: string; attentionOnly: boolean }
export const NO_LINE_FILTER: LineFilter = { search: '', leaveType: 'all', attentionOnly: false };

/** Search by name or code, narrow to one leave type, or show only the ones that need a person's eyes. */
export function filterLines(lines: YearEndLine[], f: LineFilter): YearEndLine[] {
  const term = f.search.trim().toLowerCase();
  return lines.filter(l =>
    (f.leaveType === 'all' || l.leaveType === f.leaveType) &&
    (!f.attentionOnly || l.negative || !l.active) &&
    (term === '' || l.employeeName.toLowerCase().includes(term) || l.employeeCode.toLowerCase().includes(term)));
}

export type Step = 'check' | 'review' | 'confirm';
export const STEPS: { key: Step; label: string }[] = [
  { key: 'check', label: '1. Check' }, { key: 'review', label: '2. Review' }, { key: 'confirm', label: '3. Confirm' },
];

/** Does what was typed match the confirmation phrase exactly? */
export const phraseMatches = (typed: string, phrase: string | null): boolean => phrase !== null && typed.trim() === phrase;
