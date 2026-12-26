import { Router, type NextFunction, type Request, type Response } from 'express';
import { pool } from '@workspace/db';
import { requireAuth } from '../middlewares/requireAuth';
import { canEditSetting, DIRECTOR_ONLY_SETTINGS, resolveRole, type AttendanceRole } from '../lib/attendance/adminAccess';
import {
  createAssignment, createCampus, createShift, deleteFutureShift, countPendingReview, getCampusSummaries,
  getEmployeeProfile, getSelfiePath, getSetupCounts, getTodayFeed, listAlertProblems, listAssignments,
  listCampuses, listEmployees, listPendingReview, listShiftViews, listUnmarked, removeAssignment,
  reviewEvent, saveRegistration, updateCampus,
} from '../lib/attendance/adminStore';
import {
  toId, validateAssignment, validateCampus, validateExceptionReview, validateRegistration, validateReview, validateShift,
} from '../lib/attendance/adminValidation';
import { writeAudit } from '../lib/attendance/auditStore';
import { actOnAlert } from '../lib/attendance/alertActions';
import { AbortTransaction, asPoolLike, withTransaction } from '../lib/attendance/db';
import { listMessages, parseFilter } from '../lib/attendance/messageLog';
import { listExceptions, reviewException } from '../lib/attendance/exceptionStore';
import { getDaySummary } from '../lib/attendance/rosterStore';
import { createSelfieStorage } from '../lib/attendance/selfieStorage';
import { loadRawSettings, loadSettings, settingHint, updateSetting } from '../lib/attendance/settings';
import { buildChecklist, readEnvFlags } from '../lib/attendance/setupChecklist';
import { maybeSweep } from '../lib/attendance/sweeper';
import { addDays, istParts } from '../lib/attendance/time';
import { maskPhone, toWhatsAppNumber } from '../lib/attendance/webhookSecurity';
import { loadWhatsAppConfig } from '../lib/attendance/whatsappSender';
import leaveAdminRouter from './leaveAdmin';
import { listRejoinCandidates, rejoinOpen, rejoinStaff } from '../lib/serviceEnd';
import { pickViewDate } from '../lib/attendance/viewDate';
import { getMonthView, MAX_LOOKBACK_DAYS } from '../lib/attendance/dayViews';
import { getEmployeeMonth } from '../lib/attendance/employeeHistory';
import { listPayrollPeople } from '../lib/attendance/payrollPeople';
import { applyChange, locksForCampus, previewChange } from '../lib/attendance/shiftChange';
import { applyHalfDay, previewHalfDay, validateHalfDay } from '../lib/attendance/halfDayTimings';
import {
  applyAssign, createGroup, deleteGroup, listEmployeeShifts, listGroups, previewAssign, removeUpcoming, renameGroup, validateAssign, validateGroupName,
} from '../lib/attendance/shiftGroups';
import { applyBulk, planBulk, validateBulk } from '../lib/attendance/bulkPresent';
import { addManualEntry, cancelEvent, correctEventTime, validateCorrection, validateCancel, validateManualEntry } from '../lib/attendance/manualEntry';
import { employeeMonthSheets, fileSafe, tablesToXlsx } from '../lib/leave/reportExcel';
import { weekdayOf } from '../lib/leave/calendar';
import { countPendingApprovals, getDayNotice, listOnLeaveToday, leaveCalendar, calendarWindow, listPermissionsToday } from '../lib/leave/leaveDashboard';

/**
 * Admin endpoints for the attendance setup screens and the live dashboard. Every request needs
 * a signed-in portal user with an attendance role. Every change is written to the append-only
 * attendance audit log (who, what, old and new value). Phone numbers are masked in the log.
 */
const router = Router();
const db = asPoolLike(pool);

interface Actor { userId: number; role: AttendanceRole }
const actorOf = (res: Response): Actor => res.locals.actor as Actor;

async function requireAttendanceRole(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const userId = req.session?.userId;
    const role = userId ? await resolveRole(db, userId) : null;
    if (!userId || !role) {
      res.status(403).json({ error: 'You do not have access to attendance' });
      return;
    }
    res.locals.actor = { userId, role } satisfies Actor;
    res.setHeader('Cache-Control', 'no-store');
    next();
  } catch (error) {
    req.log.error({ err: error instanceof Error ? error.message : 'unknown' }, 'Attendance role check failed');
    res.status(500).json({ error: 'Something went wrong' });
  }
}

router.use(requireAuth, requireAttendanceRole);
// Leave screens (calendar, policies, requests). They inherit the checks above.
router.use('/leave', leaveAdminRouter);

/** Run a handler; unexpected errors become a plain 500 and are logged without personal data. */
const handle = (fn: (req: Request, res: Response) => Promise<void>) => async (req: Request, res: Response): Promise<void> => {
  try {
    await fn(req, res);
  } catch (error) {
    req.log.error({ err: error instanceof Error ? error.message : 'unknown' }, 'Attendance admin request failed');
    if (!res.headersSent) res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
};

const bad = (res: Response, error: string, status = 400) => { res.status(status).json({ error }); };
const today = () => istParts(new Date()).workDate;
const text = (value: unknown): string | null => (typeof value === 'string' && value.trim() ? value.trim() : null);

// ── Who am I ──────────────────────────────────────────────────────────────────
router.get('/me', handle(async (_req, res) => {
  const { role, userId } = actorOf(res);
  res.json({ userId, role, canEditDirectorSettings: role === 'DIRECTOR', whatsappMode: loadWhatsAppConfig().mode });
}));

// ── Setup checklist ───────────────────────────────────────────────────────────
router.get('/setup-status', handle(async (_req, res) => {
  const [settings, counts] = await Promise.all([loadSettings(db), getSetupCounts(db, today())]);
  const flags = readEnvFlags(process.env, settings);
  const items = buildChecklist(counts, settings, flags);
  res.json({ items, counts, flags, ready: items.every(i => i.done) });
}));

// ── Settings ──────────────────────────────────────────────────────────────────
router.get('/settings', handle(async (_req, res) => {
  const rows = await loadRawSettings(db);
  res.json({
    settings: rows.map(r => ({
      key: r.key, value: r.value, description: r.description, hint: settingHint(r.key),
      directorOnly: DIRECTOR_ONLY_SETTINGS.has(r.key),
    })),
  });
}));

router.patch('/settings/:key', handle(async (req, res) => {
  const { userId, role } = actorOf(res);
  const key = String(req.params.key);
  if (!canEditSetting(role, key)) return bad(res, 'Only the Director can change this setting', 403);

  let value: unknown = req.body?.value;
  if (key === 'director_whatsapp_e164' && typeof value === 'string') {
    value = value.trim() === '' ? null : (toWhatsAppNumber(value) ?? value);
  }
  const result = await updateSetting(db, key, value, userId);
  if (!result.ok) return bad(res, result.error);

  const secret = key === 'director_whatsapp_e164';
  const show = (v: unknown) => (secret && typeof v === 'string' ? maskPhone(v) : v);
  await writeAudit(db, {
    actorType: 'USER', actorUserId: userId, action: 'SETTING_CHANGED', entityType: 'setting', entityId: key,
    oldValue: show(result.oldValue), newValue: show(value),
  });
  res.json({ ok: true, key, value });
}));

// ── Campuses and shifts ───────────────────────────────────────────────────────
router.get('/campuses', handle(async (_req, res) => {
  res.json({ campuses: await listCampuses(db, today()) });
}));

router.post('/campuses', handle(async (req, res) => {
  const settings = await loadSettings(db);
  const input = validateCampus(req.body, { geofenceRadiusM: settings.defaultGeofenceRadiusM });
  if (!input.ok) return bad(res, input.error);
  const created = await createCampus(db, input.value);
  if (!created.ok) return bad(res, created.error, 409);
  await writeAudit(db, {
    actorType: 'USER', actorUserId: actorOf(res).userId, action: 'CAMPUS_CREATED', entityType: 'campus',
    entityId: String(created.value.id), newValue: created.value,
  });
  res.status(201).json({ campus: created.value });
}));

router.patch('/campuses/:id', handle(async (req, res) => {
  const id = toId(req.params.id);
  if (!id) return bad(res, 'Invalid campus');
  const settings = await loadSettings(db);
  const input = validateCampus(req.body, { geofenceRadiusM: settings.defaultGeofenceRadiusM });
  if (!input.ok) return bad(res, input.error);
  const updated = await updateCampus(db, id, input.value);
  if (!updated.ok) return bad(res, updated.error, updated.error === 'Campus not found' ? 404 : 409);
  await writeAudit(db, {
    actorType: 'USER', actorUserId: actorOf(res).userId, action: 'CAMPUS_UPDATED', entityType: 'campus',
    entityId: String(id), oldValue: updated.value.before, newValue: updated.value.after,
  });
  res.json({ campus: updated.value.after });
}));

router.get('/campuses/:id/shifts', handle(async (req, res) => {
  const id = toId(req.params.id);
  if (!id) return bad(res, 'Invalid campus');
  res.json({ shifts: await listShiftViews(db, id), today: today(), locks: await locksForCampus(db, id, istParts(new Date())) });
}));

// Changing a shift's timings. Director only. Preview writes nothing; the change checks everything again before it saves.
const directorOnly = (res: Response): boolean => {
  if (actorOf(res).role === 'DIRECTOR') return true;
  bad(res, 'Only the Director can change shift timings', 403);
  return false;
};

// Shift groups (named timetables of a campus) and who follows which. Director only for every change.
router.get('/campuses/:id/shift-groups', handle(async (req, res) => {
  const id = toId(req.params.id);
  if (!id) return bad(res, 'Invalid campus');
  res.json({ groups: await listGroups(db, id, today()) });
}));

router.post('/campuses/:id/shift-groups', handle(async (req, res) => {
  if (!directorOnly(res)) return;
  const id = toId(req.params.id);
  if (!id) return bad(res, 'Invalid campus');
  const name = validateGroupName((req.body as { name?: unknown })?.name);
  if (!name.ok) return bad(res, name.error);
  const made = await withTransaction(db, async q => {
    const result = await createGroup(q, id, name.name, actorOf(res).userId);
    if (result.ok) await writeAudit(q, { actorType: 'USER', actorUserId: actorOf(res).userId, action: 'SHIFT_GROUP_CREATED', entityType: 'shift_group', entityId: String(result.value.id), newValue: { name: name.name, campusId: id } });
    return result;
  });
  if (!made.ok) return bad(res, made.error, made.status);
  res.status(201).json({ group: made.value });
}));

router.put('/shift-groups/:id', handle(async (req, res) => {
  if (!directorOnly(res)) return;
  const id = toId(req.params.id);
  if (!id) return bad(res, 'Invalid shift group');
  const name = validateGroupName((req.body as { name?: unknown })?.name);
  if (!name.ok) return bad(res, name.error);
  const renamed = await withTransaction(db, async q => {
    const result = await renameGroup(q, id, name.name);
    if (result.ok) await writeAudit(q, { actorType: 'USER', actorUserId: actorOf(res).userId, action: 'SHIFT_GROUP_RENAMED', entityType: 'shift_group', entityId: String(id), oldValue: { name: result.value.before }, newValue: { name: result.value.after } });
    return result;
  });
  if (!renamed.ok) return bad(res, renamed.error, renamed.status);
  res.json({ ok: true });
}));

router.delete('/shift-groups/:id', handle(async (req, res) => {
  if (!directorOnly(res)) return;
  const id = toId(req.params.id);
  if (!id) return bad(res, 'Invalid shift group');
  const removed = await withTransaction(db, async q => {
    const result = await deleteGroup(q, id);
    if (result.ok) await writeAudit(q, { actorType: 'USER', actorUserId: actorOf(res).userId, action: 'SHIFT_GROUP_DELETED', entityType: 'shift_group', entityId: String(id), oldValue: { name: result.value.name, campusId: result.value.campusId } });
    return result;
  });
  if (!removed.ok) return bad(res, removed.error, removed.status);
  res.json({ ok: true });
}));

router.post('/shift-assignments/preview', handle(async (req, res) => {
  if (!directorOnly(res)) return;
  const input = validateAssign(req.body);
  if (!input.ok) return bad(res, input.error);
  const result = await previewAssign(db, input.value, istParts(new Date()));
  if (!result.ok) return bad(res, result.error, result.status);
  res.json(result.value.preview);
}));

router.post('/shift-assignments', handle(async (req, res) => {
  if (!directorOnly(res)) return;
  const input = validateAssign(req.body);
  if (!input.ok) return bad(res, input.error);
  const result = await applyAssign(db, { assign: input.value, confirm: (req.body as { confirm?: unknown }).confirm === true, userId: actorOf(res).userId, now: istParts(new Date()) });
  if (!result.ok) {
    res.status(result.status).json({ error: result.error, blockers: result.blockers, warnings: result.warnings });
    return;
  }
  res.json(result.value);
}));

router.get('/employees/:id/shifts', handle(async (req, res) => {
  const id = toId(req.params.id);
  if (!id) return bad(res, 'Invalid employee');
  res.json(await listEmployeeShifts(db, id, today()));
}));

router.delete('/shift-assignments/:id', handle(async (req, res) => {
  if (!directorOnly(res)) return;
  const id = toId(req.params.id);
  if (!id) return bad(res, 'Invalid assignment');
  const result = await removeUpcoming(db, { assignmentId: id, today: today(), userId: actorOf(res).userId });
  if (!result.ok) return bad(res, result.error, result.status);
  res.json({ ok: true });
}));

router.post('/shifts/:id/change/preview', handle(async (req, res) => {
  if (!directorOnly(res)) return;
  const id = toId(req.params.id);
  if (!id) return bad(res, 'Invalid shift');
  const settings = await loadSettings(db);
  const input = validateShift(req.body, { graceMinutes: settings.defaultGraceMinutes });
  if (!input.ok) return bad(res, input.error);
  const result = await previewChange(db, id, input.value, istParts(new Date()));
  if (!result.ok) return bad(res, result.error, result.status);
  res.json(result.preview);
}));

router.post('/shifts/:id/change', handle(async (req, res) => {
  if (!directorOnly(res)) return;
  const id = toId(req.params.id);
  if (!id) return bad(res, 'Invalid shift');
  const settings = await loadSettings(db);
  const input = validateShift(req.body, { graceMinutes: settings.defaultGraceMinutes });
  if (!input.ok) return bad(res, input.error);
  const confirm = (req.body as { confirm?: unknown }).confirm === true;
  const result = await applyChange(db, { shiftId: id, change: input.value, confirm, userId: actorOf(res).userId, now: istParts(new Date()) });
  if (!result.ok) {
    res.status(result.status).json({ error: result.error, blockers: result.blockers, warnings: result.warnings });
    return;
  }
  res.json({ mode: result.mode, shiftId: result.shiftId });
}));

router.post('/campuses/:id/shifts', handle(async (req, res) => {
  const id = toId(req.params.id);
  if (!id) return bad(res, 'Invalid campus');
  const settings = await loadSettings(db);
  const input = validateShift(req.body, { graceMinutes: settings.defaultGraceMinutes });
  if (!input.ok) return bad(res, input.error);
  const { userId } = actorOf(res);
  const requestedGroup = (req.body as { groupId?: unknown }).groupId;
  const groupId = requestedGroup === undefined || requestedGroup === null || requestedGroup === '' ? null : toId(requestedGroup);
  if (requestedGroup !== undefined && requestedGroup !== null && requestedGroup !== '' && !groupId) return bad(res, 'Invalid shift group');
  const created = await createShift(db, id, input.value, userId, groupId);
  if (!created.ok) return bad(res, created.error, created.error === 'Campus not found' ? 404 : 409);
  await writeAudit(db, {
    actorType: 'USER', actorUserId: userId, action: 'SHIFT_CREATED', entityType: 'campus_shift',
    entityId: String(created.value.id), newValue: created.value,
  });
  res.status(201).json({ shift: created.value });
}));

// Half-day timings: shorter hours for set dates at one or more campuses. Director only. The preview writes nothing.
router.post('/shifts/half-day/preview', handle(async (req, res) => {
  if (!directorOnly(res)) return;
  const input = validateHalfDay(req.body, { graceMinutes: (await loadSettings(db)).defaultGraceMinutes });
  if (!input.ok) return bad(res, input.error);
  res.json(await previewHalfDay(db, input.value, istParts(new Date())));
}));

router.post('/shifts/half-day', handle(async (req, res) => {
  if (!directorOnly(res)) return;
  const input = validateHalfDay(req.body, { graceMinutes: (await loadSettings(db)).defaultGraceMinutes });
  if (!input.ok) return bad(res, input.error);
  const result = await applyHalfDay(db, input.value, actorOf(res).userId, istParts(new Date()));
  if (!result.ok) return bad(res, result.error, 409);
  res.status(201).json({ created: result.created, people: result.people });
}));

router.delete('/shifts/:id', handle(async (req, res) => {
  const id = toId(req.params.id);
  if (!id) return bad(res, 'Invalid shift');
  const deleted = await deleteFutureShift(db, id, today());
  if (!deleted.ok) return bad(res, deleted.error, deleted.error === 'Shift not found' ? 404 : 409);
  await writeAudit(db, {
    actorType: 'USER', actorUserId: actorOf(res).userId, action: 'SHIFT_DELETED', entityType: 'campus_shift',
    entityId: String(id), oldValue: deleted.value,
  });
  res.json({ ok: true });
}));

// ── Employees ─────────────────────────────────────────────────────────────────
/** Every message people sent on WhatsApp and what we replied (the words they typed are never stored). */
router.get('/messages', handle(async (req, res) => {
  const filter = parseFilter(req.query as Record<string, unknown>, istParts(new Date()).workDate);
  if (!filter.ok) { res.status(400).json({ error: filter.error }); return; }
  res.json(await listMessages(db, filter.value));
}));

router.get('/employees', handle(async (req, res) => {
  const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 200);
  const page = Math.max(Number(req.query.page) || 1, 1);
  const status = text(req.query.status);
  const result = await listEmployees(db, {
    today: today(), search: text(req.query.search), status: status === 'ACTIVE' || status === 'INACTIVE' ? status : null,
    limit, offset: (page - 1) * limit,
  });
  res.json({ employees: result.rows, total: result.total, page, limit });
}));

// The people in the latest payroll run, for the Add employee screen. Read-only.
router.get('/payroll-people', handle(async (_req, res) => {
  res.json(await listPayrollPeople(db));
}));

router.put('/employees/:id/registration', handle(async (req, res) => {
  const id = toId(req.params.id);
  if (!id) return bad(res, 'Invalid employee');
  const input = validateRegistration(req.body);
  if (!input.ok) return bad(res, input.error);
  const { userId } = actorOf(res);
  const view = (r: { whatsapp: string | null; attendanceApplicable: boolean } | null) =>
    r && { whatsapp: r.whatsapp ? maskPhone(r.whatsapp) : null, attendanceApplicable: r.attendanceApplicable };
  // One transaction: taking a number from someone who left, saving it, and the audit entries all happen together or not at all.
  const saved = await withTransaction<Awaited<ReturnType<typeof saveRegistration>>>(db, async q => {
    const result = await saveRegistration(q, id, input.value, userId);
    if (!result.ok) throw new AbortTransaction(result);
    if (result.value.released) {
      const old = result.value.released;
      await writeAudit(q, {
        actorType: 'USER', actorUserId: userId, action: 'EMPLOYEE_WHATSAPP_RELEASED', entityType: 'employee', entityId: String(old.employeeId),
        oldValue: { whatsapp: maskPhone(old.whatsapp), status: 'INACTIVE' }, newValue: { whatsapp: null, takenByEmployeeId: id },
        reason: 'The number was taken over by another employee because its holder is inactive',
      });
    }
    await writeAudit(q, {
      actorType: 'USER', actorUserId: userId, action: 'EMPLOYEE_REGISTRATION_UPDATED', entityType: 'employee',
      entityId: String(id), oldValue: view(result.value.before), newValue: view(result.value.after),
    });
    return result;
  });
  if (!saved.ok) return bad(res, saved.error, saved.error === 'Employee not found' ? 404 : 409);
  const released = saved.value.released;
  res.json({ registration: saved.value.after, released: released && { employeeName: released.employeeName, employeeCode: released.employeeCode } });
}));

router.get('/employees/:id/assignments', handle(async (req, res) => {
  const id = toId(req.params.id);
  if (!id) return bad(res, 'Invalid employee');
  res.json({ assignments: await listAssignments(db, id), today: today() });
}));

router.post('/employees/:id/assignments', handle(async (req, res) => {
  const id = toId(req.params.id);
  if (!id) return bad(res, 'Invalid employee');
  const input = validateAssignment(req.body);
  if (!input.ok) return bad(res, input.error);
  const { userId } = actorOf(res);
  const created = await createAssignment(db, id, input.value, userId);
  if (!created.ok) return bad(res, created.error, /not found/i.test(created.error) ? 404 : 409);
  await writeAudit(db, {
    actorType: 'USER', actorUserId: userId, action: 'ASSIGNMENT_CREATED', entityType: 'employee',
    entityId: String(id), newValue: created.value,
  });
  res.status(201).json({ assignment: created.value });
}));

router.delete('/assignments/:id', handle(async (req, res) => {
  const id = toId(req.params.id);
  if (!id) return bad(res, 'Invalid assignment');
  const removed = await removeAssignment(db, id, today());
  if (!removed.ok) return bad(res, removed.error, removed.error === 'Assignment not found' ? 404 : 409);
  await writeAudit(db, {
    actorType: 'USER', actorUserId: actorOf(res).userId, action: `ASSIGNMENT_${removed.value.action}`,
    entityType: 'employee', entityId: String(removed.value.before.employeeId), oldValue: removed.value.before,
  });
  res.json({ ok: true, action: removed.value.action });
}));

router.get('/employees/:id/profile', handle(async (req, res) => {
  const id = toId(req.params.id);
  if (!id) return bad(res, 'Invalid employee');
  const profile = await getEmployeeProfile(db, id, today());
  if (!profile) return bad(res, 'Employee not found', 404);
  res.json({
    ...profile,
    registration: profile.registration && {
      whatsapp: profile.registration.whatsapp ? maskPhone(profile.registration.whatsapp) : null,
      attendanceApplicable: profile.registration.attendanceApplicable,
    },
  });
}));

// ── Live dashboard (the screen polls this every few seconds) ──────────────────
router.get('/dashboard', handle(async (req, res) => {
  const now = new Date();
  const ist = istParts(now);
  const wa = loadWhatsAppConfig();
  // A past day can be looked at: the numbers, the feed and the lists are then that day's. The counts of
  // things waiting (reviews, exceptions, approvals, failed alerts) are always as of now.
  const viewDate = pickViewDate(req.query.date, ist.workDate);
  const viewWeekday = viewDate === ist.workDate ? ist.weekday : weekdayOf(viewDate);

  // The background housekeeping (retries, missing check-outs, summaries) is NOT done here: the page asks for it
  // in a separate call (POST /dashboard/tick), so the numbers never wait for it.

  const reviewSince = addDays(ist.workDate, -14);
  const [settings, summary, campuses, feed, alertProblems, pendingReview, onLeave, permissionsToday, pending, calendarLeave, notice] = await Promise.all([
    loadSettings(db), getDaySummary(db, viewDate, viewWeekday, nowMinuteFor(viewDate, ist)), getCampusSummaries(db, viewDate, viewWeekday, nowMinuteFor(viewDate, ist)),
    getTodayFeed(db, viewDate), listAlertProblems(db), countPendingReview(db, reviewSince),
    listOnLeaveToday(db, viewDate), listPermissionsToday(db, viewDate), countPendingApprovals(db),
    leaveCalendar(db, calendarWindow(ist.workDate).from, calendarWindow(ist.workDate).to), getDayNotice(db, viewDate),
  ]);

  const warnings: string[] = [];
  if (!settings.directorWhatsapp) warnings.push("The Director's WhatsApp number is not set, so no alerts are being sent to the Director.");
  if (wa.mode === 'stub') warnings.push('WhatsApp is in test mode: messages are recorded but NOT sent.');
  if (alertProblems.some(p => p.status === 'FAILED')) warnings.push('Some WhatsApp alerts failed to send. See "Alert problems" below.');

  res.json({
    workDate: ist.workDate, viewDate, isToday: viewDate === ist.workDate, serverTime: now.toISOString(),
    summary: { ...summary, pendingReview }, campuses, feed, alertProblems, warnings,
    alertMode: settings.alertMode,
    // Leave and permission, from decisions only: approved is "on leave"; pending is just a number waiting for the Director.
    leave: { onLeave, permissionsToday, pendingLeave: pending.leave, pendingPermission: pending.permission, calendar: { ...calendarWindow(ist.workDate), items: calendarLeave }, notice },
  });
}));

// ── One employee: a month of history, an Excel copy of it, and the Director's corrections ──────────────
const isMonthText = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(v);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function employeeMonthFor(req: Request, res: Response) {
  const id = toId(req.params.id);
  if (!id) { bad(res, 'Invalid employee'); return null; }
  const today = istParts(new Date()).workDate;
  const month = isMonthText(req.query.month) ? req.query.month : today.slice(0, 7);
  if (month > today.slice(0, 7)) { bad(res, 'That month has not started yet'); return null; }
  if (`${month}-28` < addDays(today, -1100)) { bad(res, 'That month is too far back'); return null; }
  const history = await getEmployeeMonth(db, { employeeId: id, month, today });
  if (!history) { bad(res, 'Employee not found', 404); return null; }
  return history;
}

router.get('/employees/:id/history', handle(async (req, res) => {
  const history = await employeeMonthFor(req, res);
  if (history) res.json(history);
}));

router.get('/employees/:id/history/download', handle(async (req, res) => {
  const history = await employeeMonthFor(req, res);
  if (!history) return;
  const { userId } = actorOf(res);
  const file = tablesToXlsx(employeeMonthSheets(history));
  const name = `${fileSafe(`attendance-${history.employee.code}-${history.month}`)}.xlsx`;
  await writeAudit(db, { actorType: 'USER', actorUserId: userId, action: 'LEAVE_REPORT_DOWNLOADED', entityType: 'report', entityId: 'Employee history', newValue: { file: name, employeeId: history.employee.id } });
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
  res.setHeader('Cache-Control', 'no-store');
  res.send(file);
}));

/** Add a missed check-in or check-out. Only the Director; a reason is required and kept. */
router.post('/employees/:id/attendance', handle(async (req, res) => {
  const { userId, role } = actorOf(res);
  if (role !== 'DIRECTOR') return bad(res, 'Only the Director can correct attendance', 403);
  const id = toId(req.params.id);
  if (!id) return bad(res, 'Invalid employee');
  const v = validateManualEntry(req.body);
  if (!v.ok) return bad(res, v.error);
  const outcome = await addManualEntry(db, { ...v.value, employeeId: id, userId, now: new Date() });
  if (!outcome.ok) return bad(res, outcome.message, outcome.code === 'NOT_FOUND' ? 404 : 409);
  res.status(201).json(outcome);
}));

/** What marking every working day present would do, day by day. Only the Director. Saves nothing. */
router.post('/bulk-present/preview', handle(async (req, res) => {
  if (actorOf(res).role !== 'DIRECTOR') return bad(res, 'Only the Director can mark attendance', 403);
  const v = validateBulk({ ...req.body, reason: req.body?.reason || 'preview only' });
  if (!v.ok) return bad(res, v.error);
  const plan = await planBulk(db, v.value, new Date());
  if (!plan.ok) return bad(res, plan.message, 409);
  res.json(plan);
}));

/** Mark every working day present for one employee, one campus or everyone. Only the Director; a reason is required. */
router.post('/bulk-present', handle(async (req, res) => {
  const { userId, role } = actorOf(res);
  if (role !== 'DIRECTOR') return bad(res, 'Only the Director can mark attendance', 403);
  const v = validateBulk(req.body);
  if (!v.ok) return bad(res, v.error);
  const outcome = await applyBulk(db, { ...v.value, userId, now: new Date() });
  if (!outcome.ok) return bad(res, outcome.message, 409);
  res.status(201).json(outcome);
}));

/** Correct the time of a record in one step. Only the Director; `preview` says what it would do. */
router.post('/events/:id/correct', handle(async (req, res) => {
  const { userId, role } = actorOf(res);
  if (role !== 'DIRECTOR') return bad(res, 'Only the Director can correct attendance', 403);
  if (!UUID.test(String(req.params.id))) return bad(res, 'Invalid record');
  const v = validateCorrection(req.body);
  if (!v.ok) return bad(res, v.error);
  const outcome = await correctEventTime(db, { ...v.value, eventId: String(req.params.id), userId, now: new Date() });
  if (!outcome.ok) return bad(res, outcome.message, outcome.code === 'NOT_FOUND' ? 404 : 409);
  res.json(outcome);
}));

/** A WhatsApp alert that did not go out: send it again, or dismiss it. Only the Director. */
for (const [path, action] of [['retry', 'RETRY'], ['dismiss', 'DISMISS']] as const) {
  router.post(`/alerts/:id/${path}`, handle(async (req, res) => {
    const { userId, role } = actorOf(res);
    if (role !== 'DIRECTOR') return bad(res, 'Only the Director can do this', 403);
    if (!UUID.test(String(req.params.id))) return bad(res, 'Invalid alert');
    const done = await actOnAlert(db, { id: String(req.params.id), action, userId });
    if (done === 'NOT_FOUND') return bad(res, 'This alert is no longer waiting. Reload the page.', 404);
    res.json({ ok: true });
  }));
}

/** Cancel a wrong record (kept, marked not valid). Only the Director; a reason is required and kept. */
router.post('/events/:id/cancel', handle(async (req, res) => {
  const { userId, role } = actorOf(res);
  if (role !== 'DIRECTOR') return bad(res, 'Only the Director can correct attendance', 403);
  if (!UUID.test(String(req.params.id))) return bad(res, 'Invalid record');
  const v = validateCancel(req.body);
  if (!v.ok) return bad(res, v.error);
  const outcome = await cancelEvent(db, { eventId: String(req.params.id), reason: v.value.reason, userId, now: new Date() });
  if (!outcome.ok) return bad(res, outcome.message, outcome.code === 'NOT_FOUND' ? 404 : 409);
  res.json({ ok: true });
}));

/**
 * Fallback for when the scheduled function is not running on this deploy: an open dashboard asks for a
 * throttled sweep (at most once a minute across everyone). It is its own call, so the dashboard numbers never wait for it.
 */
router.post('/dashboard/tick', handle(async (_req, res) => {
  if (process.env.ATTENDANCE_ENABLED !== 'true') { res.json({ ok: true, ran: false }); return; }
  const ran = await Promise.race([
    maybeSweep({ pool: db, wa: loadWhatsAppConfig(), env: process.env, now: () => new Date() }, 60).then(() => true).catch(() => false),
    new Promise<boolean>(resolve => setTimeout(() => resolve(false), 8000)),
  ]);
  res.json({ ok: true, ran });
}));

// ── Service ends on 30 April; the Director rejoins staff from 1 June ─────────
router.get('/rejoin', handle(async (_req, res) => {
  if (actorOf(res).role !== 'DIRECTOR') { res.status(403).json({ error: 'Only the Director can rejoin staff' }); return; }
  const todayIs = today();
  try {
    res.json({ today: todayIs, open: rejoinOpen(todayIs), candidates: await listRejoinCandidates(db) });
  } catch (error) {
    if ((error as { code?: string }).code !== '42P01') throw error;
    res.json({ today: todayIs, open: false, candidates: [] });
  }
}));

router.post('/rejoin', handle(async (req, res) => {
  const { role, userId } = actorOf(res);
  if (role !== 'DIRECTOR') { res.status(403).json({ error: 'Only the Director can rejoin staff' }); return; }
  const given = (req.body as { items?: unknown } | undefined)?.items;
  const items = (Array.isArray(given) ? given : []).map(i => ({ employeeId: Number((i as { employeeId?: unknown })?.employeeId), date: String((i as { date?: unknown })?.date ?? '') }));
  const result = await rejoinStaff(db, { items, today: today(), userId });
  if (!result.ok) { res.status(400).json({ error: result.error }); return; }
  res.json(result);
}));

/** Each day of a month: expected, present, late, unmarked and on leave, for the month-at-a-glance view. */
router.get('/dashboard/month', handle(async (req, res) => {
  const today = istParts(new Date()).workDate;
  const month = typeof req.query.month === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(req.query.month) ? req.query.month : today.slice(0, 7);
  if (month > today.slice(0, 7)) return bad(res, 'That month has not started yet');
  if (`${month}-28` < addDays(today, -MAX_LOOKBACK_DAYS)) return bad(res, 'That month is too far back');
  res.json({ today, ...(await getMonthView(db, { month, today })) });
}));

/** The India minute of the day for today's view, null for any other day (people on morning half-day leave are excused only today, until their afternoon starts). */
const nowMinuteFor = (viewDate: string, ist: { workDate: string; minuteOfDay: number }): number | null => (viewDate === ist.workDate ? ist.minuteOfDay : null);

router.get('/unmarked', handle(async (req, res) => {
  const ist = istParts(new Date());
  const viewDate = pickViewDate(req.query.date, ist.workDate);
  res.json({ workDate: viewDate, unmarked: await listUnmarked(db, viewDate, viewDate === ist.workDate ? ist.weekday : weekdayOf(viewDate), 300, nowMinuteFor(viewDate, ist)) });
}));

// ── Exceptions and reviews ────────────────────────────────────────────────────
router.get('/exceptions', handle(async (req, res) => {
  const status = text(req.query.status);
  res.json({
    exceptions: await listExceptions(db, {
      status: status === 'OPEN' || status === 'REVIEWED' || status === 'RESOLVED' ? status : undefined,
      limit: Number(req.query.limit) || 100,
    }),
  });
}));

router.patch('/exceptions/:id', handle(async (req, res) => {
  const id = text(req.params.id);
  const input = validateExceptionReview(req.body);
  if (!id || !/^[0-9a-f-]{36}$/i.test(id)) return bad(res, 'Invalid exception');
  if (!input.ok) return bad(res, input.error);
  const { userId } = actorOf(res);
  if (!(await reviewException(db, id, userId, input.value.status, input.value.note))) return bad(res, 'Exception not found', 404);
  await writeAudit(db, {
    actorType: 'USER', actorUserId: userId, action: 'EXCEPTION_REVIEWED', entityType: 'attendance_exception',
    entityId: id, newValue: input.value, reason: input.value.note,
  });
  res.json({ ok: true });
}));

router.get('/reviews/pending', handle(async (_req, res) => {
  res.json({ events: await listPendingReview(db, addDays(today(), -14)) });
}));

router.patch('/events/:id/review', handle(async (req, res) => {
  const id = text(req.params.id);
  const input = validateReview(req.body);
  if (!id || !/^[0-9a-f-]{36}$/i.test(id)) return bad(res, 'Invalid record');
  if (!input.ok) return bad(res, input.error);
  const { userId } = actorOf(res);
  const result = await reviewEvent(db, id, userId, input.value.status, input.value.note);
  if (!result.ok) return bad(res, result.error, 404);
  await writeAudit(db, {
    actorType: 'USER', actorUserId: userId, action: 'EVENT_REVIEWED', entityType: 'attendance_event',
    entityId: id, oldValue: { reviewStatus: result.value.before }, newValue: { reviewStatus: input.value.status },
    reason: input.value.note,
  });
  res.json({ ok: true });
}));

/**
 * A short-lived (60 second) link to one selfie. The view is written to the audit log BEFORE the
 * link is issued, so there is never a view without a record. Selfies are never public.
 */
router.get('/events/:id/selfie-url', handle(async (req, res) => {
  const id = text(req.params.id);
  if (!id || !/^[0-9a-f-]{36}$/i.test(id)) return bad(res, 'Invalid record');
  const selfie = await getSelfiePath(db, id);
  if (!selfie) return bad(res, 'No selfie is stored for this record', 404);
  const { userId } = actorOf(res);
  await writeAudit(db, {
    actorType: 'USER', actorUserId: userId, action: 'SELFIE_VIEWED', entityType: 'attendance_event',
    entityId: id, newValue: { employeeId: selfie.employeeId },
  });
  const url = await createSelfieStorage().signedUrl(selfie.path, 60);
  res.json({ url, expiresInSeconds: 60 });
}));

export default router;
