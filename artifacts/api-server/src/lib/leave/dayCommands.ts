import type { PoolLike, Queryable } from '../attendance/db';
import type { InboundMessage } from '../attendance/inbound';
import { loadSettings } from '../attendance/settings';
import { addDays, istParts } from '../attendance/time';
import { dayText, declareDays, kindText, listActiveCampuses, noticeRecipients, type DeclareKind } from './declareDay';
import { queueDirectorReply } from './leaveNotifications';

/**
 * The Director declaring a day from the phone: "HOLIDAY TODAY Cyclone" or "WORKING 09/01 Compensation".
 * Nothing is saved until the confirmation is answered. Only the Director's saved number is listened to;
 * anyone else falls through to the ordinary handling.
 */

const CONFIRM_MINUTES = 10;
export const DAY_USAGE = 'To declare a day, send for example:\nHOLIDAY TODAY Cyclone\nHOLIDAY TOMORROW Heavy rain\nWORKING 09/01 Cyclone compensation';

export type ParsedDay = { ok: true; kind: DeclareKind; date: string; reason: string } | { ok: false; error: string };

/** A date typed as TODAY, TOMORROW, dd/mm or dd/mm/yyyy. Without a year it is the next such date (or one in the last 30 days). */
export function parseDayWord(word: string, today: string): string | null {
  const upper = word.toUpperCase();
  if (upper === 'TODAY') return today;
  if (upper === 'TOMORROW') return addDays(today, 1);
  const m = /^(\d{1,2})[/\-.](\d{1,2})(?:[/\-.](\d{2}|\d{4}))?$/.exec(word);
  if (!m) return null;
  const build = (year: number): string | null => {
    const date = new Date(Date.UTC(year, Number(m[2]) - 1, Number(m[1])));
    return date.getUTCMonth() === Number(m[2]) - 1 && date.getUTCDate() === Number(m[1]) ? date.toISOString().slice(0, 10) : null;
  };
  if (m[3]) return build(m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]));
  const year = Number(today.slice(0, 4));
  const thisYear = build(year);
  if (thisYear && thisYear >= addDays(today, -30)) return thisYear;
  return build(year + 1);
}

export function parseDayCommand(text: string, today: string): ParsedDay {
  const [command = '', word = '', ...rest] = text.trim().split(/\s+/);
  const kind: DeclareKind = command.toUpperCase() === 'HOLIDAY' ? 'HOLIDAY' : 'SPECIAL_WORKING_DAY';
  const date = parseDayWord(word, today);
  const reason = rest.join(' ');
  if (!date) return { ok: false, error: `I could not read the date.\n\n${DAY_USAGE}` };
  if (!reason) return { ok: false, error: `Please add a reason.\n\n${DAY_USAGE}` };
  if (reason.length > 100) return { ok: false, error: 'Keep the reason within 100 characters.' };
  return { ok: true, kind, date, reason };
}

interface Pending { id: string; kind: DeclareKind; date: string; reason: string; campusId: number | null }

async function openPending(q: Queryable): Promise<Pending | null> {
  const { rows } = await q.query<{ id: string; kind: DeclareKind; day: string; reason: string; campus_id: number | null }>(
    `select id, kind, to_char(day, 'YYYY-MM-DD') as day, reason, campus_id from director_day_command
      where consumed_at is null and expires_at > now() order by created_at desc limit 1`,
  );
  const r = rows[0];
  return r ? { id: r.id, kind: r.kind, date: r.day, reason: r.reason, campusId: r.campus_id } : null;
}

async function prompt(pool: PoolLike, p: Omit<Pending, 'id'>, today: string): Promise<string> {
  const campuses = await listActiveCampuses(pool);
  const campus = campuses.find(c => c.id === p.campusId);
  const lines = [
    `Declare a ${kindText(p.kind).toUpperCase()}?`,
    `Date: ${dayText(p.date)}`,
    `Campus: ${campus ? campus.name : 'All campuses'}`,
    `Reason: ${p.reason}`,
    '',
  ];
  if (p.date < today) lines.push('This date has passed, so staff are not messaged.', 'YES = save');
  else lines.push(`YES = save and notify ${(await noticeRecipients(pool, p.campusId, p.date)).length} staff`, 'SAVE = save only');
  if (!campus && campuses.length > 1) lines.push(...campuses.slice(0, 9).map((c, i) => `${i + 1} = ${c.name} only`));
  lines.push('NO = cancel');
  return lines.join('\n');
}

/** Returns null when the message is not about declaring a day, so the normal handling carries on. */
export async function handleDayCommand(pool: PoolLike, message: InboundMessage, now: Date): Promise<'REPLIED' | null> {
  if (message.type !== 'text') return null;
  const text = (message.text ?? '').trim();
  const starting = /^(holiday|working)\b/i.test(text);
  const answer = /^(yes|save|no|[1-9])$/i.test(text) ? text.toUpperCase() : null;
  if (!starting && !answer) return null;

  const settings = await loadSettings(pool);
  if (!settings.directorWhatsapp || message.from !== settings.directorWhatsapp) return null;
  const today = istParts(now).workDate;
  const reply = (body: string) => queueDirectorReply(pool, settings, body, `day:${message.id}`);

  if (starting) {
    const parsed = parseDayCommand(text, today);
    if (!parsed.ok) { await reply(parsed.error); return 'REPLIED'; }
    await pool.query('update director_day_command set consumed_at = now() where consumed_at is null');
    await pool.query(
      `insert into director_day_command (kind, day, reason, expires_at)
       values ($1, $2::date, $3, now() + make_interval(mins => $4::int))`,
      [parsed.kind, parsed.date, parsed.reason, CONFIRM_MINUTES],
    );
    await reply(await prompt(pool, { ...parsed, campusId: null }, today));
    return 'REPLIED';
  }

  const pending = await openPending(pool);
  if (!pending) return null;

  if (/^[1-9]$/.test(answer!)) {
    const campus = (await listActiveCampuses(pool))[Number(answer) - 1];
    if (!campus) { await reply('There is no campus with that number. Reply YES, SAVE or NO.'); return 'REPLIED'; }
    await pool.query(
      'update director_day_command set campus_id = $2, expires_at = now() + make_interval(mins => $3::int) where id = $1',
      [pending.id, campus.id, CONFIRM_MINUTES],
    );
    await reply(await prompt(pool, { ...pending, campusId: campus.id }, today));
    return 'REPLIED';
  }

  // Claim the confirmation first, so a second YES can never declare twice.
  const claimed = await pool.query<{ id: string }>('update director_day_command set consumed_at = now() where id = $1 and consumed_at is null returning id', [pending.id]);
  if (!claimed.rows[0]) return 'REPLIED';
  if (answer === 'NO') { await reply('Nothing was saved.'); return 'REPLIED'; }

  const result = await declareDays(pool, {
    items: [{ kind: pending.kind, date: pending.date }], campusId: pending.campusId, reason: pending.reason,
    notify: answer === 'YES', today, userId: null, via: 'WHATSAPP',
  });
  if (!result.ok) { await reply(`Nothing was saved. ${result.error}`); return 'REPLIED'; }
  const told = result.notified > 0 ? ` ${result.notified} staff are being messaged.` : ' Staff were not messaged.';
  const next = pending.kind === 'HOLIDAY' ? `\n\nTo compensate, send for example:\nWORKING 09/01 ${pending.reason} compensation` : '';
  await reply(`Saved: ${kindText(pending.kind)} on ${dayText(pending.date)}.${told}${next}`);
  return 'REPLIED';
}
