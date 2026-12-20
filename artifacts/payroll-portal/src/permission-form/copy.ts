import { NETWORK_PROBLEM, STATUS_LABELS, minutesLeft, type Message } from '../leave-form/copy';
import type { Charge, ClosedState, Draft, PermissionInfo } from './api';

/** Plain, short wording for a phone screen. Every sentence says what happened and what to do next. */

export { NETWORK_PROBLEM, STATUS_LABELS, minutesLeft };
export type { Message };

export function closedCopy(state: ClosedState): Message {
  switch (state) {
    case 'EXPIRED':
      return { title: 'This link has expired', body: 'Please send PERMISSION on WhatsApp to get a new link.' };
    case 'USED':
      return { title: 'This link was already used', body: 'To ask again or to cancel a request, send PERMISSION on WhatsApp for a new link.' };
    case 'UNAVAILABLE':
      return { title: 'Permission is not available right now', body: 'Please contact the school administration.' };
    default:
      return { title: 'This link does not work', body: 'Please send PERMISSION on WhatsApp to get a new link.' };
  }
}

export const NO_YEAR: Message = {
  title: 'No academic year is set up for today',
  body: 'Permission can only be requested within an academic year. Please contact the school administration.',
};

/** How long a permission is, in words. */
export function lengthText(minutes: number): string {
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? '' : 's'}`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${h} hour${h === 1 ? '' : 's'}${m ? ` ${m} minute${m === 1 ? '' : 's'}` : ''}`;
}

/** The limits the Director has set, as one short line (empty when there are none). */
/** What the employee is told when a request goes over the month's free time: who pays, and that the Director must approve. */
export function chargeNotice(c: Charge): { tone: 'warn' | 'bad'; title: string; body: string } {
  const days = (n: number) => `${n} day${n === 1 ? '' : 's'}`;
  const total = lengthText(c.usedMinutes + c.thisMinutes);
  const intro = `Your free permission time this month is ${lengthText(c.freeMinutes)}. This request takes you to ${total}.`;
  if (c.lopDays > 0) {
    const paid = c.paidDays > 0 ? ` ${days(c.paidDays)} will be taken from your ${c.leaveTypeName}, and` : '';
    return {
      tone: 'bad', title: 'Warning: this will be loss of pay',
      body: `${intro}${paid} ${days(c.lopDays)} of pay will be deducted if the Director approves it. You can shorten the request to stay within your free time.`,
    };
  }
  return {
    tone: 'warn', title: 'This goes over your free time',
    body: `${intro} It will cost ${days(c.days)}, taken from your ${c.leaveTypeName}${c.balance !== null ? ` (${c.balance} ${c.balance === 1 ? 'day' : 'days'} available)` : ''}. The Director must approve it.`,
  };
}

export function limitsLine(l: PermissionInfo['limits']): string {
  const parts: string[] = [];
  if (l.freeMinutes != null) parts.push(`${lengthText(l.usedMinutes ?? 0)} of ${lengthText(l.freeMinutes)} free permission time used this month`);
  if (l.maxPerMonth !== null) parts.push(`${l.usedThisMonth} of ${l.maxPerMonth} permissions used this month`);
  if (l.maxMinutes !== null) parts.push(`each can be up to ${lengthText(l.maxMinutes)}`);
  return parts.join('; ');
}

/** Is the draft complete enough to ask the server about? */
export const canPreview = (d: Draft): boolean => d.date !== '' && d.startTime !== '' && d.endTime !== '';
