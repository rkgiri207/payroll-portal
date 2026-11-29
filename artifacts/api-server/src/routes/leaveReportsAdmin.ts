import { Router, type Request, type Response } from 'express';
import { pool } from '@workspace/db';
import type { AttendanceRole } from '../lib/attendance/adminAccess';
import { toId } from '../lib/attendance/adminValidation';
import { writeAudit } from '../lib/attendance/auditStore';
import { asPoolLike } from '../lib/attendance/db';
import { istParts } from '../lib/attendance/time';
import { getAttendanceRegister } from '../lib/attendance/dayViews';
import { fileSafe, monthlyTable, onLeaveTable, registerDetailTable, registerGridTable, registerTable, tablesToXlsx, tableToXlsx, type Table } from '../lib/leave/reportExcel';
import { cleanSearch, isMonth, onLeaveParams, type Parsed } from '../lib/leave/reportParams';
import { getMonthly, getOnLeave, getRegister } from '../lib/leave/reportStore';

/**
 * Leave and attendance reports, admin side. Mounted inside the leave admin router, so sign-in and the
 * attendance-role check have already passed. Read-only. Each report can be shown on screen as data, or
 * downloaded as an Excel file (the download is written to the audit log: who, which report, how many rows).
 */
const router = Router();
const db = asPoolLike(pool);

interface Actor { userId: number; role: AttendanceRole }
const actorOf = (res: Response): Actor => res.locals.actor as Actor;
const bad = (res: Response, error: string, status = 400) => { res.status(status).json({ error }); };

const handle = (fn: (req: Request, res: Response) => Promise<void>) => async (req: Request, res: Response): Promise<void> => {
  try {
    await fn(req, res);
  } catch (error) {
    req.log.error({ err: error instanceof Error ? error.message : 'unknown' }, 'Leave report request failed');
    if (!res.headersSent) res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
};

function registerParams(req: Request): Parsed<{ yearId: number; typeId: number | null; search: string | null }> {
  const yearId = toId(req.query.yearId);
  if (!yearId) return { ok: false, error: 'Choose an academic year' };
  const typeRaw = req.query.typeId;
  const typeId = typeRaw === undefined || typeRaw === '' ? null : toId(typeRaw);
  if (typeRaw !== undefined && typeRaw !== '' && !typeId) return { ok: false, error: 'Invalid leave type' };
  return { ok: true, value: { yearId, typeId, search: cleanSearch(req.query.search) } };
}

function monthlyParams(req: Request): Parsed<{ month: string; search: string | null }> {
  if (!isMonth(req.query.month)) return { ok: false, error: 'Choose a month' };
  return { ok: true, value: { month: req.query.month, search: cleanSearch(req.query.search) } };
}

async function sendExcel(req: Request, res: Response, name: string, report: string, table: Table | { name: string; table: Table }[], rows: number): Promise<void> {
  const { userId } = actorOf(res);
  const file = Array.isArray(table) ? tablesToXlsx(table) : tableToXlsx(table, report);
  await writeAudit(db, { actorType: 'USER', actorUserId: userId, action: 'LEAVE_REPORT_DOWNLOADED', entityType: 'report', entityId: report, newValue: { file: name, rows } });
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
  res.setHeader('Cache-Control', 'no-store');
  res.send(file);
}

// ── Leave register: one row per employee and leave type, for an academic year ──
router.get('/reports/register', handle(async (req, res) => {
  const p = registerParams(req);
  if (!p.ok) return bad(res, p.error);
  const report = await getRegister(db, p.value);
  if (!report) return bad(res, 'Academic year not found', 404);
  res.json(report);
}));

router.get('/reports/register/download', handle(async (req, res) => {
  const p = registerParams(req);
  if (!p.ok) return bad(res, p.error);
  const report = await getRegister(db, p.value);
  if (!report) return bad(res, 'Academic year not found', 404);
  await sendExcel(req, res, `${fileSafe(`leave-register-${report.year.label}`)}.xlsx`, 'Leave register', registerTable(report), report.rows.length);
}));

// ── Monthly leave and attendance summary ──
router.get('/reports/monthly', handle(async (req, res) => {
  const p = monthlyParams(req);
  if (!p.ok) return bad(res, p.error);
  res.json(await getMonthly(db, { ...p.value, today: istParts(new Date()).workDate }));
}));

router.get('/reports/monthly/download', handle(async (req, res) => {
  const p = monthlyParams(req);
  if (!p.ok) return bad(res, p.error);
  const report = await getMonthly(db, { ...p.value, today: istParts(new Date()).workDate });
  await sendExcel(req, res, `${fileSafe(`leave-attendance-summary-${report.month}`)}.xlsx`, 'Monthly summary', monthlyTable(report), report.rows.length);
}));

// ── Who is on leave between two dates ──
router.get('/reports/on-leave', handle(async (req, res) => {
  const p = onLeaveParams(req.query);
  if (!p.ok) return bad(res, p.error);
  res.json(await getOnLeave(db, p.value));
}));

router.get('/reports/on-leave/download', handle(async (req, res) => {
  const p = onLeaveParams(req.query);
  if (!p.ok) return bad(res, p.error);
  const report = await getOnLeave(db, p.value);
  await sendExcel(req, res, `${fileSafe(`leave-${report.from}-to-${report.to}`)}.xlsx`, 'On leave', onLeaveTable(report), report.rows.length);
}));

// ── Daily attendance register: each employee against each day of a month ──
function registerMonth(req: Request): Parsed<{ month: string; search: string | null }> {
  if (!isMonth(req.query.month)) return { ok: false, error: 'Choose a month' };
  if (req.query.month > istParts(new Date()).workDate.slice(0, 7)) return { ok: false, error: 'That month has not started yet' };
  return { ok: true, value: { month: req.query.month, search: cleanSearch(req.query.search) } };
}

router.get('/reports/attendance-register', handle(async (req, res) => {
  const p = registerMonth(req);
  if (!p.ok) return bad(res, p.error);
  res.json(await getAttendanceRegister(db, { ...p.value, today: istParts(new Date()).workDate }));
}));

router.get('/reports/attendance-register/download', handle(async (req, res) => {
  const p = registerMonth(req);
  if (!p.ok) return bad(res, p.error);
  const report = await getAttendanceRegister(db, { ...p.value, today: istParts(new Date()).workDate });
  await sendExcel(req, res, `${fileSafe(`attendance-register-${report.month}`)}.xlsx`, 'Attendance register',
    [{ name: 'Register', table: registerGridTable(report) }, { name: 'Details', table: registerDetailTable(report) }], report.rows.length);
}));

export default router;
