import assert from 'node:assert/strict';
import test from 'node:test';
import { isProblem, matchReplies, parseFilter, replyState, type LoggedReply } from './messageLog';

const reply = (over: Partial<LoggedReply & { key: string; employeeId: number | null }>): LoggedReply & { key: string; employeeId: number | null } => ({
  id: 'r', kind: 'HELP', status: 'DELIVERED', text: 'Hello', lastError: null, attempts: 1, createdAt: new Date('2026-12-05T04:00:05Z'), sentAt: null, deliveredAt: null,
  key: 'reply:w1:help', employeeId: 7, ...over,
});

test('a message gets the right reply state', () => {
  assert.equal(replyState('REPLIED', [{ status: 'DELIVERED' }]), 'REPLIED');
  assert.equal(replyState('REPLIED', [{ status: 'FAILED' }]), 'FAILED');
  assert.equal(replyState('REPLIED', [{ status: 'FAILED' }, { status: 'READ' }]), 'REPLIED');
  assert.equal(replyState('REPLIED', [{ status: 'QUEUED' }]), 'PENDING');
  assert.equal(replyState('REPLIED', []), 'NO_REPLY');
  assert.equal(replyState('ERROR', []), 'ERROR');
  assert.equal(replyState('IGNORED_NOT_COMMAND', []), 'NOT_NEEDED');
  assert.equal(replyState('IGNORED_UNREGISTERED', []), 'NOT_NEEDED');
  assert.equal(['FAILED', 'NO_REPLY', 'ERROR'].every(s => isProblem(s as never)), true);
  assert.equal(isProblem('REPLIED'), false);
});

test('replies are matched by message id, and a link by person and time', () => {
  const at = new Date('2026-12-05T04:00:00Z');
  const outbox = [
    reply({ id: 'a', key: 'reply:w1:help' }),
    reply({ id: 'b', key: 'reply:w2:help' }),
    reply({ id: 'c', kind: 'LINK', key: 'link:9', createdAt: new Date('2026-12-05T04:00:30Z') }),
    reply({ id: 'd', kind: 'LINK', key: 'link:10', createdAt: new Date('2026-12-05T04:20:00Z') }),
    reply({ id: 'e', kind: 'LINK', key: 'link:11', createdAt: new Date('2026-12-05T04:00:30Z'), employeeId: 8 }),
  ];
  assert.deepEqual(matchReplies('msg:w1', at, 7, 'IN', outbox).map(r => r.id), ['a', 'c']);
  assert.deepEqual(matchReplies('msg:w2', at, 7, 'OUT', outbox).map(r => r.id), ['b', 'c']);
  assert.deepEqual(matchReplies('msg:w1', at, 7, 'HELP', outbox).map(r => r.id), ['a']);
  assert.equal('key' in matchReplies('msg:w1', at, 7, 'IN', outbox)[0]!, false);
});

test('the filter checks dates, employee and command', () => {
  assert.deepEqual(parseFilter({}, '2026-12-05'), { ok: true, value: { from: '2026-12-05', to: '2026-12-05', employeeId: null, command: null, problemsOnly: false, limit: 200 } });
  assert.equal(parseFilter({ from: '2026-12-06', to: '2026-12-05' }, '2026-12-05').ok, false);
  assert.equal(parseFilter({ from: '2026-01-01', to: '2026-12-05' }, '2026-12-05').ok, false);
  assert.equal(parseFilter({ command: 'drop' }, '2026-12-05').ok, false);
  assert.equal(parseFilter({ employeeId: 'x' }, '2026-12-05').ok, false);
  const ok = parseFilter({ command: 'help', employeeId: '7', problemsOnly: 'true', limit: '9999' }, '2026-12-05');
  assert.deepEqual(ok.ok && ok.value, { from: '2026-12-05', to: '2026-12-05', employeeId: 7, command: 'HELP', problemsOnly: true, limit: 500 });
});
