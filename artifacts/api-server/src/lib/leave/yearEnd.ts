import { round2 } from './balance';

/**
 * Closing an academic year: what happens to one employee's unused days of one leave type.
 * Pure, no database access.
 *
 * The rules, in order
 *  1. Encashment first, and only where it is allowed for this employee (the policy, or the
 *     employee's own override): up to the encashment limit, never more than the balance.
 *     It is recorded only. It has no effect on payroll.
 *  2. Of what is left, carry forward as the policy (or the employee's override) says:
 *     none, up to a limit, or all.
 *  3. Whatever is still left lapses.
 * Nothing is ever invented: encashed + carried + lapsed always equals the balance, to the paisa.
 * A balance of zero does nothing. A negative balance (the policy let it go below zero) is left
 * exactly as it is and flagged, because only a person can decide what that means.
 */

export type CarryMode = 'NONE' | 'LIMIT' | 'ALL';

export interface YearEndInput {
  balance: number;
  carryMode: CarryMode;
  carryLimit: number | null;
  encashAllowed: boolean;
  encashLimit: number | null;
}

export interface YearEndPlan {
  encash: number;
  carry: number;
  lapse: number;
  /** True when the balance is below zero: nothing is posted and it needs a person's attention. */
  negative: boolean;
}

export function planYearEnd(input: YearEndInput): YearEndPlan {
  const balance = round2(input.balance);
  if (balance < 0) return { encash: 0, carry: 0, lapse: 0, negative: true };
  if (balance === 0) return { encash: 0, carry: 0, lapse: 0, negative: false };

  const encash = input.encashAllowed ? round2(Math.min(balance, input.encashLimit ?? balance)) : 0;
  const rest = round2(balance - encash);
  const carry = input.carryMode === 'ALL' ? rest : input.carryMode === 'LIMIT' ? round2(Math.min(rest, input.carryLimit ?? 0)) : 0;
  const lapse = round2(balance - encash - carry);
  return { encash, carry, lapse, negative: false };
}

/** The ledger entries that closing posts for one plan. Amounts follow the ledger's sign rules. */
export interface ClosingEntry {
  yearSide: 'THIS_YEAR' | 'NEXT_YEAR';
  entryType: 'ENCASHMENT' | 'LAPSE' | 'ADJUSTMENT' | 'CARRY_FORWARD';
  amount: number;
  reason: string;
}

export function closingEntries(plan: YearEndPlan, labels: { thisYear: string; nextYear: string }): ClosingEntry[] {
  const out: ClosingEntry[] = [];
  if (plan.encash > 0) out.push({ yearSide: 'THIS_YEAR', entryType: 'ENCASHMENT', amount: -plan.encash, reason: `Year-end ${labels.thisYear}: encashed (recorded only, no payroll effect)` });
  if (plan.lapse > 0) out.push({ yearSide: 'THIS_YEAR', entryType: 'LAPSE', amount: -plan.lapse, reason: `Year-end ${labels.thisYear}: unused days lapsed` });
  if (plan.carry > 0) {
    out.push({ yearSide: 'THIS_YEAR', entryType: 'ADJUSTMENT', amount: -plan.carry, reason: `Year-end ${labels.thisYear}: carried forward to ${labels.nextYear}` });
    out.push({ yearSide: 'NEXT_YEAR', entryType: 'CARRY_FORWARD', amount: plan.carry, reason: `Carried forward from ${labels.thisYear}` });
  }
  return out;
}

/** The phrase the Director types to confirm closing a year. */
export const closePhrase = (label: string): string => `CLOSE ${label}`;
