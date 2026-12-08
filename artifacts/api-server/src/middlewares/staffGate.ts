import type { NextFunction, Request, Response } from 'express';
import { pool } from '@workspace/db';
import { asPoolLike } from '../lib/attendance/db';
import { loadSignedIn, staffMayCall } from '../lib/access/staffAccess';

const db = asPoolLike(pool);

/**
 * In front of every /api route. Nobody signed in: carry on (each route does its own check). A switched-off
 * login is signed out at its next request. A staff login only reaches what it was given.
 */
export async function staffGate(req: Request, res: Response, next: NextFunction): Promise<void> {
  const userId = req.session?.userId;
  if (!userId) { next(); return; }
  // Signing in again must work even if the old session belongs to a login that was switched off.
  if (req.path === '/auth/login' || req.path === '/auth/logout') { next(); return; }
  try {
    const user = await loadSignedIn(db, userId);
    if (!user) {
      req.session.destroy(() => {});
      res.status(401).json({ error: 'Not authenticated' });
      return;
    }
    res.locals.staff = user.staff;
    if (user.staff && !staffMayCall(user.staff, req.method, req.path)) {
      res.status(403).json({ error: 'You do not have access to this' });
      return;
    }
    next();
  } catch (error) {
    req.log.error({ err: error instanceof Error ? error.message : 'unknown' }, 'Access check failed');
    res.status(500).json({ error: 'Something went wrong' });
  }
}
