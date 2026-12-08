import assert from 'node:assert/strict';
import test from 'node:test';
import { validateLastDay } from './employeeLeaving';

test('the last working day must be a real date, not too far ahead', () => {
  assert.deepEqual(validateLastDay(undefined, '2026-12-05'), { ok: true, date: null });
  assert.deepEqual(validateLastDay('', '2026-12-05'), { ok: true, date: null });
  assert.deepEqual(validateLastDay('2026-12-20', '2026-12-05'), { ok: true, date: '2026-12-20' });
  assert.deepEqual(validateLastDay('2026-11-30', '2026-12-05'), { ok: true, date: '2026-11-30' });
  assert.equal(validateLastDay('2026-02-30', '2026-12-05').ok, false);
  assert.equal(validateLastDay('tomorrow', '2026-12-05').ok, false);
  assert.equal(validateLastDay(5, '2026-12-05').ok, false);
  assert.equal(validateLastDay('2027-06-01', '2026-12-05').ok, false);
});

test('a message from someone past their last working day first switches them off, then looks them up', async () => {
  const { findEmployeeByWhatsApp } = await import('./attendance/campusData');
  const seen: string[] = [];
  const db = { query: async (sql: string) => { seen.push(sql.trim().split(/\s+/).slice(0, 2).join(' ')); return { rows: [], rowCount: 0 }; } };
  assert.equal(await findEmployeeByWhatsApp(db as never, '919800000000'), null);
  assert.deepEqual(seen, ['update employees', 'select e.id,']);
});

test('someone who rejoins is not switched off again by their old last working day', async () => {
  const { planStatusChange, deactivateLeavers } = await import('./employeeLeaving');
  // A tiny stand-in for the two tables these functions touch.
  const state = { status: 'ACTIVE', lastDay: '2026-11-30' as string | null };
  const db = {
    query: async (sql: string, params: unknown[] = []) => {
      if (/from service_history/.test(sql)) return { rows: [], rowCount: 0 };   // not waiting to rejoin
      if (/set last_working_day = null/.test(sql)) { const n = state.lastDay ? 1 : 0; state.lastDay = null; return { rows: [], rowCount: n }; }
      if (/update employees set status = 'INACTIVE'/.test(sql)) {
        const flip = state.status === 'ACTIVE' && state.lastDay !== null && state.lastDay < String(params[0]);
        if (flip) state.status = 'INACTIVE';
        return { rows: [], rowCount: flip ? 1 : 0 };
      }
      throw new Error(`unexpected query: ${sql}`);
    },
  };
  const today = '2026-12-05';

  // Without rejoining, the old date would switch them off.
  const before = { ...state };
  assert.equal(await deactivateLeavers(db as never, today), 1);
  Object.assign(state, before);

  // Rejoining (made Active again) clears the old date, so nothing switches them off.
  const plan = await planStatusChange(db as never, 7, 'ACTIVE', null, today);
  assert.deepEqual([plan.ok, plan.ok && plan.status], [true, 'ACTIVE']);
  assert.equal(state.lastDay, null);
  assert.equal(await deactivateLeavers(db as never, today), 0);
  assert.equal(state.status, 'ACTIVE');
});
