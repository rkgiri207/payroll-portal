import assert from 'node:assert/strict';
import test from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { BackupTable } from './index';
import { canRestore, failureText, RestoreStatus } from './restore';
import type { Backup, Restore } from './backup-data';

const b = (id: string, over: Partial<Backup> = {}): Backup => ({ id, createdAt: '2026-12-07T19:30:00Z', kind: 'nightly', status: 'OK', size: 1024 * 1024, reason: null, monthly: false, step: null, ...over });
const r = (over: Partial<Restore>): Restore => ({ id: '2026-12-09T14-00-00Z-restore', backupId: '2026-12-07T19-30-00Z-nightly', startedAt: '2026-12-09T14:00:00Z', status: 'RUNNING', step: 'Putting the database data back', safetyBackupId: null, finishedAt: null, reason: null, ...over });
const now = new Date('2026-12-09T14:03:07Z');

test('Restore is offered only on a successful backup, and only when the page allows it', () => {
  const list = [b('a'), b('f', { status: 'FAILED', size: null })];
  assert.equal(renderToStaticMarkup(<BackupTable backups={list} busyId={null} onDownload={() => {}} onRestore={() => {}} />).split('>Restore<').length - 1, 1);
  assert.doesNotMatch(renderToStaticMarkup(<BackupTable backups={list} busyId={null} onDownload={() => {}} />), />Restore</);
});

test('both the typed word and a password are needed', () => {
  assert.equal(canRestore('RESTORE', 'pw'), true);
  assert.equal(canRestore('restore', 'pw'), false);
  assert.equal(canRestore('RESTORE', ''), false);
});

test('a running restore shows its step and a timer; a finished one says what happened', () => {
  const running = renderToStaticMarkup(<RestoreStatus restore={r({})} waiting={null} now={now} />);
  assert.match(running, /step 4 of 5/);
  assert.match(running, /00:03:07/);
  const done = renderToStaticMarkup(<RestoreStatus restore={r({ status: 'OK', safetyBackupId: '2026-12-09T14-00-30Z-manual' })} waiting={null} now={now} />);
  assert.match(done, /Restore finished/);
  assert.match(done, /safety backup/);
  const failed = renderToStaticMarkup(<RestoreStatus restore={r({ status: 'FAILED', reason: 'layout has changed' })} waiting={null} now={now} />);
  assert.match(failed, /Restore failed: layout has changed/);
  assert.match(renderToStaticMarkup(<RestoreStatus restore={null} waiting={new Date('2026-12-09T14:03:00Z')} now={now} />), /Waiting for it to start/);
  assert.equal(renderToStaticMarkup(<RestoreStatus restore={null} waiting={null} now={now} />), '');
});

test('a failed restore says what it means for the data, without repeating itself', () => {
  assert.equal(failureText({ reason: 'The layout has changed. Nothing was changed.', step: 'Checking the chosen backup' }), 'The layout has changed. Nothing was changed.');
  assert.equal(failureText({ reason: 'Could not open the file', step: 'Downloading and opening the chosen backup' }), 'Could not open the file. Nothing was changed.');
  assert.match(failureText({ reason: 'A statement failed', step: 'Putting the database data back' }), /all-or-nothing/);
  assert.match(failureText({ reason: 'Storage answered 500', step: 'Putting the uploaded files back' }), /database data was put back/);
  assert.equal(failureText({ reason: null, step: '' }), 'unknown reason.');
  assert.doesNotMatch(failureText({ reason: 'x.', step: 'Checking the chosen backup' }), /\.\./);
});
