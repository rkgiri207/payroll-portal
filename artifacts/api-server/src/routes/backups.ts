import bcrypt from 'bcryptjs';
import { Router, type Request, type Response, type NextFunction } from 'express';
import { pool } from '@workspace/db';
import { requireAuth } from '../middlewares/requireAuth';
import { createAuditLog } from '../lib/audit';
import { asPoolLike } from '../lib/attendance/db';
import { resolveRole } from '../lib/attendance/adminAccess';
import { BACKUP_ID, backupWarning, downloadLink, listBackups, listRestores, newRestoreId, readBackupSettings, startBackup, startRestore, type BackupSettings } from '../lib/backup/backups';

const router = Router();
const db = asPoolLike(pool);

/** Director only. A staff login is also refused earlier, because no module lists these routes. */
async function requireDirector(req: Request, res: Response, next: NextFunction): Promise<void> {
  const role = res.locals.staff ? null : await resolveRole(db, req.session.userId!).catch(() => null);
  if (role === 'DIRECTOR') next();
  else res.status(403).json({ error: 'Only the Director can use backups' });
}

const handle = (fn: (req: Request, res: Response, settings: BackupSettings) => Promise<void>) => async (req: Request, res: Response): Promise<void> => {
  res.setHeader('Cache-Control', 'no-store');
  const read = readBackupSettings(process.env);
  if ('missing' in read) {
    // Names only, never values.
    res.status(503).json({ error: 'Backups are not set up on this site yet.', missing: read.missing });
    return;
  }
  try {
    await fn(req, res, read.settings);
  } catch (error) {
    req.log.error({ err: error instanceof Error ? error.message : 'unknown' }, 'Backup request failed');
    if (!res.headersSent) res.status(502).json({ error: 'Could not reach the backup service. Please try again.' });
  }
};

router.get('/backups', requireAuth, requireDirector, handle(async (_req, res, settings) => {
  const backups = await listBackups(settings);
  const restores = await listRestores(settings).catch(() => []);
  res.json({ environment: settings.environment, backups, warning: backupWarning(backups), restores });
}));

router.post('/backups/run', requireAuth, requireDirector, handle(async (req, res, settings) => {
  if ((await listBackups(settings)).some(b => b.status === 'RUNNING')) {
    res.status(409).json({ error: 'A backup is already running. Wait for it to finish.' });
    return;
  }
  await startBackup(settings);
  await createAuditLog({ action: 'BACKUP_REQUESTED', entityType: 'backup', performedBy: req.session.userId!, details: 'Back up now' });
  res.status(202).json({ ok: true });
}));

router.get('/backups/:id/download', requireAuth, requireDirector, handle(async (req, res, settings) => {
  const id = String(req.params.id);
  if (!BACKUP_ID.test(id)) { res.status(404).json({ error: 'Backup not found' }); return; }
  await createAuditLog({ action: 'BACKUP_DOWNLOADED', entityType: 'backup', performedBy: req.session.userId!, details: id });
  res.json({ url: downloadLink(settings, id) });
}));

/** Replaces the live data with a saved backup. Needs the typed word and the Director's own password. */
router.post('/backups/:id/restore', requireAuth, requireDirector, handle(async (req, res, settings) => {
  const id = String(req.params.id);
  if (!BACKUP_ID.test(id)) { res.status(404).json({ error: 'Backup not found' }); return; }
  const body = (req.body ?? {}) as { confirm?: unknown; password?: unknown };
  if (body.confirm !== 'RESTORE' || typeof body.password !== 'string' || !body.password) {
    res.status(400).json({ error: 'Type RESTORE and enter your password to continue.' });
    return;
  }
  const found = await pool.query('select password_hash from users where id = $1', [req.session.userId]);
  const hash = found.rows[0]?.password_hash as string | undefined;
  if (!hash || !(await bcrypt.compare(body.password, hash))) {
    // 403, not 401: a wrong password here must not look like an expired login.
    await createAuditLog({ action: 'BACKUP_RESTORE_REFUSED', entityType: 'backup', performedBy: req.session.userId!, details: `${id}: wrong password` });
    res.status(403).json({ error: 'That password is not correct. Nothing was restored.' });
    return;
  }
  const backups = await listBackups(settings);
  if (!backups.some(b => b.id === id && b.status === 'OK')) { res.status(404).json({ error: 'That backup is not available to restore.' }); return; }
  if ((await listRestores(settings)).some(r => r.status === 'RUNNING')) {
    res.status(409).json({ error: 'A restore is already running. Wait for it to finish.' });
    return;
  }
  const restoreId = newRestoreId();
  await startRestore(settings, id, restoreId);
  await createAuditLog({ action: 'BACKUP_RESTORE_REQUESTED', entityType: 'backup', performedBy: req.session.userId!, details: `Restore ${id} (${restoreId})` });
  res.status(202).json({ ok: true, restoreId });
}));

export default router;
