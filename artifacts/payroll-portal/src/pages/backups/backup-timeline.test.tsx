import assert from 'node:assert/strict';
import test from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { clock, NextBackup, nextNightly, Timeline, timelineDays } from './backup-timeline';

test('the next nightly backup is 1:00 AM India time', () => {
  // 10 Dec 2026, 12:00 UTC is 17:30 in India: next run 11 Dec 01:00 IST = 10 Dec 19:30 UTC.
  assert.equal(nextNightly(new Date('2026-12-10T12:00:00Z')).toISOString(), '2026-12-10T19:30:00.000Z');
  assert.equal(nextNightly(new Date('2026-12-10T19:30:00Z')).toISOString(), '2026-12-11T19:30:00.000Z');
  assert.equal(nextNightly(new Date('2026-12-10T21:00:00Z')).toISOString(), '2026-12-11T19:30:00.000Z');
});

test('the countdown reads hours, minutes and seconds', () => {
  assert.equal(clock(4 * 3_600_000 + 12 * 60_000 + 33_000), '04:12:33');
  assert.equal(clock(-5), '00:00:00');
  assert.match(renderToStaticMarkup(<NextBackup now={new Date('2026-12-10T12:00:00Z')} environment="production" running={null} />), /07:30:00/);
});

test('the timeline shows each of the last 14 days, in India dates', () => {
  const now = new Date('2026-12-10T12:00:00Z');
  const days = timelineDays([
    { createdAt: '2026-12-10T08:00:00Z', status: 'OK', kind: 'manual' },
    { createdAt: '2026-12-08T19:31:00Z', status: 'FAILED', kind: 'nightly' },   // 9 Dec 01:01 in India
    { createdAt: '2026-12-09T19:31:00Z', status: 'OK', kind: 'nightly' },      // 10 Dec 01:01 in India
  ], now);
  assert.equal(days.length, 14);
  assert.equal(days[13].date, '2026-12-10');
  assert.deepEqual([days[13].state, days[13].manual], ['OK', true]);
  assert.equal(days[12].state, 'FAILED');                                       // 9 Dec
  assert.equal(days[11].state, 'NONE');
  const html = renderToStaticMarkup(<Timeline days={days} />);
  assert.match(html, /10 Dec/);
  assert.match(html, /Failed/);
  assert.match(html, /No backup/);
});

test('while a backup runs, the timer counts up and says it can be left', () => {
  const html = renderToStaticMarkup(<NextBackup now={new Date('2026-12-10T12:02:05Z')} environment="test" running={{ since: new Date('2026-12-10T12:00:00Z') }} />);
  assert.match(html, /00:02:05/);
  assert.match(html, /close this page/);
});
