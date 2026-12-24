import { Router, type NextFunction, type Request, type Response } from 'express';
import { pool } from '@workspace/db';
import { requireAuth } from '../middlewares/requireAuth';
import { resolveRole, type AttendanceRole } from '../lib/attendance/adminAccess';
import { writeAudit } from '../lib/attendance/auditStore';
import { asPoolLike, withTransaction } from '../lib/attendance/db';
import {
  addBackLine, calendarWorkingDays, discardDraft, generateDraft, getDraft, listDrafts, listSalary, loadSettings, saveSalary, saveSettings, removeLine, updateLine,
  monthName, validateMonth, validatePatch, validateSalary, validateSettings,
} from '../lib/payrollCalc/payrollCalcStore';
import { createAuditLog } from '../lib/audit';
import { commitBankRows, MAX_BANK_XLSX_BYTES, matchBankRows, parseBankWorkbook, publicRow } from '../lib/payrollCalc/bankExcel';
import { buildDraftWorkbook, fileNameFor } from '../lib/payrollCalc/draftExcel';
import { finaliseCheck, finaliseDraft } from '../lib/payrollCalc/finalise';
import { cbxCheck, cbxFile, commitImport, listBank, previewImport, saveBank, validateBank } from '../lib/payrollCalc/bankStore';
import { istParts } from '../lib/attendance/time';
import { addExtras, changeExtra, validateAddExtras, validateAmount } from '../lib/payrollCalc/extraEarnings';
import { addDeduction, changeDeduction, validateAddDeduction } from '../lib/payrollCalc/extraDeductions';
import { getPanel, setLastWorkingDay, updateDetails, validateDetails } from '../lib/payrollCalc/employeePanel';
import { applyIncrement, carryGrossForward, defaultIncrementMonth, listHistory, previewIncrement, validateIncrement } from '../lib/payrollCalc/salaryHistory';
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

/** What the school calendar says the month's working days are, for the Director to confirm before generating. */
router.get('/payroll-calc/working-days', handle(async (req, res) => {
  const month = validateMonth(Number(req.query.month), Number(req.query.year));
  if (!month.ok) return bad(res, month.error);
  res.json({ calendar: await calendarWorkingDays(db, month.month, month.year) });
}));

router.post('/payroll-calc/drafts', directorOnly, handle(async (req, res) => {
  const month = validateMonth((req.body as { month?: unknown })?.month, (req.body as { year?: unknown })?.year);
  if (!month.ok) return bad(res, month.error);
  const wd = (req.body as { workingDays?: unknown })?.workingDays;
  if (wd !== undefined && wd !== null && typeof wd !== 'number') return bad(res, 'Working days must be a number');
  const result = await generateDraft(db, { month: month.month, year: month.year, userId: actorOf(res).userId, workingDays: typeof wd === 'number' ? wd : null });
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
  const forward = (req.body as { scope?: unknown })?.scope === 'FORWARD' && patch.value.monthlyGross !== undefined;
  if (forward && actorOf(res).role !== 'DIRECTOR') return bad(res, 'Only the Director can change the salary for later months', 403);
  const result = await updateLine(db, id, patch.value, patch.reason, actorOf(res).userId);
  if (!result.ok) return bad(res, result.error, result.status);
  let salaryChanged = false;
  if (forward) {
    const carried = await carryGrossForward(db, id, actorOf(res).userId);
    if (!carried.ok) return bad(res, carried.error, carried.status);
    salaryChanged = carried.changed;
  }
  res.json({ line: result.line, totals: result.totals, salaryChanged });
}));

// ── Taking people off a month's sheet, and putting them back ──────────────────
router.post('/payroll-calc/lines/:id/remove', directorOnly, handle(async (req, res) => {
  const id = idOf(req.params.id);
  if (!id) return bad(res, 'Invalid line');
  const reason = typeof (req.body as { reason?: unknown })?.reason === 'string' ? (req.body as { reason: string }).reason.trim() : '';
  if (!reason) return bad(res, 'Say why this person is being taken off the sheet');
  const result = await removeLine(db, { lineId: id, reason, userId: actorOf(res).userId });
  if (!result.ok) return bad(res, result.error, result.status);
  res.json({ ok: true });
}));

router.post('/payroll-calc/drafts/:id/add-back', directorOnly, handle(async (req, res) => {
  const id = idOf(req.params.id);
  const employeeId = idOf((req.body as { employeeId?: unknown })?.employeeId);
  if (!id || !employeeId) return bad(res, 'Choose the person to add back');
  const result = await addBackLine(db, { draftId: id, employeeId, userId: actorOf(res).userId });
  if (!result.ok) return bad(res, result.error, result.status);
  res.json({ ok: true });
}));

// ── Extra earnings: bonus, incentive, arrears, anything else, paid on top of the net pay ──
router.post('/payroll-calc/extras', directorOnly, handle(async (req, res) => {
  const input = validateAddExtras(req.body);
  if (!input.ok) return bad(res, input.error);
  const result = await addExtras(db, input.value, actorOf(res).userId);
  if (!result.ok) return bad(res, result.error, result.status);
  res.status(201).json({ added: result.added, replaced: result.replaced, total: result.total });
}));

router.put('/payroll-calc/extras/:id', directorOnly, handle(async (req, res) => {
  const id = idOf(req.params.id);
  if (!id) return bad(res, 'Invalid earning');
  const body = (req.body ?? {}) as { amount?: unknown; note?: unknown };
  let amount: number | undefined;
  if (body.amount !== undefined) {
    const a = validateAmount(body.amount);
    if (!a.ok) return bad(res, a.error);
    amount = a.amount;
  }
  const note = body.note === undefined ? undefined : typeof body.note === 'string' && body.note.trim() ? body.note.trim().slice(0, 200) : null;
  if (amount === undefined && note === undefined) return bad(res, 'Nothing to change');
  const result = await changeExtra(db, { id, userId: actorOf(res).userId, remove: false, amount, note });
  if (!result.ok) return bad(res, result.error, result.status);
  res.json({ ok: true });
}));

// ── Named other deductions: salary advance, fine, loan recovery... They add into the person's "Other deductions" ──
router.post('/payroll-calc/deductions', directorOnly, handle(async (req, res) => {
  const input = validateAddDeduction(req.body);
  if (!input.ok) return bad(res, input.error);
  const result = await addDeduction(db, input.value, actorOf(res).userId);
  if (!result.ok) return bad(res, result.error, result.status);
  res.status(201).json({ ok: true, replaced: result.replaced });
}));

router.put('/payroll-calc/deductions/:id', directorOnly, handle(async (req, res) => {
  const id = idOf(req.params.id);
  if (!id) return bad(res, 'Invalid deduction');
  const body = (req.body ?? {}) as { amount?: unknown; note?: unknown };
  let amount: number | undefined;
  if (body.amount !== undefined) {
    const a = validateAmount(body.amount);
    if (!a.ok) return bad(res, a.error);
    amount = a.amount;
  }
  const note = body.note === undefined ? undefined : typeof body.note === 'string' && body.note.trim() ? body.note.trim().slice(0, 200) : null;
  if (amount === undefined && note === undefined) return bad(res, 'Nothing to change');
  const result = await changeDeduction(db, { id, userId: actorOf(res).userId, remove: false, amount, note });
  if (!result.ok) return bad(res, result.error, result.status);
  res.json({ ok: true });
}));

router.delete('/payroll-calc/deductions/:id', directorOnly, handle(async (req, res) => {
  const id = idOf(req.params.id);
  if (!id) return bad(res, 'Invalid deduction');
  const result = await changeDeduction(db, { id, userId: actorOf(res).userId, remove: true });
  if (!result.ok) return bad(res, result.error, result.status);
  res.json({ ok: true });
}));

router.delete('/payroll-calc/extras/:id', directorOnly, handle(async (req, res) => {
  const id = idOf(req.params.id);
  if (!id) return bad(res, 'Invalid earning');
  const result = await changeExtra(db, { id, userId: actorOf(res).userId, remove: true });
  if (!result.ok) return bad(res, result.error, result.status);
  res.json({ ok: true });
}));

// ── One person, in full ────────────────────────────────────────────────────────
router.get('/payroll-calc/lines/:id/employee', handle(async (req, res) => {
  const id = idOf(req.params.id);
  if (!id) return bad(res, 'Invalid line');
  const panel = await getPanel(db, id, actorOf(res).role === 'DIRECTOR');
  if (!panel) return bad(res, 'Line not found', 404);
  res.json(panel);
}));

router.patch('/payroll-calc/lines/:id/employee', directorOnly, handle(async (req, res) => {
  const id = idOf(req.params.id);
  if (!id) return bad(res, 'Invalid line');
  const patch = validateDetails(req.body, istParts(new Date()).workDate);
  if (!patch.ok) return bad(res, patch.error);
  const result = await updateDetails(db, { lineId: id, patch: patch.value, userId: actorOf(res).userId });
  if (!result.ok) return bad(res, result.error, result.status);
  res.json({ ok: true, changed: result.changed });
}));

/** Stop paying someone after a day (a leaver), or clear it with an empty date. */
router.put('/payroll-calc/salary/:employeeId/last-working-day', directorOnly, handle(async (req, res) => {
  const employeeId = idOf(req.params.employeeId);
  if (!employeeId) return bad(res, 'Invalid employee');
  const raw = (req.body as { date?: unknown })?.date;
  const date = typeof raw === 'string' && raw.trim() ? raw.trim() : null;
  const result = await withTransaction(db, q => setLastWorkingDay(q, employeeId, date, actorOf(res).userId));
  if (!result.ok) return bad(res, result.error, result.status);
  res.json({ ok: true });
}));

// ── Salary history and increments ─────────────────────────────────────────────
router.get('/payroll-calc/salary/:employeeId/history', handle(async (req, res) => {
  const employeeId = idOf(req.params.employeeId);
  if (!employeeId) return bad(res, 'Invalid employee');
  res.json({ history: await listHistory(db, employeeId) });
}));

router.get('/payroll-calc/increments/default-month', handle(async (_req, res) => {
  res.json({ month: await defaultIncrementMonth(db, istParts(new Date()).workDate) });
}));

router.post('/payroll-calc/increments/preview', directorOnly, handle(async (req, res) => {
  const input = validateIncrement(req.body);
  if (!input.ok) return bad(res, input.error);
  res.json(await previewIncrement(db, input.value, istParts(new Date())));
}));

router.post('/payroll-calc/increments', directorOnly, handle(async (req, res) => {
  const input = validateIncrement(req.body);
  if (!input.ok) return bad(res, input.error);
  const result = await applyIncrement(db, { change: input.value, confirm: (req.body as { confirm?: unknown }).confirm === true, userId: actorOf(res).userId, now: istParts(new Date()) });
  if (!result.ok) {
    res.status(result.status).json({ error: result.error, blockers: result.blockers, warnings: result.warnings });
    return;
  }
  res.status(201).json({ changed: result.changed, arrearsAdded: result.arrearsAdded });
}));

// ── Excel download and Finalise ───────────────────────────────────────────────
router.get('/payroll-calc/drafts/:id/excel', handle(async (req, res) => {
  const id = idOf(req.params.id);
  if (!id) return bad(res, 'Invalid draft');
  const view = await getDraft(db, id);
  if (!view) return bad(res, 'Draft not found', 404);
  const mobiles = await db.query<{ id: number; mobile_number: string | null }>(`select id, mobile_number from employees where id = any($1::int[])`, [view.lines.map(l => l.employeeId)]);
  const file = buildDraftWorkbook(view, new Map(mobiles.rows.map(m => [m.id, m.mobile_number])));
  await writeAudit(db, {
    actorType: 'USER', actorUserId: actorOf(res).userId, action: 'PAYROLL_EXCEL_DOWNLOADED', entityType: 'payroll_draft', entityId: String(id),
    newValue: { people: view.lines.length, draftStatus: view.draft.status },
  });
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="${fileNameFor(view.draft.payMonth, view.draft.payYear)}"`);
  res.setHeader('Cache-Control', 'no-store');
  res.send(file);
}));

router.get('/payroll-calc/drafts/:id/finalise/check', directorOnly, handle(async (req, res) => {
  const id = idOf(req.params.id);
  if (!id) return bad(res, 'Invalid draft');
  const check = await finaliseCheck(db, id);
  if (!check) return bad(res, 'Draft not found', 404);
  res.json(check);
}));

router.post('/payroll-calc/drafts/:id/finalise', directorOnly, handle(async (req, res) => {
  const id = idOf(req.params.id);
  if (!id) return bad(res, 'Invalid draft');
  if ((req.body as { confirm?: unknown } | undefined)?.confirm !== true) return bad(res, 'Please confirm that you want to finalise this payroll');
  const result = await finaliseDraft(db, { draftId: id, userId: actorOf(res).userId });
  if (!result.ok) return bad(res, result.error, result.status);
  // The same portal audit entry an upload writes, so the run shows up in the existing audit trail.
  await createAuditLog({
    action: 'PAYROLL_FINALISED', entityType: 'payroll_run', entityId: result.runId, performedBy: actorOf(res).userId,
    details: `Payroll run for ${monthName(result.month, result.year)} created from the payroll calculator, ${result.people} employees`,
  });
  res.status(201).json({ runId: result.runId, people: result.people, totalNet: result.totals.totalNet });
}));

// ── Bank details and the salary transfer file (Director only) ──────────────────
// Account numbers are never returned (only the last four digits), never logged, and the audit log holds masked values.
router.get('/payroll-calc/bank', directorOnly, handle(async (_req, res) => { res.json({ rows: await listBank(db) }); }));

router.put('/payroll-calc/bank/:employeeId', directorOnly, handle(async (req, res) => {
  const employeeId = idOf(req.params.employeeId);
  if (!employeeId) return bad(res, 'Invalid employee');
  const input = validateBank(req.body);
  if (!input.ok) return bad(res, input.error);
  const saved = await withTransaction(db, async q => {
    const result = await saveBank(q, employeeId, input.account, input.ifsc, actorOf(res).userId);
    if (result.ok) {
      await writeAudit(q, {
        actorType: 'USER', actorUserId: actorOf(res).userId, action: 'PAYROLL_BANK_CHANGED', entityType: 'employee_bank_details', entityId: String(employeeId),
        oldValue: result.old, newValue: { account: result.accountMasked, ifsc: input.ifsc },
      });
    }
    return result;
  });
  if (!saved.ok) return bad(res, saved.error, 404);
  res.json({ ok: true });
}));

/** The bank file arrives as base64 text of the file's bytes (a few kilobytes), like the salary workbook. */
function readTextFile(req: Request, res: Response): string | null {
  const file = (req.body as { file?: unknown } | undefined)?.file;
  if (typeof file !== 'string' || file.length === 0) { bad(res, 'Choose the bank file'); return null; }
  if (file.length > 2_800_000) { bad(res, 'The file is too large'); return null; }
  return Buffer.from(file, 'base64').toString('utf8');
}

router.post('/payroll-calc/bank/import/preview', directorOnly, handle(async (req, res) => {
  const text = readTextFile(req, res);
  if (text === null) return;
  const result = await previewImport(db, text);
  if (!result.ok) return bad(res, result.error);
  res.json(result.preview);
}));

/** An Excel sheet of bank details: Employee ID, Account Number and IFSC columns. Same safety as the text file import. */
function readBankSheet(req: Request, res: Response) {
  const file = (req.body as { file?: unknown } | undefined)?.file;
  if (typeof file !== 'string' || file.length === 0) { bad(res, 'Choose an Excel file'); return null; }
  if (file.length > MAX_BANK_XLSX_BYTES * 1.4) { bad(res, 'The file is too large'); return null; }
  const parsed = parseBankWorkbook(Buffer.from(file, 'base64'));
  if (!parsed.ok) { bad(res, parsed.error); return null; }
  return parsed;
}

router.post('/payroll-calc/bank/excel/preview', directorOnly, handle(async (req, res) => {
  const parsed = readBankSheet(req, res);
  if (!parsed) return;
  const rows = await matchBankRows(db, parsed.rows);
  res.json({ sheet: parsed.sheet, rows: rows.map(publicRow), ready: rows.filter(r => r.status === 'READY').length, toCheck: rows.filter(r => r.status === 'CHECK').length });
}));

router.post('/payroll-calc/bank/excel/commit', directorOnly, handle(async (req, res) => {
  const parsed = readBankSheet(req, res);
  if (!parsed) return;
  const confirm = (req.body as { confirmRows?: unknown }).confirmRows;
  const confirmedRows = Array.isArray(confirm) ? confirm.map(Number).filter(n => Number.isInteger(n) && n > 0) : [];
  const result = await withTransaction(db, async q => {
    const rows = await matchBankRows(q, parsed.rows);
    const done = await commitBankRows(q, rows, confirmedRows, actorOf(res).userId);
    await writeAudit(q, {
      actorType: 'USER', actorUserId: actorOf(res).userId, action: 'PAYROLL_BANK_IMPORTED_EXCEL', entityType: 'employee_bank_details',
      newValue: { saved: done.saved, skipped: done.skipped, accounts: done.masked },
    });
    return done;
  });
  res.json({ saved: result.saved, skipped: result.skipped });
}));

router.post('/payroll-calc/bank/import/commit', directorOnly, handle(async (req, res) => {
  const text = readTextFile(req, res);
  if (text === null) return;
  const mapping = (req.body as { mapping?: unknown }).mapping;
  if (typeof mapping !== 'object' || mapping === null || Array.isArray(mapping)) return bad(res, 'Choose which employee each line belongs to');
  const result = await withTransaction(db, async q => {
    const r = await commitImport(q, text, mapping as Record<string, unknown>, actorOf(res).userId);
    if (r.ok) {
      await writeAudit(q, {
        actorType: 'USER', actorUserId: actorOf(res).userId, action: 'PAYROLL_BANK_IMPORTED', entityType: 'employee_bank_details',
        newValue: { saved: r.saved, skipped: r.skipped, accounts: r.masked },
      });
    }
    return r;
  });
  if (!result.ok) return bad(res, result.error);
  res.json({ saved: result.saved, skipped: result.skipped });
}));

router.get('/payroll-calc/drafts/:id/cbx/check', directorOnly, handle(async (req, res) => {
  const id = idOf(req.params.id);
  if (!id) return bad(res, 'Invalid draft');
  const result = await cbxCheck(db, id);
  if (!result) return bad(res, 'Draft not found', 404);
  res.json(result);
}));

router.get('/payroll-calc/drafts/:id/cbx', directorOnly, handle(async (req, res) => {
  const id = idOf(req.params.id);
  if (!id) return bad(res, 'Invalid draft');
  const file = await cbxFile(db, id, istParts(new Date()).workDate);
  if (!file) return bad(res, 'Draft not found', 404);
  if (file.count === 0) return bad(res, 'Nobody can be paid yet: add bank details for the people on this sheet first');
  await writeAudit(db, {
    actorType: 'USER', actorUserId: actorOf(res).userId, action: 'PAYROLL_CBX_DOWNLOADED', entityType: 'payroll_draft', entityId: String(id),
    newValue: { people: file.count, leftOut: file.left, total: file.total, draftStatus: file.status },
  });
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${file.name}"`);
  res.setHeader('Cache-Control', 'no-store');
  res.send(file.content);
}));

export default router;
