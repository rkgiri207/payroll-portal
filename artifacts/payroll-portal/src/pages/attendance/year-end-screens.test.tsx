import assert from 'node:assert/strict';
import test from 'node:test';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Me } from './api';
import { keys } from './use-attendance';
import type { YearEndLine, YearEndPreview } from './year-end-api';
import { CheckStep, ConfirmStep, ReviewStep, YearEndView } from './year-end-tab';

const year = { id: 1, label: '2026-27', startDate: '2026-06-12', endDate: '2027-04-23' };
const next = { id: 2, label: '2027-28', startDate: '2027-06-12', endDate: '2028-04-23' };
const line = (over: Partial<YearEndLine> = {}): YearEndLine => ({
  employeeId: 1, employeeCode: 'T001', employeeName: 'Asha Rao', active: true, leaveTypeId: 1, leaveType: 'Casual Leave',
  balance: 7.5, encash: 0, carry: 3, lapse: 4.5, negative: false, ...over,
});
const preview = (over: Partial<YearEndPreview> = {}): YearEndPreview => ({
  year, nextYear: next, closed: null, blockers: [], canClose: true, confirmPhrase: 'CLOSE 2026-27',
  lines: [
    line(),
    line({ employeeId: 2, employeeCode: 'T002', employeeName: 'Bala Kumar', leaveType: 'Sick Leave', leaveTypeId: 3, balance: 5, encash: 2, carry: 0, lapse: 3 }),
    line({ employeeId: 3, employeeCode: 'T003', employeeName: 'Chitra Devi', balance: -1.5, carry: 0, lapse: 0, negative: true }),
    line({ employeeId: 4, employeeCode: 'T004', employeeName: 'Dev Anand', active: false, balance: 2, carry: 2, lapse: 0 }),
  ],
  totals: { employees: 3, entries: 8, encash: 2, carry: 5, lapse: 7.5, negativeBalances: 1, inactiveEmployees: 1 },
  byType: [
    { leaveType: 'Casual Leave', employees: 3, balance: 8, encash: 0, carry: 5, lapse: 4.5 },
    { leaveType: 'Sick Leave', employees: 1, balance: 5, encash: 2, carry: 0, lapse: 3 },
  ],
  ...over,
});

function render(node: React.ReactElement, role: Me['role'] = 'DIRECTOR'): string {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(keys.me, { userId: 1, role, canEditDirectorSettings: role === 'DIRECTOR', whatsappMode: 'stub' } satisfies Me);
  return renderToStaticMarkup(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
}

test('check step: ready when nothing blocks, with the warnings worth a look', () => {
  const html = render(<CheckStep data={preview()} onNext={() => {}} />);
  assert.match(html, /data-testid="ye-ready"/);
  assert.match(html, /Ready to close 2026-27/);
  assert.match(html, /1 balance is below zero\. Closing leaves it exactly as it is/);
  assert.match(html, /1 inactive employee has a balance/);
  assert.match(html, /Encashed<\/strong>: only for employees where encashment is allowed/);
  assert.match(html, /Review what will happen/);
});

test('check step: every reason the year cannot be closed yet is shown, and review is still possible', () => {
  const data = preview({
    canClose: false,
    blockers: [
      { code: 'NOT_ENDED', message: '2026-27 runs until 2027-04-23. It can be closed from the day after.' },
      { code: 'PENDING_REQUESTS', count: 2, message: '2 leave requests are still waiting for a decision in 2026-27. Approve or reject them first.' },
    ],
  });
  const html = render(<CheckStep data={data} onNext={() => {}} />);
  assert.ok(!/data-testid="ye-ready"/.test(html));
  assert.match(html, /runs until 2027-04-23/);
  assert.match(html, /2 leave requests are still waiting/);
  assert.match(html, /Nothing is changed until the last step/);
  assert.match(html, /Review what will happen/);
});

test('review step: totals, a table by leave type, and each employee with a plain outcome', () => {
  const html = render(<ReviewStep data={preview()} onBack={() => {}} onNext={() => {}} />);
  assert.match(html, /data-testid="ye-stat-carried-forward"[\s\S]*?>5</);
  assert.match(html, /data-testid="ye-stat-lapsed"[\s\S]*?>7\.5</);
  assert.match(html, /data-testid="ye-stat-encashed"[\s\S]*?>2</);
  assert.match(html, /recorded only/);
  assert.equal((html.match(/data-testid="ye-type-row"/g) ?? []).length, 2);
  assert.equal((html.match(/data-testid="ye-line"/g) ?? []).length, 4);
  assert.match(html, /Asha Rao[\s\S]*?Carry forward 3, lapse 4\.5/);
  assert.match(html, /Bala Kumar[\s\S]*?Encash 2, lapse 3/);
  assert.match(html, /Chitra Devi[\s\S]*?Below zero: left as it is/);
  assert.match(html, /Dev Anand[\s\S]*?Inactive/);
  assert.match(html, /4 balances\./);
});

test('review step: nothing to post says so', () => {
  const empty = preview({ lines: [], byType: [], totals: { employees: 0, entries: 0, encash: 0, carry: 0, lapse: 0, negativeBalances: 0, inactiveEmployees: 0 } });
  const html = render(<ReviewStep data={empty} onBack={() => {}} onNext={() => {}} />);
  assert.match(html, /No employee has a balance in this year, so closing has nothing to post/);
});

test('confirm step: the Director must type the phrase, and the button starts disabled', () => {
  const html = render(<ConfirmStep data={preview()} yearId={1} onBack={() => {}} />);
  assert.match(html, /This cannot be undone from this screen/);
  assert.match(html, /8 ledger entries for 3 employees/);
  assert.match(html, /5 days carried forward to 2027-28, 7\.5 lapsed, 2 encashed/);
  assert.match(html, /CLOSE 2026-27/);
  assert.match(html, /<button[^>]*disabled[^>]*data-testid="ye-close-button"|data-testid="ye-close-button"[^>]*disabled/, 'disabled until the phrase is typed');
  assert.ok(!/data-testid="ye-not-director"/.test(html));
});

test('confirm step: an admin who is not the Director can look but not close', () => {
  const html = render(<ConfirmStep data={preview()} yearId={1} onBack={() => {}} />, 'ADMIN');
  assert.match(html, /data-testid="ye-not-director"/);
  assert.match(html, /Only the Director can close an academic year/);
  assert.match(html, /<input[^>]*id="ye-phrase"[^>]*disabled/);
});

test('confirm step: while the year is blocked, closing is off even for the Director', () => {
  const data = preview({ canClose: false, blockers: [{ code: 'NOT_ENDED', message: '2026-27 runs until 2027-04-23. It can be closed from the day after.' }] });
  const html = render(<ConfirmStep data={data} yearId={1} onBack={() => {}} />);
  assert.match(html, /data-testid="ye-confirm-blocked"/);
  assert.match(html, /<input[^>]*id="ye-phrase"[^>]*disabled/);
});

test('a closed year shows what happened and offers no wizard', () => {
  const data = preview({
    closed: { closedAt: '2027-05-01 10:30', employees: 4, entries: 8, encashed: 2, carried: 9.25, lapsed: 13.5 },
    blockers: [{ code: 'ALREADY_CLOSED', message: 'closed' }], canClose: false,
  });
  const html = render(<YearEndView data={data} yearId={1} />);
  assert.match(html, /data-testid="ye-closed"/);
  assert.match(html, /2026-27 is closed/);
  assert.match(html, /9\.25 days carried forward to 2027-28, 13\.5 lapsed, 2 encashed/);
  assert.match(html, /A year can only be closed once/);
  assert.ok(!/data-testid="ye-steps"/.test(html));
});

test('the wizard starts on the check step', () => {
  const html = render(<YearEndView data={preview()} yearId={1} />);
  assert.match(html, /data-testid="ye-steps"/);
  assert.match(html, /1\. Check/);
  assert.match(html, /data-testid="ye-check"/);
  assert.ok(!/data-testid="ye-review"/.test(html));
});
