import assert from 'node:assert/strict';
import test from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { ChangeSummary, optionText } from './change-type-dialog';
import type { LeaveRequest, TypeOption } from './leave-requests-api';
import { availableText, RequestCard } from './leave-requests';

const request = (over: Partial<LeaveRequest> = {}) => ({
  id: 'x', status: 'APPROVED', employeeName: 'Sample', employeeCode: 'S001', campusName: 'Main', leaveTypeName: 'Unpaid Leave',
  academicYearLabel: '2026-27', startDate: '2026-12-28', endDate: '2026-12-28', dayMode: 'FULL', reason: 'Function',
  totalDays: 1, paidDays: 0, lopDays: 1, submittedVia: 'WHATSAPP_LINK', submittedAt: '2026-12-01T00:00:00Z', decidedVia: 'WEB', decidedAt: null,
  changeState: { available: 1.5, canChange: true, why: null }, ...over,
}) as unknown as LeaveRequest;

const card = (r: LeaveRequest, isDirector = true) => renderToStaticMarkup(<RequestCard r={r} isDirector={isDirector} onAct={() => {}} />);
const button = (html: string) => html.match(/<button[^>]*data-testid="change-type"[^>]*>/)?.[0] ?? '';

test('the card shows the available paid leave and a working button', () => {
  const html = card(request());
  assert.match(html, /Available paid leave: 1\.5 days/);
  assert.notEqual(button(html), '');
  assert.doesNotMatch(button(html), / disabled=""/);
  assert.equal(availableText(1), 'Available paid leave: 1 day');
});

test('with no balance the button is off and the card says why', () => {
  const html = card(request({ changeState: { available: 0, canChange: false, why: 'No paid leave balance, so the type cannot be changed.' } }));
  assert.match(button(html), / disabled=""/);
  assert.match(html, /No paid leave balance/);
});

test('only the Director gets the button, and a past change is shown', () => {
  const html = card(request({ typeChange: { from: 'Unpaid Leave', to: 'Casual Leave', at: '2026-12-08', reason: 'mistake' } }), false);
  assert.equal(button(html), '');
  assert.match(html, /Changed from Unpaid Leave to Casual Leave by the Director on .*2026: mistake/);
});

test('the confirmation compares now with after', () => {
  const option: TypeOption = { typeId: 2, name: 'Casual Leave', tracksBalance: true, balance: 1.5, paidDays: 1, lopDays: 0, balanceAfter: 0.5, why: null };
  const html = renderToStaticMarkup(<ChangeSummary request={request()} option={option} />);
  assert.match(html, /Unpaid Leave<\/td><td class="font-semibold">Casual Leave/);
  assert.match(html, /0\.5/);
  assert.equal(optionText(option), 'Casual Leave (available: 1.5 days)');
  assert.equal(optionText({ name: 'Unpaid Leave', tracksBalance: false, balance: 0 }), 'Unpaid Leave (without pay)');
});
