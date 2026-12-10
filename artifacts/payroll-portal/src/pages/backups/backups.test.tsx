import assert from 'node:assert/strict';
import test from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { BackupTable } from './index';
import { sizeText, typeText, whenText, type Backup } from './backup-data';

const b = (over: Partial<Backup>): Backup => ({ id: 'x', createdAt: '2026-12-07T19:30:00Z', kind: 'nightly', status: 'OK', size: 18 * 1024 * 1024, reason: null, monthly: false, step: null, ...over });

test('dates are shown in India time and sizes in plain units', () => {
  assert.match(whenText('2026-12-07T19:30:00Z'), /8 Dec 2026.*1:00/);
  assert.equal(sizeText(18 * 1024 * 1024), '18.0 MB');
  assert.equal(sizeText(500), '1 KB');
  assert.equal(sizeText(null), '-');
  assert.equal(typeText({ kind: 'nightly', monthly: true }), 'Nightly · monthly copy');
});

test('only a successful backup can be downloaded, and a failed one says why', () => {
  const html = renderToStaticMarkup(<BackupTable backups={[b({ id: 'a' }), b({ id: 'f', status: 'FAILED', size: null, reason: 'Connection refused' })]} busyId={null} onDownload={() => {}} />);
  assert.equal(html.split('>Download<').length - 1, 1);
  assert.match(html, /Connection refused/);
  assert.doesNotMatch(html, /Restore/);
});
