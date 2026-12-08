import { Router, type Request, type Response, type NextFunction } from 'express';
import { pool } from '@workspace/db';
import { requireAuth } from '../middlewares/requireAuth';
import { createAuditLog } from '../lib/audit';
import { asPoolLike } from '../lib/attendance/db';
import { resolveRole } from '../lib/attendance/adminAccess';
import { BACKUP_ID, backupWarning, downloadLink, listBackups, readBackupSettings, startBackup, type BackupSettings } from '../lib/backup/backups';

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
  res.json({ environment: settings.environment, backups, warning: backupWarning(backups) });
}));

router.post('/backups/run', requireAuth, requireDirector, handle(async (req, res, settings) => {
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

export default router;
