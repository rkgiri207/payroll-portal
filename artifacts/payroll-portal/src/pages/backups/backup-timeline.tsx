import { useEffect, useState } from 'react';
import { Card, CardContent } from '@/components/ui/card';
import type { Backup } from './backup-data';

/** The nightly run starts at 19:30 UTC, which is 1:00 AM in India (GitHub may start it some minutes late). */
const NIGHTLY_UTC_MINUTES = 19 * 60 + 30;
const IST_OFFSET_MS = 5.5 * 3_600_000;

/** The next nightly start strictly after `now`. */
export function nextNightly(now: Date): Date {
  const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, NIGHTLY_UTC_MINUTES));
  if (next.getTime() <= now.getTime()) next.setUTCDate(next.getUTCDate() + 1);
  return next;
}

/** "04:12:33" for a number of milliseconds, never negative. */
export function clock(ms: number): string {
  const total = Math.max(Math.floor(ms / 1000), 0);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${two(Math.floor(total / 3600))}:${two(Math.floor((total % 3600) / 60))}:${two(total % 60)}`;
}

/** The date in India of an instant, as YYYY-MM-DD. */
export const istDate = (value: Date | string): string => new Date(new Date(value).getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);

export type DayState = 'OK' | 'RUNNING' | 'FAILED' | 'NONE';
export interface TimelineDay { date: string; state: DayState; manual: boolean }

/** The last `days` days (India dates), oldest first. A day is good when any backup that day worked. */
export function timelineDays(backups: Pick<Backup, 'createdAt' | 'status' | 'kind'>[], now: Date, days = 14): TimelineDay[] {
  const today = istDate(now);
  const out: TimelineDay[] = [];
  for (let i = days - 1; i >= 0; i -= 1) {
    const date = istDate(new Date(new Date(`${today}T00:00:00Z`).getTime() - i * 86_400_000));
    const same = backups.filter(b => istDate(b.createdAt) === date);
    out.push({
      date,
      state: same.some(b => b.status === 'OK') ? 'OK' : same.some(b => b.status === 'RUNNING') ? 'RUNNING' : same.length > 0 ? 'FAILED' : 'NONE',
      manual: same.some(b => b.kind === 'manual'),
    });
  }
  return out;
}

const SHORT_MONTH = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const shortDay = (date: string) => `${Number(date.slice(8, 10))} ${SHORT_MONTH[Number(date.slice(5, 7)) - 1]}`;

const STATE_TEXT: Record<DayState, string> = { OK: 'Backed up', RUNNING: 'Running', FAILED: 'Failed', NONE: 'No backup' };
const STATE_CLASS: Record<DayState, string> = {
  OK: 'border-green-600 bg-green-600/20 text-green-700 dark:text-green-400',
  RUNNING: 'border-primary bg-primary/10 text-primary',
  FAILED: 'border-destructive bg-destructive/15 text-destructive',
  NONE: 'border-dashed text-muted-foreground',
};

/** A running clock that ticks every second while it is on screen. */
export function useNow(intervalMs = 1000): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => { const id = setInterval(() => setNow(new Date()), intervalMs); return () => clearInterval(id); }, [intervalMs]);
  return now;
}

export function Timeline({ days }: { days: TimelineDay[] }) {
  return (
    <ol className="grid grid-cols-7 gap-2 sm:grid-cols-14" data-testid="backup-timeline" aria-label="Backups over the last 14 days">
      {days.map(d => (
        <li key={d.date} className={`flex flex-col items-center gap-0.5 rounded-md border px-1 py-2 text-center text-xs ${STATE_CLASS[d.state]}`} data-state={d.state}>
          <span className="font-medium">{shortDay(d.date)}</span>
          <span>{STATE_TEXT[d.state]}</span>
          {d.manual && <span className="text-[10px] opacity-80">manual</span>}
        </li>
      ))}
    </ol>
  );
}

const istDay = (d: Date) => new Date(d.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);

export const BACKUP_STEPS = ['Starting', 'Copying the database', 'Copying uploaded files', 'Encrypting and saving'] as const;

export function NextBackup({ now, environment, running }: { now: Date; environment: 'test' | 'production'; running: { since: Date; step?: string | null } | null }) {
  const next = nextNightly(now);
  return (
    <div className="flex flex-wrap items-center justify-between gap-3" data-testid="next-backup">
      {running ? (
        <div>
          <p className="text-sm text-muted-foreground">Backup running</p>
          <p className="font-mono text-5xl font-bold tabular-nums" data-testid="backup-elapsed">{clock(now.getTime() - running.since.getTime())}</p>
          <p className="text-xs text-muted-foreground">It usually takes a few minutes. You can close this page; the backup carries on.</p>
          <ul className="mt-2 space-y-1 text-sm" data-testid="backup-steps">
            {BACKUP_STEPS.map((name, i) => {
              const at = running.step ? BACKUP_STEPS.indexOf(running.step as (typeof BACKUP_STEPS)[number]) : -1;
              const state = at < 0 ? 'later' : i < at ? 'done' : i === at ? 'now' : 'later';
              return <li key={name} data-state={state} className={state === 'done' ? 'text-green-600' : state === 'now' ? 'font-semibold' : 'text-muted-foreground'}>{state === 'done' ? '✓' : state === 'now' ? '●' : '○'} {name}</li>;
            })}
          </ul>
          <p className="mt-3 text-xs text-muted-foreground">Next nightly backup: <span className="text-sm font-semibold text-foreground">1:00 AM</span> (in {clock(next.getTime() - now.getTime())})</p>
        </div>
      ) : (
        <div>
          <p className="text-sm text-muted-foreground">{environment === 'test' ? 'Next nightly backup of the live site' : 'Next nightly backup'}</p>
          <p className="text-5xl font-bold leading-tight" data-testid="backup-time">1:00 AM<span className="ml-2 text-xl font-semibold text-muted-foreground">{istDay(next) === istDay(now) ? 'today' : 'tomorrow'}</span></p>
          <p className="text-sm text-muted-foreground">Starts in</p>
          <p className="font-mono text-2xl font-semibold tabular-nums" data-testid="backup-countdown">{clock(next.getTime() - now.getTime())}</p>
          <p className="text-xs text-muted-foreground">GitHub may start it a few minutes late.</p>
        </div>
      )}
    </div>
  );
}

export function BackupTimelineCard({ backups, environment, running }: { backups: Backup[]; environment: 'test' | 'production'; running: { since: Date; step?: string | null } | null }) {
  const now = useNow();
  return (
    <Card>
      <CardContent className="space-y-4 pt-4">
        <NextBackup now={now} environment={environment} running={running} />
        <div className="space-y-1.5">
          <p className="text-sm font-medium">Last 14 days</p>
          <Timeline days={timelineDays(backups, now)} />
        </div>
      </CardContent>
    </Card>
  );
}
