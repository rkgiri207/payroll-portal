import { Router, type NextFunction, type Request, type Response } from 'express';
import { pool } from '@workspace/db';
import { requireAuth } from '../middlewares/requireAuth';
import { resolveRole, type AttendanceRole } from '../lib/attendance/adminAccess';
import { writeAudit } from '../lib/attendance/auditStore';
import { asPoolLike, withTransaction } from '../lib/attendance/db';
import {
  discardDraft, generateDraft, getDraft, listDrafts, listSalary, loadSettings, saveSalary, saveSettings, updateLine,
  validateMonth, validatePatch, validateSalary, validateSettings,
} from '../lib/payrollCalc/payrollCalcStore';
import { commitRows, matchRows, MAX_IMPORT_BYTES, parseSalaryWorkbook } from '../lib/payrollCalc/salaryImport';

/**
 * Payroll calculator. Signed-in Director or Admin only. The Director sets the rules and salary, generates
 * and discards drafts; an Admin may also correct the lines of an open draft. Every change is written to the
 * attendance audit log (who, what, old and new value). This router reads employees, leave and attendance and
 * writes only the calculator's own tables: it never changes payroll runs, payslips or employee records.
 */
const router = Router();
const db = asPoolLike(pool);

interface Actor { userId: number; role: AttendanceRole }
const actorOf = (res: Response): Actor => res.locals.actor as Actor;

async function requirePayrollRole(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const userId = req.session?.userId;
    const role = userId ? await resolveRole(db, userId) : null;
    if (!userId || !role) { res.status(403).json({ error: 'You do not have access to the payroll calculator' }); return; }
    res.locals.actor = { userId, role } satisfies Actor;
    res.setHeader('Cache-Control', 'no-store');
    next();
  } catch (error) {
    req.log.error({ err: error instanceof Error ? error.message : 'unknown' }, 'Payroll calculator role check failed');
    res.status(500).json({ error: 'Something went wrong' });
  }
}

const directorOnly = (req: Request, res: Response, next: NextFunction): void => {
  if (actorOf(res).role !== 'DIRECTOR') { res.status(403).json({ error: 'Only the Director can do this' }); return; }
  next();
};

const handle = (fn: (req: Request, res: Response) => Promise<void>) => async (req: Request, res: Response): Promise<void> => {
  try { await fn(req, res); } catch (error) {
    // Never log salary figures or names: only the message.
    req.log.error({ err: error instanceof Error ? error.message : 'unknown' }, 'Payroll calculator request failed');
    if (!res.headersSent) res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
};

const bad = (res: Response, error: string, status = 400) => { res.status(status).json({ error }); };
const idOf = (value: unknown): number | null => { const n = Number(value); return Number.isInteger(n) && n > 0 ? n : null; };

router.use('/payroll-calc', requireAuth, requirePayrollRole);

router.get('/payroll-calc/me', handle(async (_req, res) => { res.json({ role: actorOf(res).role }); }));

// ── Rules ─────────────────────────────────────────────────────────────────────
router.get('/payroll-calc/settings', handle(async (_req, res) => { res.json({ settings: await loadSettings(db) }); }));

router.put('/payroll-calc/settings', directorOnly, handle(async (req, res) => {
  const current = await loadSettings(db);
  const next = validateSettings(req.body, current);
  if (!next.ok) return bad(res, next.error);
  await withTransaction(db, async q => {
    await saveSettings(q, next.value, actorOf(res).userId);
    await writeAudit(q, { actorType: 'USER', actorUserId: actorOf(res).userId, action: 'PAYROLL_SETTINGS_CHANGED', entityType: 'payroll_calc_settings', entityId: '1', oldValue: current, newValue: next.value });
  });
  res.json({ settings: next.value });
}));

// ── Salary set-up ────────────────────────────────────────────────────────────
router.get('/payroll-calc/salary', handle(async (_req, res) => { res.json({ rows: await listSalary(db) }); }));

router.put('/payroll-calc/salary/:employeeId', directorOnly, handle(async (req, res) => {
  const employeeId = idOf(req.params.employeeId);
  if (!employeeId) return bad(res, 'Invalid employee');
  const input = validateSalary(req.body);
  if (!input.ok) return bad(res, input.error);
  const saved = await withTransaction(db, async q => {
    const result = await saveSalary(q, employeeId, input.value, actorOf(res).userId);
    if (result.ok) await writeAudit(q, { actorType: 'USER', actorUserId: actorOf(res).userId, action: 'PAYROLL_SALARY_CHANGED', entityType: 'employee_salary_setup', entityId: String(employeeId), oldValue: result.old, newValue: input.value });
    return result;
  });
  if (!saved.ok) return bad(res, saved.error, 404);
  res.json({ ok: true });
}));

/** The workbook arrives as base64 text in a JSON body (a few kilobytes for a school), so no upload service is needed. */
function readWorkbook(req: Request, res: Response) {
  const file = (req.body as { file?: unknown } | undefined)?.file;
  if (typeof file !== 'string' || file.length === 0) { bad(res, 'Choose an Excel file'); return null; }
  if (file.length > MAX_IMPORT_BYTES * 1.4) { bad(res, 'The file is too large'); return null; }
  const parsed = parseSalaryWorkbook(Buffer.from(file, 'base64'));
  if (!parsed.ok) { bad(res, parsed.error); return null; }
  return parsed;
}

router.post('/payroll-calc/salary/import/preview', directorOnly, handle(async (req, res) => {
  const parsed = readWorkbook(req, res);
  if (!parsed) return;
  const rows = await matchRows(db, parsed.rows);
  res.json({ sheet: parsed.sheet, rows, ready: rows.filter(r => r.status === 'READY').length });
}));

router.post('/payroll-calc/salary/import/commit', directorOnly, handle(async (req, res) => {
  const parsed = readWorkbook(req, res);
  if (!parsed) return;
  const result = await withTransaction(db, async q => {
    const rows = await matchRows(q, parsed.rows);
    const counts = await commitRows(q, rows, actorOf(res).userId);
    await writeAudit(q, { actorType: 'USER', actorUserId: actorOf(res).userId, action: 'PAYROLL_SALARY_IMPORTED', entityType: 'employee_salary_setup', newValue: counts });
    return counts;
  });
  res.json(result);
}));

// ── Drafts ────────────────────────────────────────────────────────────────────
router.get('/payroll-calc/drafts', handle(async (_req, res) => { res.json({ drafts: await listDrafts(db) }); }));

router.post('/payroll-calc/drafts', directorOnly, handle(async (req, res) => {
  const month = validateMonth((req.body as { month?: unknown })?.month, (req.body as { year?: unknown })?.year);
  if (!month.ok) return bad(res, month.error);
  const result = await generateDraft(db, { month: month.month, year: month.year, userId: actorOf(res).userId });
  if (!result.ok) return bad(res, result.error, 409);
  res.status(201).json(await getDraft(db, result.draftId));
}));

router.get('/payroll-calc/drafts/:id', handle(async (req, res) => {
  const id = idOf(req.params.id);
  if (!id) return bad(res, 'Invalid draft');
  const view = await getDraft(db, id);
  if (!view) return bad(res, 'Draft not found', 404);
  res.json(view);
}));

router.post('/payroll-calc/drafts/:id/discard', directorOnly, handle(async (req, res) => {
  const id = idOf(req.params.id);
  if (!id) return bad(res, 'Invalid draft');
  const result = await withTransaction(db, q => discardDraft(q, id, actorOf(res).userId));
  if (!result.ok) return bad(res, result.error, result.status);
  res.json({ ok: true });
}));

router.patch('/payroll-calc/lines/:id', handle(async (req, res) => {
  const id = idOf(req.params.id);
  if (!id) return bad(res, 'Invalid line');
  const patch = validatePatch(req.body);
  if (!patch.ok) return bad(res, patch.error);
  const result = await updateLine(db, id, patch.value, patch.reason, actorOf(res).userId);
  if (!result.ok) return bad(res, result.error, result.status);
  res.json({ line: result.line, totals: result.totals });
}));

export default router;
