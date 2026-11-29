import { writeAudit } from './auditStore';
import type { PoolLike } from './db';
import type { SelfieStorage } from './selfieStorage';

/**
 * Selfies are kept only for the number of days set in Settings, then deleted for good. Only the picture
 * goes: the check-in or check-out record itself (time, place, status, review) is kept for the register.
 *
 * Safety rules
 *  - A selfie is marked deleted only AFTER the file is really gone from storage. If storage fails, the
 *    row is left as it is and tried again on the next pass; nothing is ever marked deleted by mistake.
 *  - A file that is already missing counts as gone (the storage layer treats "not found" as success).
 *  - The work is done in small batches inside a time budget, so a large backlog is cleared over a few
 *    passes without slowing anything else. Each pass writes one audit entry with counts only.
 */

export interface PurgeResult {
  deleted: number;
  /** Files storage could not delete this time (they stay and are retried). */
  failed: number;
  /** True when more are waiting, so the next pass should carry on. */
  more: boolean;
}

export const PURGE_BATCH = 100;
export const PURGE_BUDGET_MS = 6_000;

/** The moment before which a selfie is past its retention: now minus the retention days. */
export const purgeCutoff = (now: Date, retentionDays: number): Date => new Date(now.getTime() - retentionDays * 86_400_000);

export async function purgeExpiredSelfies(
  pool: PoolLike, storage: SelfieStorage,
  input: { retentionDays: number; now: Date; limit?: number; budgetMs?: number },
): Promise<PurgeResult> {
  const limit = Math.min(Math.max(input.limit ?? PURGE_BATCH, 1), 500);
  const deadline = Date.now() + (input.budgetMs ?? PURGE_BUDGET_MS);
  const { rows } = await pool.query<{ id: string; selfie_path: string }>(
    `select id, selfie_path from attendance_events
      where selfie_path is not null and selfie_deleted_at is null and server_ts < $1::timestamptz
      order by server_ts limit $2`,
    [purgeCutoff(input.now, input.retentionDays).toISOString(), limit],
  );

  let deleted = 0;
  let failed = 0;
  for (const row of rows) {
    if (Date.now() > deadline) break;
    try {
      await storage.remove(row.selfie_path);
    } catch {
      failed += 1;                                                   // the file may still exist: leave the row alone
      continue;
    }
    const { rowCount } = await pool.query(
      `update attendance_events set selfie_deleted_at = now(), selfie_path = null
        where id = $1 and selfie_deleted_at is null`,
      [row.id],
    );
    if ((rowCount ?? 0) > 0) deleted += 1;
  }

  if (deleted > 0 || failed > 0) {
    await writeAudit(pool, {
      actorType: 'SYSTEM', action: 'SELFIES_PURGED', entityType: 'attendance_events',
      newValue: { deleted, failed, retentionDays: input.retentionDays },
    });
  }
  return { deleted, failed, more: rows.length === limit && deleted > 0 };
}

const MARKER = 'selfie_purge_last_hour';

/** Run at most once per India hour once everything is cleared; carries on every pass while a backlog remains. */
export async function purgeOncePerHour(
  pool: PoolLike, storage: SelfieStorage, now: Date, retentionDays: number,
): Promise<PurgeResult | null> {
  const hour = new Date(now.getTime() + 5.5 * 3_600_000).toISOString().slice(0, 13);   // India date and hour
  const { rows } = await pool.query<{ value: unknown }>('select value from attendance_settings where key = $1', [MARKER]);
  if (rows[0]?.value === hour) return null;
  const result = await purgeExpiredSelfies(pool, storage, { retentionDays, now });
  if (!result.more && result.failed === 0) {
    await pool.query(
      `insert into attendance_settings (key, value, description) values ($1, to_jsonb($2::text), 'Bookkeeping: the last hour the selfie clean-up finished')
       on conflict (key) do update set value = excluded.value, updated_at = now()`,
      [MARKER, hour],
    );
  }
  return result;
}
