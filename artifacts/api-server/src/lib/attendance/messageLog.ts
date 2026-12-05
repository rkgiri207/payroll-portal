import type { Queryable } from './db';

/**
 * The message log: every WhatsApp message people sent to the system, and what we replied.
 * It only reads tables that already exist. The text people type is never stored (only the command
 * we understood), so the log shows the command, not their words.
 */

export type ReplyState = 'REPLIED' | 'PENDING' | 'FAILED' | 'NO_REPLY' | 'NOT_NEEDED' | 'ERROR';

export interface LoggedReply {
  id: string; kind: string; status: string; text: string | null; lastError: string | null; attempts: number;
  createdAt: Date; sentAt: Date | null; deliveredAt: Date | null;
}

export interface LoggedMessage {
  id: string; receivedAt: Date; employeeId: number | null; employeeName: string | null; fromMasked: string | null;
  command: string | null; outcome: string; detail: string | null; state: ReplyState; replies: LoggedReply[];
}

export interface MessageFilter { from: string; to: string; employeeId: number | null; command: string | null; problemsOnly: boolean; limit: number }

const COMMANDS = ['IN', 'OUT', 'HELP', 'LEAVE', 'PERMISSION', 'BALANCE'];
const IGNORED = new Set(['IGNORED_UNREGISTERED', 'IGNORED_GROUP', 'IGNORED_NOT_COMMAND', 'IGNORED_NOT_TEXT']);
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const LINK_WINDOW_MS = 5 * 60 * 1000;
export const MAX_ROWS = 500;

/** Where a message stands: did it need a reply, and did one arrive? */
export function replyState(outcome: string, replies: { status: string }[]): ReplyState {
  if (outcome === 'ERROR') return replies.some(r => ['SENT', 'DELIVERED', 'READ'].includes(r.status)) ? 'REPLIED' : 'ERROR';
  if (IGNORED.has(outcome)) return 'NOT_NEEDED';
  if (replies.length === 0) return outcome === 'REPLIED' ? 'NO_REPLY' : 'NOT_NEEDED';
  if (replies.some(r => ['SENT', 'DELIVERED', 'READ'].includes(r.status))) return 'REPLIED';
  if (replies.every(r => r.status === 'FAILED' || r.status === 'CANCELLED')) return 'FAILED';
  if (replies.some(r => r.status === 'QUEUED' || r.status === 'SENDING')) return 'PENDING';
  return 'REPLIED'; // STUBBED (test mode): treated as handled
}

export const isProblem = (s: ReplyState): boolean => s === 'FAILED' || s === 'NO_REPLY' || s === 'ERROR';

/** Which of an employee's outgoing messages answer this incoming message: the ones queued for it by name, and the one-time link sent just after an IN or OUT. */
export function matchReplies(messageId: string, receivedAt: Date, employeeId: number | null, command: string | null, outbox: (LoggedReply & { key: string; employeeId: number | null })[]): LoggedReply[] {
  const wamid = messageId.replace(/^msg:/, '');
  return outbox
    .filter(o => o.key.startsWith(`reply:${wamid}:`)
      || ((command === 'IN' || command === 'OUT') && o.kind === 'LINK' && employeeId !== null && o.employeeId === employeeId
        && o.createdAt.getTime() >= receivedAt.getTime() - 1000 && o.createdAt.getTime() <= receivedAt.getTime() + LINK_WINDOW_MS))
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
    .map(({ key: _key, employeeId: _employee, ...reply }) => reply);
}

export function parseFilter(query: Record<string, unknown>, today: string): { ok: true; value: MessageFilter } | { ok: false; error: string } {
  const text = (k: string) => (typeof query[k] === 'string' ? (query[k] as string).trim() : '');
  const from = text('from') || today;
  const to = text('to') || today;
  if (!DAY.test(from) || !DAY.test(to)) return { ok: false, error: 'Choose valid dates' };
  if (from > to) return { ok: false, error: 'The start date is after the end date' };
  const days = (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000;
  if (days > 92) return { ok: false, error: 'Choose a period of up to 3 months' };
  const emp = text('employeeId');
  let employeeId: number | null = null;
  if (emp) { employeeId = Number(emp); if (!Number.isInteger(employeeId) || employeeId <= 0) return { ok: false, error: 'Choose an employee from the list' }; }
  const command = text('command').toUpperCase() || null;
  if (command !== null && !COMMANDS.includes(command)) return { ok: false, error: 'Choose a command from the list' };
  const limit = Math.min(MAX_ROWS, Math.max(1, Number(text('limit')) || 200));
  return { ok: true, value: { from, to, employeeId, command, problemsOnly: text('problemsOnly') === 'true', limit } };
}

/** The newest messages in the period, each with the replies that answered it. */
export async function listMessages(q: Queryable, f: MessageFilter): Promise<{ rows: LoggedMessage[]; limited: boolean }> {
  const found = await q.query<{
    event_key: string; received_at: Date; from_masked: string | null; command: string | null; employee_id: number | null;
    outcome: string; detail: string | null; employee_name: string | null;
  }>(
    `select w.event_key, w.received_at, w.from_masked, w.command, w.employee_id, w.outcome, w.detail, e.employee_name
       from whatsapp_webhook_events w left join employees e on e.id = w.employee_id
      where w.kind = 'MESSAGE'
        and (w.received_at at time zone 'Asia/Kolkata')::date between $1::date and $2::date
        and ($3::int is null or w.employee_id = $3)
        and ($4::text is null or w.command = $4)
      order by w.received_at desc limit $5`,
    [f.from, f.to, f.employeeId, f.command, f.limit + 1]);
  const limited = found.rows.length > f.limit;
  const messages = found.rows.slice(0, f.limit);

  const ids = [...new Set(messages.map(m => m.employee_id).filter((n): n is number => n !== null))];
  const oldest = messages.length ? messages[messages.length - 1]!.received_at : null;
  let outbox: (LoggedReply & { key: string; employeeId: number | null })[] = [];
  if (ids.length > 0 && oldest) {
    const o = await q.query<{
      id: string; kind: string; status: string; payload: { body?: unknown } | null; last_error: string | null; attempts: number;
      created_at: Date; sent_at: Date | null; delivered_at: Date | null; idempotency_key: string; employee_id: number | null;
    }>(
      `select id, kind, status, payload, last_error, attempts, created_at, sent_at, delivered_at, idempotency_key, employee_id
         from notification_outbox where recipient_type = 'EMPLOYEE' and employee_id = any($1::int[]) and created_at >= $2::timestamptz - interval '1 minute'
        order by created_at`, [ids, oldest]);
    outbox = o.rows.map(r => ({
      id: r.id, kind: r.kind, status: r.status, lastError: r.last_error, attempts: r.attempts, createdAt: r.created_at, sentAt: r.sent_at, deliveredAt: r.delivered_at,
      // A link message holds a one-time address: never shown here.
      text: r.kind !== 'LINK' && typeof r.payload?.body === 'string' ? r.payload.body.slice(0, 600) : null,
      key: r.idempotency_key, employeeId: r.employee_id,
    }));
  }

  const rows = messages.map((m): LoggedMessage => {
    const replies = matchReplies(m.event_key, m.received_at, m.employee_id, m.command, outbox);
    return {
      id: m.event_key, receivedAt: m.received_at, employeeId: m.employee_id, employeeName: m.employee_name, fromMasked: m.from_masked,
      command: m.command, outcome: m.outcome, detail: m.detail, state: replyState(m.outcome, replies), replies,
    };
  });
  return { rows: f.problemsOnly ? rows.filter(r => isProblem(r.state)) : rows, limited };
}
