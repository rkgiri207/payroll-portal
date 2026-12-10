import assert from 'node:assert/strict';
import test from 'node:test';
import type { Queryable } from '../attendance/db';
import type { AttendanceSettings } from '../attendance/settings';
import { hmNumber, notifyHmOfLeave, notifyHmOfLeaveOutcome, notifyHmOfPermission, notifyHmOfPermissionOutcome } from './hmNotifications';
import { LEAVE_TEMPLATES } from './leaveTemplates';
import type { PermissionListItem } from './permissionStore';
import type { RequestListItem } from './requestQueries';

const settings = { templateLanguage: 'en', directorWhatsapp: '919000000001' } as unknown as AttendanceSettings;

/** Stands in for the database: campus 1 has an H.M., campus 2 has none. Records every queued message. */
function fake() {
  const queued: unknown[][] = [];
  const q = {
    async query(sql: string, params: unknown[] = []) {
      if (/select hm_whatsapp_e164 from campuses/.test(sql)) return { rows: [{ hm_whatsapp_e164: params[0] === 1 ? '919876543210' : null }], rowCount: 1 };
      if (/insert into notification_outbox/.test(sql)) { queued.push(params); return { rows: [{ id: `m${queued.length}` }], rowCount: 1 }; }
      return { rows: [], rowCount: 0 };
    },
  } as unknown as Queryable;
  return { q, queued };
}

const leave = (over: Partial<RequestListItem> = {}): RequestListItem => ({
  id: 'r1', status: 'PENDING', employeeId: 7, employeeCode: 'T001', employeeName: 'Asha Rao', leaveTypeId: 1, leaveTypeName: 'Casual Leave',
  academicYearId: 1, academicYearLabel: '2026-27', campusId: 1, campusName: 'Main Campus', startDate: '2026-09-07', endDate: '2026-09-08', dayMode: 'FULL',
  reason: 'Family function', totalDays: 2, paidDays: 2, lopDays: 0, submittedVia: 'WHATSAPP_LINK', submittedAt: '', decidedVia: null, decidedAt: null,
  decisionNote: null, cancelledBy: null, cancelReason: null, ...over,
});
const permission = (over: Partial<PermissionListItem> = {}): PermissionListItem => ({
  id: 'p1', status: 'PENDING', employeeId: 7, employeeCode: 'T001', employeeName: 'Asha Rao', campusId: 1, campusName: 'Main Campus', date: '2026-09-07',
  startTime: '10:00', endTime: '11:00', reason: 'Doctor appointment', submittedVia: 'WHATSAPP_LINK', decidedVia: null, decisionNote: null, cancelledBy: null, cancelReason: null, ...over,
} as PermissionListItem);

// params of enqueueMessage: type, to, employee, event, exception, kind, mode, template, language, payload json, key
const view = (p: unknown[]) => ({ type: p[0], to: p[1], kind: p[5], template: p[7], payload: JSON.parse(p[9] as string), key: p[10] });

test('a new leave request goes to the campus H.M. with no buttons', async () => {
  const { q, queued } = fake();
  assert.ok(await notifyHmOfLeave(q, settings, leave()));
  const m = view(queued[0]!);
  assert.deepEqual([m.type, m.to, m.kind, m.template, m.key], ['HM', '919876543210', 'HM_LEAVE_REQUEST', 'hm_leave_request', 'hm-leave-request:r1']);
  assert.equal(m.payload.buttons, undefined, 'the H.M. can never approve or reject');
  assert.equal(m.payload.params.length, 7);
});

test('a campus without an H.M. number sends nothing', async () => {
  const { q, queued } = fake();
  assert.equal(await hmNumber(q, 2), null);
  assert.equal(await notifyHmOfLeave(q, settings, leave({ campusId: 2 })), null);
  assert.equal(await notifyHmOfPermission(q, settings, permission({ campusId: 2 })), null);
  assert.equal(await notifyHmOfLeaveOutcome(q, settings, leave({ campusId: 2, status: 'APPROVED' })), null);
  assert.equal(queued.length, 0);
});

test('the request alert is only for pending requests; the outcome is only for decided ones', async () => {
  const { q, queued } = fake();
  assert.equal(await notifyHmOfLeave(q, settings, leave({ status: 'APPROVED' })), null);
  assert.equal(await notifyHmOfLeaveOutcome(q, settings, leave({ status: 'PENDING' })), null);
  assert.equal(await notifyHmOfPermission(q, settings, permission({ status: 'REJECTED' })), null);
  assert.equal(await notifyHmOfPermissionOutcome(q, settings, permission({ status: 'PENDING' })), null);
  assert.equal(queued.length, 0);
});

test('outcomes say what the Director decided, with the cost for approved leave', async () => {
  const { q, queued } = fake();
  await notifyHmOfLeaveOutcome(q, settings, leave({ status: 'APPROVED', lopDays: 1, paidDays: 1 }));
  await notifyHmOfLeaveOutcome(q, settings, leave({ status: 'REJECTED', decisionNote: 'Exams' }));
  await notifyHmOfPermissionOutcome(q, settings, permission({ status: 'APPROVED' }));
  const [a, b, c] = queued.map(view);
  assert.deepEqual(a!.payload.params.slice(5), ['approved', '1 day without pay.']);
  assert.deepEqual(b!.payload.params.slice(5), ['not approved', 'Reason: Exams.']);
  assert.deepEqual([c!.kind, c!.template, c!.key, c!.payload.params.slice(6)], ['HM_PERMISSION_OUTCOME', 'hm_permission_outcome', 'hm-permission-outcome:p1:APPROVED', ['approved', 'No further action is needed.']]);
});

test('the four H.M. templates are new, button-free and follow Meta\'s rules', () => {
  const keys = ['hmLeaveRequest', 'hmPermissionRequest', 'hmLeaveOutcome', 'hmPermissionOutcome'] as const;
  const existing = ['leave_request', 'leave_decision', 'permission_request', 'permission_decision'];
  for (const key of keys) {
    const t = LEAVE_TEMPLATES[key];
    assert.ok(t.defaultName.startsWith('hm_') && !existing.includes(t.defaultName));
    assert.deepEqual(t.buttons, []);
    assert.ok(!/^\{\{/.test(t.body) && !/\}\}\.?$/.test(t.body));
  }
});
