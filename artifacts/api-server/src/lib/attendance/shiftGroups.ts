import { writeAudit } from './auditStore';
import { AbortTransaction, withTransaction, type PoolLike, type Queryable } from './db';
import { pickShift, type ShiftRow } from './shift';
import { groupOf } from './shiftGroupSql';
import { addDays, istParts, timeToMinutes, type IstParts } from './time';

/**
 * Shift groups (named timetables of a campus, such as "Morning A" and "Morning B") and who follows which.
 *
 *   - Every campus has one DEFAULT group. Everyone follows it unless assigned to another.
 *   - An assignment is PERMANENT from a date (it replaces the person's earlier permanent one the day before) or TEMPORARY
 *     between two dates (it overrides the permanent one, and they return to it by themselves afterwards).
 *   - An assignment can only start today or later, because "who is expected" for past days is worked out from the
 *     assignments as they stand: changing the past would change old dashboards.
 */

const DAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const dayText = (d: string): string => `${DAY_SHORT[new Date(`${d}T12:00:00Z`).getUTCDay()]} ${d}`;

export type Result<T> = { ok: true; value: T } | { ok: false; error: string; status: number };
const fail = (error: string, status = 409): { ok: false; error: string; status: number } => ({ ok: false, error, status });

// ── Groups ────────────────────────────────────────────────────────────────────
export interface GroupView { id: number; campusId: number; name: string; isDefault: boolean; shiftCount: number; employees: number }

export async function listGroups(q: Queryable, campusId: number, today: string): Promise<GroupView[]> {
  const { rows } = await q.query<{ id: number; campus_id: number; name: string; is_default: boolean; shift_count: number; employees: number }>(
    `select g.id, g.campus_id, g.name, g.is_default,
            (select count(*) from campus_shifts s where s.group_id = g.id)::int as shift_count,
            (select count(distinct a.employee_id) from employee_campus_assignments a
               join employees e on e.id = a.employee_id join attendance_employees ae on ae.employee_id = a.employee_id
              where a.campus_id = g.campus_id and e.status = 'ACTIVE' and ae.attendance_applicable
                and a.start_date <= $2::date and (a.end_date is null or a.end_date >= $2::date)
                and ${groupOf('a.employee_id', 'a.campus_id', '$2::date')} = g.id)::int as employees
       from shift_groups g where g.campus_id = $1 order by g.is_default desc, g.name`, [campusId, today]);
  return rows.map(r => ({ id: r.id, campusId: r.campus_id, name: r.name, isDefault: r.is_default, shiftCount: r.shift_count, employees: r.employees }));
}

export function validateGroupName(raw: unknown): { ok: true; name: string } | { ok: false; error: string } {
  const name = typeof raw === 'string' ? raw.replace(/\s+/g, ' ').trim() : '';
  if (!name) return { ok: false, error: 'Give the shift group a name, for example Morning B' };
  if (name.length > 40) return { ok: false, error: 'The name can be at most 40 letters' };
  if (/[<>]/.test(name)) return { ok: false, error: 'The name cannot contain < or >' };
  return { ok: true, name };
}

/** Make sure the campus has its default group (the first group of a campus is always the default). */
async function ensureDefault(q: Queryable, campusId: number, userId: number): Promise<void> {
  const has = await q.query(`select 1 from shift_groups where campus_id = $1 and is_default`, [campusId]);
  if (!has.rows[0]) await q.query(`insert into shift_groups (campus_id, name, is_default, created_by) values ($1, 'Morning A', true, $2)`, [campusId, userId]);
}

export async function createGroup(q: Queryable, campusId: number, name: string, userId: number): Promise<Result<GroupView>> {
  const campus = await q.query(`select 1 from campuses where id = $1`, [campusId]);
  if (!campus.rows[0]) return fail('Campus not found', 404);
  await ensureDefault(q, campusId, userId);
  try {
    const { rows } = await q.query<{ id: number }>(
      `insert into shift_groups (campus_id, name, is_default, created_by) values ($1, $2, false, $3) returning id`, [campusId, name, userId]);
    const made = (await listGroups(q, campusId, istParts(new Date()).workDate)).find(g => g.id === rows[0]!.id);
    return made ? { ok: true, value: made } : fail('Could not read the new shift group', 500);
  } catch (error) {
    if ((error as { code?: string }).code === '23505') return fail('This campus already has a shift group with that name');
    throw error;
  }
}

export async function renameGroup(q: Queryable, id: number, name: string): Promise<Result<{ before: string; after: string; campusId: number }>> {
  const row = await q.query<{ name: string; campus_id: number }>(`select name, campus_id from shift_groups where id = $1 for update`, [id]);
  if (!row.rows[0]) return fail('Shift group not found', 404);
  try {
    await q.query(`update shift_groups set name = $2 where id = $1`, [id, name]);
  } catch (error) {
    if ((error as { code?: string }).code === '23505') return fail('This campus already has a shift group with that name');
    throw error;
  }
  return { ok: true, value: { before: row.rows[0].name, after: name, campusId: row.rows[0].campus_id } };
}

/** A group can be deleted only when it is not the default and nothing uses it. */
export async function deleteGroup(q: Queryable, id: number): Promise<Result<{ name: string; campusId: number }>> {
  const row = await q.query<{ name: string; campus_id: number; is_default: boolean }>(`select name, campus_id, is_default from shift_groups where id = $1 for update`, [id]);
  const g = row.rows[0];
  if (!g) return fail('Shift group not found', 404);
  if (g.is_default) return fail('The default shift group cannot be deleted. Everyone without another assignment follows it.');
  const shifts = await q.query<{ n: number }>(`select count(*)::int as n from campus_shifts where group_id = $1`, [id]);
  if ((shifts.rows[0]?.n ?? 0) > 0) return fail('This group still has shifts. Remove them first (only shifts that have not started can be removed).');
  const people = await q.query<{ n: number }>(`select count(*)::int as n from employee_shift_assignments where group_id = $1`, [id]);
  if ((people.rows[0]?.n ?? 0) > 0) return fail('People have been assigned to this group, so it is kept as history.');
  await q.query(`delete from shift_groups where id = $1`, [id]);
  return { ok: true, value: { name: g.name, campusId: g.campus_id } };
}

// ── Assignments ───────────────────────────────────────────────────────────────
export interface AssignInput { groupId: number; employeeIds: number[]; startDate: string; endDate: string | null }

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const validDate = (v: unknown): v is string => {
  if (typeof v !== 'string' || !DATE_RE.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
};

export function validateAssign(body: unknown): { ok: true; value: AssignInput } | { ok: false; error: string } {
  if (typeof body !== 'object' || body === null) return { ok: false, error: 'Send the assignment details' };
  const b = body as Record<string, unknown>;
  if (!Number.isInteger(b.groupId) || (b.groupId as number) < 1) return { ok: false, error: 'Choose a shift group' };
  if (!Array.isArray(b.employeeIds) || b.employeeIds.length === 0) return { ok: false, error: 'Choose at least one employee' };
  const ids = [...new Set(b.employeeIds.map(Number))];
  if (!ids.every(n => Number.isInteger(n) && n > 0)) return { ok: false, error: 'Choose employees from the list' };
  if (ids.length > 300) return { ok: false, error: 'Choose at most 300 employees at a time' };
  if (!validDate(b.startDate)) return { ok: false, error: 'The start date must look like 2026-03-02' };
  let endDate: string | null = null;
  if (b.endDate !== undefined && b.endDate !== null && b.endDate !== '') {
    if (!validDate(b.endDate)) return { ok: false, error: 'The end date must look like 2026-03-02' };
    if (b.endDate < b.startDate) return { ok: false, error: 'The end date cannot be before the start date' };
    if (b.endDate > addDays(b.startDate, 400)) return { ok: false, error: 'A temporary swap can last at most about a year. Leave the end date empty for a permanent change.' };
    endDate = b.endDate;
  }
  return { ok: true, value: { groupId: b.groupId as number, employeeIds: ids, startDate: b.startDate, endDate } };
}

export interface AssignPreview {
  kind: 'PERMANENT' | 'TEMPORARY';
  group: { id: number; name: string; campusName: string };
  blockers: string[];
  warnings: string[];
  /** People whose timetable would actually change, with where they are now. */
  willChange: { employeeId: number; name: string; from: string }[];
  /** People left alone, and why. */
  skipped: { employeeId: number; name: string; reason: string }[];
}

type PreviewOut = Result<{ preview: AssignPreview; eligible: number[]; names: Map<number, string>; fromNames: Map<number, string> }>;

async function groupShifts(q: Queryable, groupId: number): Promise<ShiftRow[]> {
  const { rows } = await q.query<{ id: number; login_time: string; logout_time: string; grace_minutes: number; weekdays: number[]; effective_from: string; end_date: string | null }>(
    `select id, login_time::text as login_time, logout_time::text as logout_time, grace_minutes, weekdays, effective_from::text as effective_from, end_date::text as end_date
       from campus_shifts where group_id = $1`, [groupId]);
  return rows.map(r => ({ id: r.id, loginTime: r.login_time, logoutTime: r.logout_time, graceMinutes: r.grace_minutes, weekdays: r.weekdays.map(Number), effectiveFrom: r.effective_from, endDate: r.end_date }));
}

const weekdayOf = (date: string): number => new Date(`${date}T12:00:00Z`).getUTCDay();

export async function previewAssign(q: Queryable, input: AssignInput, now: IstParts, lock = false): Promise<PreviewOut> {
  const g = await q.query<{ id: number; name: string; campus_id: number; campus_name: string }>(
    `select g.id, g.name, g.campus_id, c.name as campus_name from shift_groups g join campuses c on c.id = g.campus_id where g.id = $1`, [input.groupId]);
  const group = g.rows[0];
  if (!group) return fail('Shift group not found', 404);
  const kind: AssignPreview['kind'] = input.endDate ? 'TEMPORARY' : 'PERMANENT';
  const blockers: string[] = [];
  const warnings: string[] = [];
  const skipped: AssignPreview['skipped'] = [];

  const shifts = await groupShifts(q, group.id);
  if (shifts.length === 0) blockers.push(`"${group.name}" has no shift yet. Add its shift first, otherwise nobody in it would be expected to check in.`);

  const emp = await q.query<{ id: number; employee_name: string; status: string; applicable: boolean | null }>(
    `select e.id, e.employee_name, e.status::text as status, ae.attendance_applicable as applicable
       from employees e left join attendance_employees ae on ae.employee_id = e.id where e.id = any($1::int[]) order by e.employee_name${lock ? ' for update of e' : ''}`, [input.employeeIds]);
  const names = new Map(emp.rows.map(r => [r.id, r.employee_name]));
  if (emp.rows.length !== input.employeeIds.length) blockers.push('Some of the chosen employees were not found.');

  if (input.startDate < now.workDate) blockers.push('The start date is in the past. Pick today or a later date.');

  const live = emp.rows.filter(r => {
    if (r.status !== 'ACTIVE') { blockers.push(`${r.employee_name} is inactive.`); return false; }
    if (r.applicable === false) { skipped.push({ employeeId: r.id, name: r.employee_name, reason: 'Attendance is switched off for this person, so a shift makes no difference.' }); return false; }
    return true;
  });

  // They must work at the group's campus on the start date.
  const atCampus = await q.query<{ employee_id: number }>(
    `select distinct employee_id from employee_campus_assignments where campus_id = $1 and employee_id = any($2::int[])
        and start_date <= $3::date and (end_date is null or end_date >= $3::date)`, [group.campus_id, live.map(r => r.id), input.startDate]);
  const here = new Set(atCampus.rows.map(r => r.employee_id));
  const elsewhere = live.filter(r => !here.has(r.id));
  if (elsewhere.length > 0) blockers.push(`${elsewhere.slice(0, 5).map(r => r.employee_name).join(', ')}${elsewhere.length > 5 ? ` and ${elsewhere.length - 5} more` : ''} ${elsewhere.length === 1 ? 'is' : 'are'} not assigned to ${group.campus_name} on ${input.startDate}. Assign them to the campus first.`);
  const atHere = live.filter(r => here.has(r.id));

  // Starting today is only possible for people who have not checked in yet.
  if (input.startDate === now.workDate && atHere.length > 0) {
    const checked = await q.query<{ employee_name: string }>(
      `select distinct e.employee_name from attendance_events ev join employees e on e.id = ev.employee_id
        where ev.employee_id = any($1::int[]) and ev.work_date = $2::date and ev.is_valid`, [atHere.map(r => r.id), now.workDate]);
    if (checked.rows.length > 0) blockers.push(`${checked.rows.slice(0, 5).map(r => r.employee_name).join(', ')} ${checked.rows.length === 1 ? 'has' : 'have'} already checked in today. Start the change tomorrow or later.`);
  }

  // Where each person is now (on the start date), to skip no-ops and to say what changes.
  const nowGroups = atHere.length === 0 ? { rows: [] as { employee_id: number; group_id: number | null; group_name: string | null }[] } : await q.query<{ employee_id: number; group_id: number | null; group_name: string | null }>(
    `select x.eid as employee_id, cur.id as group_id, cur.name as group_name
       from unnest($1::int[]) as x(eid)
       left join shift_groups cur on cur.id = ${groupOf('x.eid', '$2::int', '$3::date')}`, [atHere.map(r => r.id), group.campus_id, input.startDate]);
  const fromNames = new Map(nowGroups.rows.map(r => [r.employee_id, r.group_name ?? 'no timetable']));
  // A permanent change already planned for a later date is replaced by this one, so it counts as something to change.
  const planned = kind === 'PERMANENT' && atHere.length > 0 ? await q.query<{ employee_id: number; start_date: string }>(
    `select employee_id, min(start_date)::text as start_date from employee_shift_assignments
      where employee_id = any($1::int[]) and kind = 'PERMANENT' and start_date > $2::date group by employee_id`, [atHere.map(r => r.id), input.startDate]) : { rows: [] as { employee_id: number; start_date: string }[] };
  const plannedBy = new Map(planned.rows.map(r => [r.employee_id, r.start_date]));
  const eligible: number[] = [];
  const willChange: AssignPreview['willChange'] = [];
  for (const r of atHere) {
    const cur = nowGroups.rows.find(x => x.employee_id === r.id);
    if (kind === 'PERMANENT' && cur?.group_id === group.id && !plannedBy.has(r.id)) { skipped.push({ employeeId: r.id, name: r.employee_name, reason: `Already follows "${group.name}" on ${input.startDate}.` }); continue; }
    eligible.push(r.id);
    willChange.push({ employeeId: r.id, name: r.employee_name, from: fromNames.get(r.id) ?? 'no timetable' });
    if (plannedBy.has(r.id)) warnings.push(`${r.employee_name} has a change planned from ${plannedBy.get(r.id)}. This replaces it.`);
  }

  // Temporary swaps must not overlap another temporary swap.
  if (kind === 'TEMPORARY' && eligible.length > 0) {
    const clash = await q.query<{ employee_name: string; start_date: string; end_date: string }>(
      `select e.employee_name, a.start_date::text as start_date, a.end_date::text as end_date
         from employee_shift_assignments a join employees e on e.id = a.employee_id
        where a.employee_id = any($1::int[]) and a.kind = 'TEMPORARY' and a.start_date <= $3::date and a.end_date >= $2::date`,
      [eligible, input.startDate, input.endDate]);
    if (clash.rows.length > 0) blockers.push(`${clash.rows.slice(0, 5).map(c => `${c.employee_name} already has a temporary swap from ${c.start_date} to ${c.end_date}`).join('; ')}. Remove or wait for that one first.`);
  }

  // Permissions already asked for that would fall outside the new group's hours (or on a day it does not work).
  if (eligible.length > 0 && shifts.length > 0) {
    const last = input.endDate ?? addDays(input.startDate, 400);
    const perms = await q.query<{ employee_name: string; permission_date: string; start_time: string; end_time: string }>(
      `select e.employee_name, p.permission_date::text as permission_date, p.start_time::text as start_time, p.end_time::text as end_time
         from permission_requests p join employees e on e.id = p.employee_id
        where p.employee_id = any($1::int[]) and p.campus_id = $2 and p.status in ('PENDING', 'APPROVED')
          and p.permission_date between $3::date and $4::date order by p.permission_date limit 60`, [eligible, group.campus_id, input.startDate, last]);
    const bad = perms.rows.filter(p => {
      const s = pickShift(shifts, p.permission_date, weekdayOf(p.permission_date));
      return !s || timeToMinutes(p.start_time) < timeToMinutes(s.loginTime) || timeToMinutes(p.end_time) > timeToMinutes(s.logoutTime);
    });
    if (bad.length > 0) blockers.push(`${bad.length} permission request(s) would fall outside the working hours of "${group.name}": ${bad.slice(0, 5).map(p => `${p.employee_name} on ${p.permission_date}`).join('; ')}. Decide on those first.`);

    // Leave already asked for on a day this timetable does not work.
    const leave = await q.query<{ leave_date: string }>(
      `select d.leave_date::text as leave_date from leave_request_days d join leave_requests r on r.id = d.request_id
        where d.employee_id = any($1::int[]) and d.campus_id = $2 and r.status in ('PENDING', 'APPROVED') and d.leave_date between $3::date and $4::date`,
      [eligible, group.campus_id, input.startDate, last]);
    const offDays = leave.rows.filter(l => !pickShift(shifts, l.leave_date, weekdayOf(l.leave_date))).length;
    if (offDays > 0) warnings.push(`${offDays} leave day(s) already requested fall on days "${group.name}" does not work, so they would no longer count.`);
  }

  if (willChange.length > 0) {
    const fromSet = [...new Set(willChange.map(w => w.from))].join(', ');
    warnings.push(kind === 'TEMPORARY'
      ? `${willChange.length} ${willChange.length === 1 ? 'person moves' : 'people move'} from ${fromSet} to "${group.name}" from ${input.startDate} to ${input.endDate}, then return to their usual timetable on ${addDays(input.endDate!, 1)} by themselves.`
      : `${willChange.length} ${willChange.length === 1 ? 'person moves' : 'people move'} from ${fromSet} to "${group.name}" from ${input.startDate}, until you change it again.`);
    if (input.startDate === addDays(now.workDate, 1)) warnings.push('This starts tomorrow. Nobody is told automatically, so let the staff know today.');
  }
  if (eligible.length === 0 && blockers.length === 0) blockers.push('Nobody would change: everyone chosen is already on that timetable or is left out.');

  return { ok: true, value: { preview: { kind, group: { id: group.id, name: group.name, campusName: group.campus_name }, blockers, warnings, willChange, skipped }, eligible, names, fromNames } };
}

export type ApplyAssign = Result<{ changed: number; kind: 'PERMANENT' | 'TEMPORARY' }> & { blockers?: string[]; warnings?: string[] };

/** Check again inside one transaction, then save. Blockers always stop it; warnings stop it unless confirmed. */
export async function applyAssign(
  pool: PoolLike, input: { assign: AssignInput; confirm: boolean; userId: number; now: IstParts },
): Promise<ApplyAssign> {
  return withTransaction<ApplyAssign>(pool, async q => {
    const checked = await previewAssign(q, input.assign, input.now, true);
    if (!checked.ok) throw new AbortTransaction<ApplyAssign>(checked);
    const { preview, eligible, fromNames } = checked.value;
    if (preview.blockers.length > 0) throw new AbortTransaction<ApplyAssign>({ ok: false, error: preview.blockers.join(' '), status: 409, blockers: preview.blockers });
    if (preview.warnings.length > 0 && !input.confirm) throw new AbortTransaction<ApplyAssign>({ ok: false, error: 'Please read the warnings and confirm.', status: 409, warnings: preview.warnings });

    const { groupId, startDate, endDate } = input.assign;
    for (const employeeId of eligible) {
      if (preview.kind === 'PERMANENT') {
        // Anything planned from that date on is replaced, and the permanent one in force is closed the day before.
        await q.query(`delete from employee_shift_assignments where employee_id = $1 and kind = 'PERMANENT' and start_date >= $2::date`, [employeeId, startDate]);
        await q.query(
          `update employee_shift_assignments set end_date = $2::date - 1
            where employee_id = $1 and kind = 'PERMANENT' and start_date < $2::date and (end_date is null or end_date >= $2::date)`, [employeeId, startDate]);
        await q.query(`insert into employee_shift_assignments (employee_id, group_id, start_date, kind, created_by) values ($1, $2, $3::date, 'PERMANENT', $4)`, [employeeId, groupId, startDate, input.userId]);
      } else {
        await q.query(`insert into employee_shift_assignments (employee_id, group_id, start_date, end_date, kind, created_by) values ($1, $2, $3::date, $4::date, 'TEMPORARY', $5)`, [employeeId, groupId, startDate, endDate, input.userId]);
      }
      await writeAudit(q, {
        actorType: 'USER', actorUserId: input.userId, action: 'EMPLOYEE_SHIFT_ASSIGNED', entityType: 'employee', entityId: String(employeeId),
        oldValue: { group: fromNames.get(employeeId) ?? null },
        newValue: { group: preview.group.name, campus: preview.group.campusName, kind: preview.kind, startDate, endDate, warningsAccepted: preview.warnings.length },
      });
    }
    return { ok: true, value: { changed: eligible.length, kind: preview.kind } };
  });
}

// ── One person's assignments ──────────────────────────────────────────────────
export interface AssignmentView {
  id: number; groupId: number; groupName: string; campusName: string; kind: 'PERMANENT' | 'TEMPORARY'; startDate: string; endDate: string | null;
  /** Not started yet, so it can still be removed. */
  upcoming: boolean;
}

export async function listEmployeeShifts(q: Queryable, employeeId: number, today: string): Promise<{ current: { groupId: number; groupName: string; temporary: boolean } | null; assignments: AssignmentView[] }> {
  const rows = await q.query<{ id: number; group_id: number; group_name: string; campus_name: string; kind: 'PERMANENT' | 'TEMPORARY'; start_date: string; end_date: string | null }>(
    `select a.id, a.group_id, g.name as group_name, c.name as campus_name, a.kind, a.start_date::text as start_date, a.end_date::text as end_date
       from employee_shift_assignments a join shift_groups g on g.id = a.group_id join campuses c on c.id = g.campus_id
      where a.employee_id = $1 and (a.end_date is null or a.end_date >= $2::date) order by a.start_date, a.id`, [employeeId, today]);
  const cur = await q.query<{ group_id: number; group_name: string; temporary: boolean }>(
    `select g.id as group_id, g.name as group_name,
            exists (select 1 from employee_shift_assignments t where t.employee_id = $1 and t.kind = 'TEMPORARY' and t.group_id = g.id and t.start_date <= $2::date and t.end_date >= $2::date) as temporary
       from employee_campus_assignments a join shift_groups g on g.id = ${groupOf('a.employee_id', 'a.campus_id', '$2::date')}
      where a.employee_id = $1 and a.kind = 'PRIMARY' and a.start_date <= $2::date and (a.end_date is null or a.end_date >= $2::date)
      order by a.start_date desc limit 1`, [employeeId, today]);
  return {
    current: cur.rows[0] ? { groupId: cur.rows[0].group_id, groupName: cur.rows[0].group_name, temporary: cur.rows[0].temporary } : null,
    assignments: rows.rows.map(r => ({ id: r.id, groupId: r.group_id, groupName: r.group_name, campusName: r.campus_name, kind: r.kind, startDate: r.start_date, endDate: r.end_date, upcoming: r.start_date > today })),
  };
}

/** Remove an assignment that has not started yet. A permanent one that closed an earlier one reopens it. */
export async function removeUpcoming(pool: PoolLike, input: { assignmentId: number; today: string; userId: number }): Promise<Result<{ employeeId: number; groupName: string }>> {
  return withTransaction<Result<{ employeeId: number; groupName: string }>>(pool, async q => {
    const row = await q.query<{ employee_id: number; group_id: number; kind: string; start_date: string; end_date: string | null; group_name: string }>(
      `select a.employee_id, a.group_id, a.kind, a.start_date::text as start_date, a.end_date::text as end_date, g.name as group_name
         from employee_shift_assignments a join shift_groups g on g.id = a.group_id where a.id = $1 for update of a`, [input.assignmentId]);
    const a = row.rows[0];
    if (!a) throw new AbortTransaction<Result<{ employeeId: number; groupName: string }>>(fail('Assignment not found', 404));
    if (a.start_date <= input.today) throw new AbortTransaction<Result<{ employeeId: number; groupName: string }>>(fail('This assignment has already started, so it is kept as history. To undo it, assign the person to their usual timetable from tomorrow.'));
    await q.query(`delete from employee_shift_assignments where id = $1`, [input.assignmentId]);
    if (a.kind === 'PERMANENT') {
      await q.query(`update employee_shift_assignments set end_date = null where employee_id = $1 and kind = 'PERMANENT' and end_date = $2::date - 1`, [a.employee_id, a.start_date]);
    }
    await writeAudit(q, {
      actorType: 'USER', actorUserId: input.userId, action: 'EMPLOYEE_SHIFT_ASSIGNMENT_REMOVED', entityType: 'employee', entityId: String(a.employee_id),
      oldValue: { group: a.group_name, kind: a.kind, startDate: a.start_date, endDate: a.end_date },
    });
    return { ok: true, value: { employeeId: a.employee_id, groupName: a.group_name } };
  });
}
