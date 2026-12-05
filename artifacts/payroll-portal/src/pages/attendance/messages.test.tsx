import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MessageTable, type LoggedMessage } from './messages';

(globalThis as { React?: typeof React }).React = React;

const msg = (over: Partial<LoggedMessage>): LoggedMessage => ({
  id: 'msg:1', receivedAt: '2026-12-05T04:30:00Z', employeeId: 1, employeeName: 'Test Person', fromMasked: '******0002', command: 'HELP', outcome: 'REPLIED', detail: null,
  state: 'REPLIED', replies: [{ id: 'r1', kind: 'HELP', status: 'DELIVERED', text: 'Send IN or OUT', lastError: null, attempts: 1, createdAt: '2026-12-05T04:30:02Z', sentAt: '2026-12-05T04:30:03Z', deliveredAt: '2026-12-05T04:30:05Z' }], ...over,
});

test('the table shows the command, our reply, its delivery and the result', () => {
  const html = renderToStaticMarkup(<MessageTable rows={[msg({})]} />);
  assert.match(html, /Test Person/);
  assert.match(html, /HELP/);
  assert.match(html, /Send IN or OUT/);
  assert.match(html, /Delivered/);
  assert.match(html, /Reply sent/);
});

test('a failed reply shows why, and a missing reply is flagged', () => {
  const failed = msg({ id: 'msg:2', state: 'FAILED', replies: [{ id: 'r2', kind: 'HELP', status: 'FAILED', text: 'Your balance', lastError: '131047 re-engagement', attempts: 5, createdAt: '2026-12-05T04:30:02Z', sentAt: null, deliveredAt: null }] });
  const none = msg({ id: 'msg:3', state: 'NO_REPLY', replies: [] });
  const html = renderToStaticMarkup(<MessageTable rows={[failed, none]} />);
  assert.match(html, /131047 re-engagement/);
  assert.match(html, /tried 5 times/);
  assert.match(html, /Reply failed/);
  assert.match(html, /No reply/);
});

test('an unknown number and a link message show nothing private', () => {
  const html = renderToStaticMarkup(<MessageTable rows={[msg({ employeeId: null, employeeName: null, command: null, outcome: 'IGNORED_UNREGISTERED', state: 'NOT_NEEDED', replies: [] }),
    msg({ id: 'msg:4', command: 'IN', replies: [{ id: 'r3', kind: 'LINK', status: 'SENT', text: null, lastError: null, attempts: 1, createdAt: '2026-12-05T04:30:02Z', sentAt: null, deliveredAt: null }] })]} />);
  assert.match(html, /Unknown number/);
  assert.match(html, /Number not registered/);
  assert.match(html, /A one-time link was sent/);
});

test('an empty list says so', () => {
  assert.match(renderToStaticMarkup(<MessageTable rows={[]} />), /No messages for these choices/);
});
