import assert from 'node:assert/strict';
import test from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { ChangeSummary, optionText } from './change-type-dialog';
import { OverLimitBox } from './leave-request-dialogs';
import type { LeaveRequest, TypeOption } from './leave-requests-api';
import { availableText, RequestCard, usedText } from './leave-requests';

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

test('a pending card shows what earlier requests leave for it', () => {
  const html = card(request({
    status: 'PENDING', totalDays: 2, lopDays: 2, ifApproved: { ok: true, paidDays: 2, lopDays: 0, balance: 2, paidFrom: { typeId: 1, name: 'Paid Leave' } },
    forecast: { earlierDays: 1, earlierDate: '2026-12-14', remaining: 1, leftAfter: null, paidDays: 1, lopDays: 1 },
  }));
  assert.match(html, /After earlier requests: 1 day</);
  assert.match(html, /2 available paid days will be used\. It will be saved as Paid Leave\./);
  assert.match(html, /If earlier requests are approved first: 1 paid, 1 without pay/);
  assert.doesNotMatch(card(request({ status: 'PENDING' })), /After earlier requests/);
});

test('an approved request says its paid days were used automatically', () => {
  const html = card(request({ leaveTypeName: 'Paid Leave', paidDays: 1, lopDays: 0, typeChange: { from: 'Unpaid Leave', to: 'Paid Leave', at: '2026-12-08', reason: '', auto: true } }));
  assert.match(html, /Applied as Unpaid Leave\. The available paid day was used automatically\./);
  assert.doesNotMatch(html, /Changed from/);
  assert.equal(usedText('Unpaid Leave', 2), 'Applied as Unpaid Leave. 2 available paid days were used automatically.');
});

test('a full date names who is on leave, and only the Director gets the tick box', () => {
  const info = { cap: 2, full: [{ date: '2026-12-28', campusName: 'Main', people: [{ name: 'First', status: 'APPROVED' as const }, { name: 'Second', status: 'PENDING' as const }] }] };
  const box = (isDirector: boolean) => renderToStaticMarkup(<OverLimitBox info={info} isDirector={isDirector} allow why="" onAllow={() => {}} onWhy={() => {}} />);
  assert.match(box(true), /already has 2 people on leave at Main \(limit 2\)/);
  assert.match(box(true), /First \(approved\), Second \(pending\)/);
  assert.match(box(true), /type="checkbox"/);
  assert.match(box(true), /Why is this allowed/);
  assert.doesNotMatch(box(false), /type="checkbox"/);
  assert.match(card(request({ status: 'PENDING', overLimit: 'Medical emergency' })), /Over the limit.*Allowed over the limit by the Director: Medical emergency/s);
});
