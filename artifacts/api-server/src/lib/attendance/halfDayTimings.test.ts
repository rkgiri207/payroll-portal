import assert from 'node:assert/strict';
import test from 'node:test';
import { AP_2026_27 } from '../leave/calendarTemplates';
import { DEFAULT_RULES, evaluateLeave, type EvalContext } from '../leave/leaveEvaluate';
import { applyHalfDay, previewHalfDay, validateHalfDay, type HalfDayInput } from './halfDayTimings';
import { FakeDb } from './testSupport';

const input: HalfDayInput = { campusIds: [1], startDate: '2026-12-18', endDate: '2026-12-18', loginTime: '09:00', logoutTime: '12:30', graceMinutes: 10 };
const now = { workDate: '2026-12-10', minuteOfDay: 600 };

const normalShift = { id: 1, login_time: '09:00:00', logout_time: '16:00:00', grace_minutes: 10, weekdays: [1, 2, 3, 4, 5, 6], effective_from: '2026-06-12', end_date: null, half_day: false };
/** The database stands in: one campus with one timetable and its shifts, 38 people, and whatever else is asked for. */
const db = (over: { shifts?: object[]; marker?: boolean; campuses?: object[]; halfLeaves?: number; perms?: number } = {}) => new FakeDb()
  .on(/information_schema\.columns/, { rows: over.marker === false ? [] : [{ one: 1 }] })
  .on(/from campuses where id = any/, { rows: over.campuses ?? [{ id: 1, name: 'Main Campus' }] })
  .on(/from attendance_events/, { rows: [{ n: 0 }] })
  .on(/from shift_groups where campus_id/, { rows: [{ id: 5, name: 'Morning A' }] })
  .on(/from campus_shifts where group_id/, { rows: over.shifts ?? [normalShift] })
  .on(/from employee_campus_assignments a join employees/, { rows: [{ n: 38 }] })
  .on(/from leave_request_days d/, { rows: [{ n: over.halfLeaves ?? 0 }] })
  .on(/from permission_requests/, { rows: [{ n: over.perms ?? 0 }] });

test('the details are checked: campuses, dates, times and grace', () => {
  const ok = validateHalfDay({ ...input }, { graceMinutes: 10 });
  assert.ok(ok.ok && ok.value.campusIds[0] === 1);
  assert.ok(validateHalfDay({ ...input, graceMinutes: undefined }, { graceMinutes: 7 }).ok, 'grace falls back to the default');
  const refusals: [Record<string, unknown>, string][] = [
    [{ campusIds: [] }, 'at least one campus'], [{ campusIds: ['x'] }, 'from the list'],
    [{ startDate: '2026-12-32' }, 'valid first and last'], [{ endDate: '2026-12-17' }, 'on or after'],
    [{ endDate: '2027-02-18' }, 'at most 31 days'], [{ loginTime: '9am' }, 'hours and minutes'],
    [{ logoutTime: '08:00' }, 'after the login'], [{ graceMinutes: 500 }, 'Grace'],
  ];
  for (const [over, text] of refusals) {
    const r = validateHalfDay({ ...input, ...over }, { graceMinutes: 10 });
    assert.ok(!r.ok && r.error.includes(text), `${JSON.stringify(over)} -> ${!r.ok ? r.error : 'accepted'}`);
  }
  assert.ok(!validateHalfDay(null, { graceMinutes: 10 }).ok);
});

test('a half day on a Friday covers only that weekday, and says what the normal timings are', async () => {
  const p = await previewHalfDay(db(), input, now);
  assert.deepEqual(p.blockers, []);
  assert.equal(p.plans.length, 1);
  assert.deepEqual([p.plans[0]!.weekdays, p.plans[0]!.dates, p.plans[0]!.normal], [[5], ['2026-12-18'], '09:00 to 16:00']);
  assert.equal(p.people, 38);
});

test('a range that includes a Sunday does not make the Sunday a school day', async () => {
  const p = await previewHalfDay(db(), { ...input, startDate: '2026-12-18', endDate: '2026-12-21' }, now); // Fri, Sat, Sun, Mon
  assert.deepEqual(p.plans[0]!.weekdays, [1, 5, 6]);
  assert.deepEqual(p.plans[0]!.dates, ['2026-12-18', '2026-12-19', '2026-12-21']);
});

test('what stops it: a past date, normal timings that change inside the dates, an earlier half day, a missing update', async () => {
  assert.ok((await previewHalfDay(db(), { ...input, startDate: '2026-12-09', endDate: '2026-12-09' }, now)).blockers.some(b => b.includes('in the past')));
  const later = { ...normalShift, id: 2, effective_from: '2026-12-19', login_time: '08:30:00' };
  assert.ok((await previewHalfDay(db({ shifts: [normalShift, later] }), { ...input, endDate: '2026-12-21' }, now)).blockers.some(b => b.includes('change on 2026-12-19')));
  const earlier = { ...normalShift, id: 3, effective_from: '2026-12-18', end_date: '2026-12-18', half_day: true };
  assert.ok((await previewHalfDay(db({ shifts: [normalShift, earlier] }), input, now)).blockers.some(b => b.includes('already has half-day timings')));
  assert.ok((await previewHalfDay(db({ marker: false }), input, now)).blockers.some(b => b.includes('migration 32')));
  assert.ok((await previewHalfDay(db({ campuses: [] }), input, now)).blockers.some(b => b.includes('not found')));
});

test('what to know first: existing half-day leave, permissions outside the hours, and timings that are not shorter', async () => {
  const p = await previewHalfDay(db({ halfLeaves: 2, perms: 3 }), input, now);
  assert.deepEqual(p.blockers, []);
  assert.ok(p.warnings.some(w => w.includes('2 half-day leave')) && p.warnings.some(w => w.includes('3 permission')));
  const same = await previewHalfDay(db(), { ...input, logoutTime: '16:00' }, now);
  assert.ok(same.warnings.some(w => w.includes('not shorter')));
});

test('saving adds one shift per timetable with the end date and the half-day mark, and an audit entry; a blocker saves nothing', async () => {
  const good = db();
  const r = await applyHalfDay(good.asPool(), input, 3, now);
  assert.deepEqual(r, { ok: true, created: 1, people: 38 });
  const insert = good.where(/insert into campus_shifts/)[0]!;
  assert.match(insert.text, /is_half_day/);
  assert.deepEqual(insert.params.slice(0, 9), [1, 5, '09:00', '12:30', 10, [5], '2026-12-18', '2026-12-18', 3]);
  assert.equal(good.where(/insert into attendance_audit_log/).length, 1);

  const bad = db();
  const refused = await applyHalfDay(bad.asPool(), { ...input, startDate: '2026-12-01', endDate: '2026-12-01' }, 3, now);
  assert.ok(!refused.ok && refused.error.includes('in the past'));
  assert.equal(bad.where(/insert into campus_shifts/).length, 0);
});

// ── Leave on a half day ───────────────────────────────────────────────────────
const holidays = AP_2026_27.holidays.map(h => ({ kind: h.kind, status: 'CONFIRMED' as const, startDate: h.startDate, endDate: h.endDate, campusId: null }));
const normal = { id: 1, loginTime: '09:00', logoutTime: '16:00', graceMinutes: 10, weekdays: [1, 2, 3, 4, 5, 6], effectiveFrom: '2026-06-12' };
const half = { id: 9, loginTime: '09:00', logoutTime: '12:30', graceMinutes: 10, weekdays: [5], effectiveFrom: '2026-12-18', endDate: '2026-12-18', halfDay: true };
const ctx = (): EvalContext => ({
  type: { name: 'Casual Leave', tracksBalance: true, isActive: true }, year: { label: '2026-27', startDate: '2026-06-12', endDate: '2027-04-23' },
  rules: DEFAULT_RULES, assignments: [{ campusId: 1, kind: 'PRIMARY', mode: 'REPLACE', startDate: '2026-06-01', endDate: null }],
  shiftsByCampus: { 1: [normal, half] }, holidays, reportsDuringVacations: false, availableBalance: 5, existingLeaveDates: [],
});
const ask = (date: string, dayMode: 'FULL' | 'FIRST_HALF' | 'SECOND_HALF') => evaluateLeave(ctx(), { startDate: date, endDate: date, dayMode, today: '2026-12-10', byAdmin: false });

test('on a half day, morning and afternoon leave are refused, but full-day leave works; other days are unaffected', () => {
  for (const mode of ['FIRST_HALF', 'SECOND_HALF'] as const) {
    const r = ask('2026-12-18', mode);
    assert.ok(!r.ok && r.code === 'HALF_DAY_NOT_ALLOWED' && /half day at your campus/.test(r.message) && /permission/.test(r.message));
  }
  assert.ok(ask('2026-12-18', 'FULL').ok, 'full-day leave is still fine');
  assert.ok(ask('2026-12-17', 'FIRST_HALF').ok, 'a normal day still allows a half-day leave');
});
