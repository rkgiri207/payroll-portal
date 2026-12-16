import type { Queryable } from './db';
import { writeAudit } from './auditStore';

/**
 * What the Director can do with a WhatsApp alert that did not go out.
 * Send again: back in the queue with a fresh count, so the next sweep tries it. Only for a FAILED alert.
 * Dismiss: marked CANCELLED, so it leaves the list and is never sent. The row stays, so the history is kept.
 */
export type AlertAction = 'RETRY' | 'DISMISS';

export async function actOnAlert(q: Queryable, input: { id: string; action: AlertAction; userId: number }): Promise<'DONE' | 'NOT_FOUND'> {
  const { rows } = await q.query<{ status: string }>(
    input.action === 'RETRY'
      ? `update notification_outbox
            set status = 'QUEUED', attempts = 0, last_error = null, locked_until = null, next_attempt_at = now(), updated_at = now()
          where id = $1 and status = 'FAILED' returning status`
      : `update notification_outbox
            set status = 'CANCELLED', locked_until = null, updated_at = now()
          where id = $1 and (status = 'FAILED' or (status = 'QUEUED' and attempts > 0)) returning status`,
    [input.id],
  );
  if (rows.length === 0) return 'NOT_FOUND';
  await writeAudit(q, {
    actorType: 'USER', actorUserId: input.userId, action: input.action === 'RETRY' ? 'ALERT_SENT_AGAIN' : 'ALERT_DISMISSED',
    entityType: 'notification_outbox', entityId: input.id,
  });
  return 'DONE';
}
