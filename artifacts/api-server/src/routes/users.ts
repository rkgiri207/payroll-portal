import bcrypt from 'bcryptjs';
import { Router, type Request, type Response, type NextFunction } from 'express';
import { pool } from '@workspace/db';
import { requireAuth } from '../middlewares/requireAuth';
import { createAuditLog } from '../lib/audit';
import { asPoolLike } from '../lib/attendance/db';
import { resolveRole } from '../lib/attendance/adminAccess';
import { toId } from '../lib/attendance/adminValidation';
import { normaliseAccess, type StaffState } from '../lib/access/staffAccess';
import {
  createStaffLogin, listStaffLogins, passwordProblem, resetPassword, setAccess, setActive, temporaryPassword,
} from '../lib/access/userStore';

const router = Router();
const db = asPoolLike(pool);
const staffOf = (res: Response): StaffState | null => (res.locals.staff as StaffState | null | undefined) ?? null;
const bad = (res: Response, error: string, status = 400) => { res.status(status).json({ error }); };

const handle = (fn: (req: Request, res: Response) => Promise<void>) => async (req: Request, res: Response): Promise<void> => {
  try {
    res.setHeader('Cache-Control', 'no-store');
    await fn(req, res);
  } catch (error) {
    // Never log the request body: it can hold a password.
    req.log.error({ err: error instanceof Error ? error.message : 'unknown' }, 'User access request failed');
    if (!res.headersSent) res.status(500).json({ error: 'Something went wrong. Please try again.' });
  }
};

async function isDirector(req: Request, res: Response): Promise<boolean> {
  return !staffOf(res) && (await resolveRole(db, req.session.userId!).catch(() => null)) === 'DIRECTOR';
}

async function requireDirector(req: Request, res: Response, next: NextFunction): Promise<void> {
  if (await isDirector(req, res)) next();
  else bad(res, 'Only the Director can manage logins', 403);
}

const audit = (req: Request, action: string, userId: number, details: string) =>
  createAuditLog({ action, entityType: 'user', entityId: userId, performedBy: req.session.userId!, details });

router.get('/auth/access', requireAuth, handle(async (req, res) => {
  const staff = staffOf(res);
  res.json({ staff: Boolean(staff), access: staff?.access ?? null, mustChangePassword: staff?.mustChangePassword ?? false, canManageUsers: await isDirector(req, res) });
}));

router.post('/auth/change-password', requireAuth, handle(async (req, res) => {
  if (!staffOf(res)) return bad(res, 'This is for staff logins', 403);
  const { currentPassword, newPassword } = (req.body ?? {}) as { currentPassword?: unknown; newPassword?: unknown };
  const problem = passwordProblem(newPassword);
  if (problem) return bad(res, problem);
  const userId = req.session.userId!;
  const { rows } = await db.query<{ password_hash: string }>('select password_hash from users where id = $1', [userId]);
  if (typeof currentPassword !== 'string' || !rows[0] || !(await bcrypt.compare(currentPassword, rows[0].password_hash))) {
    return bad(res, 'The current password is not right.');
  }
  if (currentPassword === newPassword) return bad(res, 'Choose a password different from the current one.');
  await db.query('update users set password_hash = $2, updated_at = now() where id = $1', [userId, await bcrypt.hash(newPassword as string, 10)]);
  await db.query('update staff_access set must_change_password = false, updated_at = now() where user_id = $1', [userId]);
  await audit(req, 'PASSWORD_CHANGED', userId, 'A staff login changed its password');
  res.json({ ok: true });
}));

router.get('/users', requireAuth, requireDirector, handle(async (_req, res) => {
  res.json({ users: await listStaffLogins(db) });
}));

router.post('/users', requireAuth, requireDirector, handle(async (req, res) => {
  const body = (req.body ?? {}) as { name?: unknown; email?: unknown; access?: unknown };
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  if (!name || name.length > 100) return bad(res, 'Give a name.');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 200) return bad(res, 'Give a valid email address.');
  const password = temporaryPassword();
  const created = await createStaffLogin(db, { name, email, passwordHash: await bcrypt.hash(password, 10), access: normaliseAccess(body.access), createdBy: req.session.userId! });
  if (!created.ok) return bad(res, created.error, 409);
  await audit(req, 'STAFF_LOGIN_ADDED', created.id, `Staff login added for ${email}`);
  res.status(201).json({ id: created.id, temporaryPassword: password });
}));

router.patch('/users/:id/access', requireAuth, requireDirector, handle(async (req, res) => {
  const id = toId(req.params.id);
  const access = normaliseAccess((req.body as { access?: unknown } | undefined)?.access);
  if (!id || !(await setAccess(db, id, access))) return bad(res, 'Staff login not found', 404);
  await audit(req, 'STAFF_ACCESS_CHANGED', id, `Access set to ${JSON.stringify(access)}`);
  res.json({ ok: true });
}));

router.post('/users/:id/reset-password', requireAuth, requireDirector, handle(async (req, res) => {
  const id = toId(req.params.id);
  const password = temporaryPassword();
  if (!id || !(await resetPassword(db, id, await bcrypt.hash(password, 10)))) return bad(res, 'Staff login not found', 404);
  await audit(req, 'STAFF_PASSWORD_RESET', id, 'Temporary password issued');
  res.json({ temporaryPassword: password });
}));

router.post('/users/:id/active', requireAuth, requireDirector, handle(async (req, res) => {
  const id = toId(req.params.id);
  const active = (req.body as { active?: unknown } | undefined)?.active === true;
  if (!id || !(await setActive(db, id, active))) return bad(res, 'Staff login not found', 404);
  await audit(req, active ? 'STAFF_ACCESS_RESTORED' : 'STAFF_ACCESS_REVOKED', id, active ? 'Login switched on' : 'Login switched off');
  res.json({ ok: true });
}));

export default router;
