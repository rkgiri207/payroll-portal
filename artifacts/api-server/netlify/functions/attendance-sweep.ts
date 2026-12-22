/**
 * Scheduled Netlify function: runs the attendance sweeper every 5 minutes (the schedule is in netlify.toml).
 *
 * It retries queued/failed WhatsApp messages, raises missing check-out exceptions, sends the digest when
 * digest mode is on, and sends the daily "not marked yet" alert. It does nothing unless ATTENDANCE_ENABLED=true.
 *
 * Written in the same style as api.ts (a `handler` export), so Netlify bundles it the same way: the newer
 * "default export" style left the database packages out of the bundle and the function crashed on start.
 *
 * Note: Netlify runs scheduled functions only on a site's PUBLISHED (production) deploy. If
 * this branch is deployed as a branch deploy or deploy preview, the schedule will not fire;
 * use POST /api/attendance/sweep (with the ATTENDANCE_SWEEP_SECRET header) from an external
 * cron instead. The dashboard also triggers a throttled sweep while someone has it open.
 */
import { pool } from '@workspace/db';
import { asPoolLike } from '../../src/lib/attendance/db';
import { runSweep } from '../../src/lib/attendance/sweeper';
import { loadWhatsAppConfig } from '../../src/lib/attendance/whatsappSender';

const reply = (statusCode: number, body: string) => ({ statusCode, headers: { 'Content-Type': 'application/json' }, body });

export const handler = async () => {
  if (process.env.ATTENDANCE_ENABLED !== 'true') return reply(200, 'Attendance is disabled');
  try {
    const summary = await runSweep({
      pool: asPoolLike(pool), wa: loadWhatsAppConfig(), env: process.env, now: () => new Date(),
    });
    console.info(`[attendance-sweep] ${JSON.stringify(summary)}`); // counts only; no personal data
    return reply(200, JSON.stringify(summary));
  } catch (error) {
    console.error('[attendance-sweep] failed', error instanceof Error ? error.message : 'unknown');
    return reply(500, 'Sweep failed');
  }
};
