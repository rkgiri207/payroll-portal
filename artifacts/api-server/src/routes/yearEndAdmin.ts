import { Router, type Request, type Response } from 'express';
import { pool } from '@workspace/db';
import type { AttendanceRole } from '../lib/attendance/adminAccess';
import { toId } from '../lib/attendance/adminValidation';
import { asPoolLike } from '../lib/attendance/db';
import { istParts } from '../lib/attendance/time';
import { closeYear, previewYearEnd } from '../lib/leave/yearEndService';

/**
 * Closing an academic year, admin side. Mounted inside the leave admin router, so sign-in and the
 * attendance-role check have already passed. Anyone with access can preview; only the Director can
 * close, and only by typing the confirmation phrase. Closing is audited and can happen once per year.
 */
const router = Router();
const db = asPoolLike(pool);

interface Actor { userId: number; role: AttendanceRole }
const actorOf = (res: Response): Actor => res.locals.actor as Actor;
const bad = (res: Response, error: string, status = 400, extra: Record<string, unknown> = {}) => { res.status(status).json({ error, ...extra }); };

const handle = (fn: (req: Request, res: Response) => Promise<void>) => async (req: Request, res: Response): Promise<void> => {
  try {
    await fn(req, res);
  } catch (error) {
    req.log.error({ err: error instanceof Error ? error.message : 'unknown' }, 'Leave year-end request failed');
    if (!res.headersSent) res.status(500).json({ error: 'Something went wrong. Nothing was changed. Please try again.' });
  }
};

/** What closing the year would do. Posts nothing. */
router.get('/year-end/:yearId', handle(async (req, res) => {
  const yearId = toId(req.params.yearId);
  if (!yearId) return bad(res, 'Invalid academic year');
  const preview = await previewYearEnd(db, { yearId, today: istParts(new Date()).workDate });
  if (!preview.year) return bad(res, 'Academic year not found', 404);
  res.json(preview);
}));

/** Close the year. Only the Director. The server works everything out again; the screen's numbers are not trusted. */
router.post('/year-end/:yearId/close', handle(async (req, res) => {
  const { userId, role } = actorOf(res);
  if (role !== 'DIRECTOR') return bad(res, 'Only the Director can close an academic year', 403);
  const yearId = toId(req.params.yearId);
  if (!yearId) return bad(res, 'Invalid academic year');
  const confirm = typeof req.body?.confirm === 'string' ? req.body.confirm : '';
  const result = await closeYear(db, { yearId, today: istParts(new Date()).workDate, userId, confirm });
  if (!result.ok) return bad(res, result.message, result.code === 'NOT_FOUND' ? 404 : result.code === 'BLOCKED' ? 409 : 400, { code: result.code, blockers: result.blockers });
  res.json(result);
}));

export default router;
