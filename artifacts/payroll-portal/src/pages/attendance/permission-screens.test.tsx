import assert from 'node:assert/strict';
import test from 'node:test';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderToStaticMarkup } from 'react-dom/server';
import { clockText, minutesOf, permissionDecisionLine, permissionWhen } from './permission-helpers';
import { PermissionRequestsPanel } from './permission-requests-panel';
import { permissionKeys, type PermissionRequest } from './permission-requests-api';

const base: PermissionRequest = {
  id: '8a3f1c52-7d1e-4b0a-9a55-0c2f6b8d1e77', status: 'PENDING', employeeId: 7, employeeCode: 'T001', employeeName: 'Asha Rao', campusName: 'Main Campus',
  date: '2026-09-08', startTime: '10:00', endTime: '11:30', reason: 'Doctor appointment', submittedVia: 'WHATSAPP_LINK',
  submittedAt: '2020-01-01 09:00:00+00', decidedVia: null, decidedAt: null, decisionNote: null, cancelledBy: null, cancelReason: null,
};

test('times and lengths read naturally', () => {
  assert.equal(clockText('00:30'), '12:30 AM');
  assert.equal(clockText('09:05'), '9:05 AM');
  assert.equal(clockText('12:00'), '12:00 PM');
  assert.equal(clockText('15:45'), '3:45 PM');
  assert.equal(minutesOf(base), 90);
  assert.equal(permissionWhen(base), '08 Sep 2026, 10:00 AM to 11:30 AM (1 hour 30 minutes)');
  assert.equal(permissionWhen({ ...base, endTime: '10:20' }), '08 Sep 2026, 10:00 AM to 10:20 AM (20 minutes)');
  assert.equal(permissionWhen({ ...base, endTime: '11:00' }), '08 Sep 2026, 10:00 AM to 11:00 AM (1 hour)');
});

test('the history line says who decided, how and why', () => {
  assert.equal(permissionDecisionLine(base), null);
  assert.equal(permissionDecisionLine({ ...base, status: 'APPROVED', decidedVia: 'WHATSAPP' }), 'Approved by the Director on WhatsApp');
  assert.equal(permissionDecisionLine({ ...base, status: 'REJECTED', decidedVia: 'WEB', decisionNote: 'Staff meeting then' }), 'Not approved by the Director on the web: Staff meeting then');
  assert.equal(permissionDecisionLine({ ...base, status: 'CANCELLED', cancelledBy: 'EMPLOYEE', cancelReason: 'Plans changed' }), 'Cancelled by the employee: Plans changed');
  assert.equal(permissionDecisionLine({ ...base, status: 'CANCELLED', cancelledBy: 'ADMIN' }), 'Cancelled by an administrator');
});

function render(isDirector: boolean, permissions: PermissionRequest[]) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(permissionKeys.list('PENDING'), { permissions, counts: { PENDING: permissions.length, APPROVED: 4, REJECTED: 1, CANCELLED: 2 } });
  return renderToStaticMarkup(<QueryClientProvider client={client}><PermissionRequestsPanel isDirector={isDirector} /></QueryClientProvider>);
}
const approveButton = (html: string) => html.match(/<button[^>]*>(?:(?!<\/button>).)*Approve<\/button>/)?.[0] ?? '';

test('the Director sees a pending permission with working buttons and counts on the tabs', () => {
  const html = render(true, [base]);
  assert.match(html, /Asha Rao/);
  assert.match(html, /08 Sep 2026, 10:00 AM to 11:30 AM \(1 hour 30 minutes\)/);
  assert.match(html, /Doctor appointment/);
  assert.match(html, /Pending \(1\)/);
  assert.match(html, /Approved \(4\)/);
  assert.match(html, /Waiting \d+ days?/);
  assert.match(html, /use no leave balance/);
  const approve = approveButton(html);
  assert.ok(approve && !/ disabled=""/.test(approve));
  assert.ok(!/Only the Director can approve or reject\./.test(html));
});

test('a non-Director cannot approve or reject, and is told why', () => {
  const html = render(false, [base]);
  assert.match(approveButton(html), / disabled=""/);
  assert.match(html, /Only the Director can approve or reject\./);
  assert.match(html, /Cancel permission/);
});

test('an empty list says so', () => {
  assert.match(render(true, []), /No permission requests are waiting for a decision\./);
});

test('the Director can enter a permission for an employee: the form asks for who, which day and the times', async () => {
  const { PermissionEntryDialog, minutesText, missingForPermission } = await import('./permission-entry-dialog');
  assert.equal(minutesText(90), '1 hour 30 minutes');
  assert.equal(minutesText(60), '1 hour');
  assert.equal(minutesText(20), '20 minutes');
  assert.equal(missingForPermission({ employee: false, date: false, start: true, end: true }), 'an employee and a date');
  assert.equal(missingForPermission({ employee: true, date: true, start: false, end: true }), 'a start time');
  const client = new QueryClient();
  const html = renderToStaticMarkup(<QueryClientProvider client={client}><PermissionEntryDialog onClose={() => {}} /></QueryClientProvider>);
  // The dialog renders in a portal, so a server render shows nothing; the helpers above carry the logic.
  assert.equal(typeof html, 'string');
});

test('the Director sees when a permission is over the free time, and what approving it costs', () => {
  const over: PermissionRequest = { ...base, charge: { kind: 'IF_APPROVED', text: '0.5 days will be taken from Earned Leave', usedMinutes: 60, thisMinutes: 60, freeMinutes: 90, days: 0.5, paidDays: 0.5, lopDays: 0, leaveTypeName: 'Earned Leave' } };
  const client = new QueryClient();
  client.setQueryData(permissionKeys.list('PENDING'), { permissions: [over, { ...base, id: 'other', employeeName: 'Ravi Kumar' }], counts: { PENDING: 2, APPROVED: 0, REJECTED: 0, CANCELLED: 0 } });
  const html = renderToStaticMarkup(<QueryClientProvider client={client}><PermissionRequestsPanel isDirector /></QueryClientProvider>);
  assert.equal((html.match(/data-testid="over-limit-note"/g) ?? []).length, 1, 'only the request over the limit is marked');
  assert.match(html, /Over the monthly limit/);
  assert.match(html, /Used this month: 1 hour of 1 hour 30 minutes free\. With this request: 2 hours\./);
  assert.match(html, /If approved, 0\.5 days will be taken from Earned Leave/);
});

test('free-time lines read naturally', async () => {
  const { freeTimeLine, lengthText } = await import('./permission-helpers');
  assert.equal(lengthText(90), '1 hour 30 minutes');
  assert.equal(freeTimeLine({ usedMinutes: null, thisMinutes: 60, freeMinutes: 90 }), null);
});
