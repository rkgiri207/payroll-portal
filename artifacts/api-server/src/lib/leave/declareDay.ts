import { writeAudit } from '../attendance/auditStore';
import { withTransaction, type PoolLike, type Queryable } from '../attendance/db';
import { enqueueMessage } from '../attendance/outboxStore';
import { processOutbox } from '../attendance/outboxWorker';
import { loadSettings } from '../attendance/settings';
import type { WhatsAppConfig } from '../attendance/whatsappSender';

/**
 * Declaring a sudden holiday or a compensatory working day. The entry is saved already CONFIRMED, so it counts
 * for attendance and payroll at once, and staff can be told by an approved WhatsApp template.
 */

export type DeclareKind = 'HOLIDAY' | 'SPECIAL_WORKING_DAY';
export interface Declaration { kind: DeclareKind; date: string }
export interface DeclareInput {
  items: Declaration[];
  /** null = every campus. */
  campusId: number | null;
  reason: string;
  notify: boolean;
  today: string;
  userId: number | null;
  via: 'PORTAL' | 'WHATSAPP';
}
export type DeclareResult = { ok: true; notified: number } | { ok: false; error: string };

/** The exact texts to submit to Meta (category: Utility, language: English). */
export const DAY_TEMPLATES: Record<DeclareKind, { name: string; body: string }> = {
  HOLIDAY: {
    name: 'holiday_notice',
    body: 'Dear {{1}}, please note that {{2}} is declared a holiday for {{3}}. Reason: {{4}}. Kindly stay safe.',
  },
  SPECIAL_WORKING_DAY: {
    name: 'working_day_notice',
    body: 'Dear {{1}}, please note that {{2}} will be a working day for {{3}}. Reason: {{4}}. Kindly attend and check in as usual.',
  },
};

const dayFormat = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', weekday: 'short', day: '2-digit', month: 'short', year: 'numeric' });
/** 'Tue, 08 Dec 2026' for '2026-12-08'. */
export const dayText = (date: string): string => dayFormat.format(new Date(`${date}T00:00:00Z`));

/** Meta refuses newlines, tabs and long runs of spaces inside a variable. */
const param = (value: string): string => value.replace(/\s+/g, ' ').trim() || '-';

export const kindText = (kind: DeclareKind): string => (kind === 'HOLIDAY' ? 'holiday' : 'working day');

export async function listActiveCampuses(q: Queryable): Promise<{ id: number; name: string }[]> {
  const { rows } = await q.query<{ id: number; name: string }>('select id, name from campuses where is_active order by id');
  return rows;
}

/** Active staff with a registered WhatsApp number; for one campus, those assigned to it on that date. */
export async function noticeRecipients(q: Queryable, campusId: number | null, date: string): Promise<{ id: number; name: string; whatsapp: string }[]> {
  const { rows } = await q.query<{ id: number; employee_name: string; whatsapp_e164: string }>(
    `select e.id, e.employee_name, ae.whatsapp_e164
       from attendance_employees ae join employees e on e.id = ae.employee_id
      where e.status = 'ACTIVE' and ae.whatsapp_e164 is not null
        and ($1::int is null or exists (
              select 1 from employee_campus_assignments a
               where a.employee_id = e.id and a.campus_id = $1::int
                 and a.start_date <= $2::date and (a.end_date is null or a.end_date >= $2::date)))
      order by e.id`,
    [campusId, date],
  );
  return rows.map(r => ({ id: r.id, name: r.employee_name, whatsapp: r.whatsapp_e164 }));
}

/** Save every declared day, or none of them. Past dates are saved but nobody is messaged about them. */
export async function declareDays(pool: PoolLike, input: DeclareInput): Promise<DeclareResult> {
  const reason = input.reason.replace(/\s+/g, ' ').trim();
  if (!reason) return { ok: false, error: 'Give a reason.' };
  if (reason.length > 100) return { ok: false, error: 'Keep the reason within 100 characters.' };
  if (input.items.length === 0) return { ok: false, error: 'Choose a date.' };
  if (new Set(input.items.map(i => i.date)).size !== input.items.length) return { ok: false, error: 'The holiday and the working day must be different dates.' };

  const settings = await loadSettings(pool);
  const campuses = await listActiveCampuses(pool);
  const campus = input.campusId === null ? null : campuses.find(c => c.id === input.campusId);
  if (input.campusId !== null && !campus) return { ok: false, error: 'That campus was not found.' };
  const campusLabel = campus ? campus.name : 'all campuses';

  const years: number[] = [];
  for (const item of input.items) {
    const year = await pool.query<{ id: number }>('select id from academic_years where $1::date between start_date and end_date', [item.date]);
    if (!year.rows[0]) return { ok: false, error: `${dayText(item.date)} is not inside any academic year.` };
    years.push(year.rows[0].id);

    const existing = await pool.query<{ kind: string; campus_id: number | null }>(
      `select kind, campus_id from holidays
        where status = 'CONFIRMED' and kind in ('HOLIDAY', 'SPECIAL_WORKING_DAY') and $1::date between start_date and end_date
          and (campus_id is null or $2::int is null or campus_id = $2::int)`,
      [item.date, input.campusId],
    );
    if (existing.rows.some(r => r.kind === item.kind && (r.campus_id === null || r.campus_id === input.campusId))) {
      return { ok: false, error: `${dayText(item.date)} is already a declared ${kindText(item.kind)}.` };
    }
    // A working day overrides a holiday, so a holiday saved on top of one would silently do nothing.
    if (item.kind === 'HOLIDAY' && existing.rows.some(r => r.kind === 'SPECIAL_WORKING_DAY')) {
      return { ok: false, error: `${dayText(item.date)} is declared a working day. Remove that entry in the Calendar first.` };
    }
  }

  let notified = 0;
  try {
    await withTransaction(pool, async q => {
      for (const [index, item] of input.items.entries()) {
        const { rows } = await q.query<{ id: number }>(
          `insert into holidays (academic_year_id, campus_id, name, kind, start_date, end_date, status, source, confirmed_by, confirmed_at, created_by)
           values ($1, $2, $3, $4, $5::date, $5::date, 'CONFIRMED', $6, $7, now(), $7) returning id`,
          [years[index], input.campusId, reason, item.kind, item.date, input.via === 'WHATSAPP' ? 'Declared on WhatsApp' : 'Declared in the portal', input.userId],
        );
        const id = rows[0]!.id;
        await writeAudit(q, {
          actorType: input.via === 'WHATSAPP' ? 'WEBHOOK' : 'USER', actorUserId: input.userId, action: 'DAY_DECLARED',
          entityType: 'holiday', entityId: String(id), newValue: { kind: item.kind, date: item.date, campusId: input.campusId, reason, notify: input.notify },
        });
        if (!input.notify || item.date < input.today) continue;
        for (const person of await noticeRecipients(q, input.campusId, item.date)) {
          const queued = await enqueueMessage(q, {
            recipientType: 'EMPLOYEE', recipientE164: person.whatsapp, employeeId: person.id, kind: 'DAY_NOTICE',
            deliveryMode: 'TEMPLATE', templateName: DAY_TEMPLATES[item.kind].name, templateLanguage: settings.templateLanguage,
            payload: { params: [person.name, dayText(item.date), campusLabel, reason].map(param) },
            idempotencyKey: `day-notice:${id}:${person.id}`,
          });
          if (queued) notified += 1;
        }
      }
    });
  } catch (error) {
    if ((error as { code?: string }).code === '23505') return { ok: false, error: 'That entry is already in the Calendar. Check it there.' };
    throw error;
  }
  return { ok: true, notified };
}

/** Send what is queued, a few batches at once, time-boxed. The 5-minute sweep sends whatever is left. */
export async function sendQueuedNotices(pool: PoolLike, wa: WhatsAppConfig, timeoutMs = 6_000): Promise<void> {
  const until = Date.now() + timeoutMs;
  let timer: NodeJS.Timeout | undefined;
  const rounds = async () => {
    for (let i = 0; i < 4 && Date.now() < until; i += 1) await processOutbox(pool, wa, { limit: 50 });
  };
  try {
    await Promise.race([rounds(), new Promise<void>(resolve => { timer = setTimeout(resolve, timeoutMs); })]);
  } catch {
    // Still queued; the sweep retries.
  } finally {
    clearTimeout(timer);
  }
}
