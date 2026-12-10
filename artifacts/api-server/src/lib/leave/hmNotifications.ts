import type { Queryable } from '../attendance/db';
import { enqueueMessage } from '../attendance/outboxStore';
import type { AttendanceSettings } from '../attendance/settings';
import { niceDay } from './leaveEvaluate';
import { dayRangeText, splitText } from './leaveNotifications';
import { buildLeaveParams, LEAVE_TEMPLATES, type LeaveTemplateKey } from './leaveTemplates';
import { clockText } from './permissionEvaluate';
import { minutesBetween } from './permissionNotifications';
import type { PermissionListItem } from './permissionStore';
import type { RequestListItem } from './requestQueries';

/**
 * Information-only WhatsApp messages for the Head Master (H.M.) of the campus the request belongs to: the new request,
 * and what the Director decided. No Approve or Reject buttons: only the Director decides. A campus with no H.M. number
 * sends nothing. Same outbox rules as every other message: queued once (idempotency keys), retried, never lost.
 */

/** The H.M. number of a campus, or null when none is set. */
export async function hmNumber(q: Queryable, campusId: number): Promise<string | null> {
  const { rows } = await q.query<{ hm_whatsapp_e164: string | null }>('select hm_whatsapp_e164 from campuses where id = $1', [campusId]);
  return rows[0]?.hm_whatsapp_e164 ?? null;
}

const OUTCOME_WORD: Record<string, string> = { APPROVED: 'approved', REJECTED: 'not approved', CANCELLED: 'cancelled' };
const daysText = (n: number) => `${n} day${n === 1 ? '' : 's'}`;

const queue = (q: Queryable, settings: AttendanceSettings, to: string, employeeId: number, kind: 'HM_LEAVE_REQUEST' | 'HM_PERMISSION_REQUEST' | 'HM_LEAVE_OUTCOME' | 'HM_PERMISSION_OUTCOME',
  key: LeaveTemplateKey, values: unknown[], idempotencyKey: string) => enqueueMessage(q, {
  recipientType: 'HM', recipientE164: to, employeeId, kind, deliveryMode: 'TEMPLATE',
  templateName: LEAVE_TEMPLATES[key].defaultName, templateLanguage: settings.templateLanguage,
  payload: { params: buildLeaveParams(key, values) }, idempotencyKey,
});

export async function notifyHmOfLeave(q: Queryable, settings: AttendanceSettings, r: RequestListItem): Promise<string | null> {
  const to = await hmNumber(q, r.campusId);
  if (!to || r.status !== 'PENDING') return null;
  return queue(q, settings, to, r.employeeId, 'HM_LEAVE_REQUEST', 'hmLeaveRequest',
    [r.employeeName, r.employeeCode, r.campusName, r.leaveTypeName, dayRangeText(r), splitText(r), r.reason], `hm-leave-request:${r.id}`);
}

export async function notifyHmOfLeaveOutcome(q: Queryable, settings: AttendanceSettings, r: RequestListItem): Promise<string | null> {
  const to = await hmNumber(q, r.campusId);
  const outcome = OUTCOME_WORD[r.status];
  if (!to || !outcome) return null;
  const details = r.status === 'APPROVED'
    ? (r.lopDays <= 0 ? 'All days are paid.' : r.lopDays >= r.totalDays ? 'These days are without pay.' : `${daysText(r.lopDays)} without pay.`)
    : r.status === 'REJECTED' ? (r.decisionNote ? `Reason: ${r.decisionNote}.` : 'No reason was given.')
      : (r.cancelReason ? `Reason: ${r.cancelReason}.` : 'No further action is needed.');
  return queue(q, settings, to, r.employeeId, 'HM_LEAVE_OUTCOME', 'hmLeaveOutcome',
    [r.leaveTypeName, r.employeeName, r.employeeCode, r.campusName, dayRangeText(r), outcome, details], `hm-leave-outcome:${r.id}:${r.status}`);
}

export async function notifyHmOfPermission(q: Queryable, settings: AttendanceSettings, p: PermissionListItem): Promise<string | null> {
  const to = await hmNumber(q, p.campusId);
  if (!to || p.status !== 'PENDING') return null;
  const m = minutesBetween(p);
  return queue(q, settings, to, p.employeeId, 'HM_PERMISSION_REQUEST', 'hmPermissionRequest',
    [p.employeeName, p.employeeCode, p.campusName, niceDay(p.date), clockText(p.startTime), clockText(p.endTime), `${m} minute${m === 1 ? '' : 's'}`, p.reason], `hm-permission-request:${p.id}`);
}

export async function notifyHmOfPermissionOutcome(q: Queryable, settings: AttendanceSettings, p: PermissionListItem): Promise<string | null> {
  const to = await hmNumber(q, p.campusId);
  const outcome = OUTCOME_WORD[p.status];
  if (!to || !outcome) return null;
  const details = p.status === 'REJECTED' ? (p.decisionNote ? `Reason: ${p.decisionNote}.` : 'No reason was given.')
    : p.status === 'CANCELLED' && p.cancelReason ? `Reason: ${p.cancelReason}.` : 'No further action is needed.';
  return queue(q, settings, to, p.employeeId, 'HM_PERMISSION_OUTCOME', 'hmPermissionOutcome',
    [p.employeeName, p.employeeCode, p.campusName, niceDay(p.date), clockText(p.startTime), clockText(p.endTime), outcome, details], `hm-permission-outcome:${p.id}:${p.status}`);
}
