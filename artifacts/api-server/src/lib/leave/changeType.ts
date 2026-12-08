/**
 * The Director changes the leave type of a pending or approved request, for example one sent as Unpaid Leave
 * by mistake. Dates stay the same. For approved leave the old type gets its days back and the new type pays
 * what it can, with the same month-limited balance as approval.
 */
import { writeAudit } from '../attendance/auditStore';
import { withTransaction, type PoolLike, type Queryable } from '../attendance/db';
import { round2, splitPaidLop, type InsufficientBalance } from './balance';
import { REQUEST_COLUMNS, toRequest, type LeaveRequestRecord, type LeaveStatus } from './leaveRequestStore';
import { balancesFor, changeBlock, type LeaveFacts } from './recalculate';

type Request = LeaveFacts & { status: LeaveStatus; leaveTypeId: number; dayMode: string; totalDays: number; paidDays: number; lopDays: number };

export interface ChangeState { available: number; canChange: boolean; why: string | null }

/** Paid leave this person could still use for these dates, across every leave type that keeps a balance. */
export async function availablePaidLeave(q: Queryable, r: LeaveFacts): Promise<number> {
  const { rows } = await q.query<{ id: number }>('select id from leave_types where is_active and tracks_balance order by id');
  let total = 0;
  for (const type of rows) total += Math.max((await balancesFor(q, { ...r, leaveTypeId: type.id })).usable, 0);
  return round2(total);
}

/** What the card shows: the balance badge, and whether the button works. */
export async function changeState(q: Queryable, r: Request): Promise<ChangeState> {
  const available = await availablePaidLeave(q, r);
  const blocked = await changeBlock(q, r);
  if (blocked) return { available, canChange: false, why: `Cannot change the leave type: ${blocked}.` };
  // Approved leave that used paid days can always be changed, so a mistake can be undone.
  if (available <= 0 && !(r.status === 'APPROVED' && r.paidDays > 0)) {
    return { available, canChange: false, why: 'No paid leave balance, so the type cannot be changed.' };
  }
  return { available, canChange: true, why: null };
}

export interface TypeOption {
  typeId: number; name: string; tracksBalance: boolean; balance: number; paidDays: number; lopDays: number; balanceAfter: number;
  /** Why this type cannot be chosen. */
  why: string | null;
}

export async function typeOptions(q: Queryable, r: Request): Promise<TypeOption[]> {
  const { rows } = await q.query<{ id: number; name: string; tracks_balance: boolean; insufficient_balance: InsufficientBalance | null; allow_half_day: boolean | null }>(
    `select t.id, t.name, t.tracks_balance, p.insufficient_balance, p.allow_half_day
       from leave_types t left join leave_policies p on p.leave_type_id = t.id and p.academic_year_id = $2
      where t.is_active and t.id <> $1 order by t.sort_order, t.id`,
    [r.leaveTypeId, r.academicYearId],
  );
  const out: TypeOption[] = [];
  for (const t of rows) {
    const balance = t.tracks_balance ? (await balancesFor(q, { ...r, leaveTypeId: t.id })).usable : 0;
    const split = splitPaidLop({ requestedDays: r.totalDays, balance, tracksBalance: t.tracks_balance, insufficientBalance: t.insufficient_balance ?? 'LOP' });
    const paidDays = split.ok ? split.paidDays : 0;
    const why = r.dayMode !== 'FULL' && t.allow_half_day === false ? `Half-days are not allowed for ${t.name}.`
      : split.ok ? null : `Not enough ${t.name} balance, and its policy does not allow going beyond it.`;
    out.push({
      typeId: t.id, name: t.name, tracksBalance: t.tracks_balance, balance: round2(balance),
      paidDays, lopDays: split.ok ? split.lopDays : r.totalDays, balanceAfter: round2(balance - paidDays), why,
    });
  }
  return out;
}

export interface TypeChange { from: string; to: string; at: string; reason: string; /** Paid days were used automatically on approval. */ auto: boolean }

/** The latest change of type for each of these requests, by the Director or on approval, from the audit log. */
export async function latestTypeChanges(q: Queryable, ids: string[]): Promise<Map<string, TypeChange>> {
  if (ids.length === 0) return new Map();
  const { rows } = await q.query<{ entity_id: string; action: string; at: string; from_type: string; to_type: string; reason: string | null }>(
    `select distinct on (entity_id) entity_id, action, to_char(at at time zone 'Asia/Kolkata', 'YYYY-MM-DD') as at,
            old_value ->> 'type' as from_type, new_value ->> 'type' as to_type, reason
       from attendance_audit_log
      where entity_type = 'leave_request' and action in ('LEAVE_TYPE_CHANGED', 'LEAVE_PAID_DAYS_USED') and entity_id = any($1::text[])
      order by entity_id, id desc`,
    [ids],
  );
  return new Map(rows.map(r => [r.entity_id, { from: r.from_type, to: r.to_type, at: r.at, reason: r.reason ?? '', auto: r.action === 'LEAVE_PAID_DAYS_USED' }]));
}

export type ChangeOutcome =
  | { ok: true; fromName: string; toName: string; status: LeaveStatus; paidDays: number; lopDays: number; changeNumber: number }
  | { ok: false; code: 'NOT_FOUND' | 'INVALID_INPUT' | 'NOT_POSSIBLE' | 'NEEDS_UPDATE'; message: string };

const NEEDS_UPDATE = 'The database update for changing the leave type (migration 24) has not been run yet.';

export async function changeLeaveType(
  pool: PoolLike, input: { requestId: string; leaveTypeId: number; reason: unknown; userId: number },
): Promise<ChangeOutcome> {
  const reason = typeof input.reason === 'string' ? input.reason.trim().replace(/\s+/g, ' ') : '';
  if (reason === '') return { ok: false, code: 'INVALID_INPUT', message: 'Please give a reason for the change.' };
  if (reason.length > 500) return { ok: false, code: 'INVALID_INPUT', message: 'The reason must be at most 500 characters.' };
  try {
    return await withTransaction<ChangeOutcome>(pool, async q => {
      const { rows } = await q.query<Parameters<typeof toRequest>[0]>(`select ${REQUEST_COLUMNS} from leave_requests where id = $1 for update`, [input.requestId]);
      if (!rows[0]) return { ok: false, code: 'NOT_FOUND', message: 'Leave request not found' };
      const request: LeaveRequestRecord = toRequest(rows[0]);
      const no = (message: string): ChangeOutcome => ({ ok: false, code: 'NOT_POSSIBLE', message });
      if (request.status !== 'PENDING' && request.status !== 'APPROVED') return no('Only pending or approved leave can be changed.');

      // The same locks approval takes, in a fixed order, so the days cannot be spent twice.
      for (const typeId of [request.leaveTypeId, input.leaveTypeId].sort((a, b) => a - b)) {
        await q.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [`leave-balance:${request.employeeId}:${typeId}:${request.academicYearId}`]);
      }
      const state = await changeState(q, request);
      if (!state.canChange) return no(state.why!);
      const option = (await typeOptions(q, request)).find(o => o.typeId === input.leaveTypeId);
      if (!option) return no('Choose a different leave type.');
      if (option.why) return no(option.why);
      const old = await q.query<{ name: string }>('select name from leave_types where id = $1', [request.leaveTypeId]);
      const fromName = old.rows[0]?.name ?? 'Leave';

      // The database accepts a ledger entry only for the request's current type, so the old type gets its days
      // back before the change, and the new type pays after it.
      const note = `Leave type changed from ${fromName} to ${option.name}: ${reason}`;
      const post = (typeId: number, entry: 'REVERSAL' | 'DEDUCTION', amount: number) => q.query(
        `insert into leave_ledger (employee_id, leave_type_id, academic_year_id, entry_type, amount, effective_date, request_id, reason, created_by)
         values ($1, $2, $3, $4, $5, $6::date, $7, $8, $9)`,
        [request.employeeId, typeId, request.academicYearId, entry, amount, request.startDate, request.id, note, input.userId],
      );
      if (request.status === 'APPROVED') {
        const used = await q.query<{ amount: number }>(
          `select coalesce(sum(-amount), 0)::float8 as amount from leave_ledger
            where request_id = $1 and leave_type_id = $2 and entry_type in ('DEDUCTION', 'REVERSAL')`,
          [request.id, request.leaveTypeId],
        );
        if ((used.rows[0]?.amount ?? 0) > 0) await post(request.leaveTypeId, 'REVERSAL', used.rows[0]!.amount);
      }

      await q.query(`select set_config('leave.change_type', 'on', true)`);
      await q.query('update leave_requests set leave_type_id = $2, paid_days = $3, lop_days = $4 where id = $1',
        [request.id, option.typeId, option.paidDays, option.lopDays]);
      await q.query(`select set_config('leave.change_type', 'off', true)`);
      if (request.status === 'APPROVED' && option.paidDays > 0) await post(option.typeId, 'DEDUCTION', -option.paidDays);

      await writeAudit(q, {
        actorType: 'USER', actorUserId: input.userId, action: 'LEAVE_TYPE_CHANGED', entityType: 'leave_request', entityId: request.id,
        oldValue: { type: fromName, paid: request.paidDays, lop: request.lopDays },
        newValue: { type: option.name, paid: option.paidDays, lop: option.lopDays }, reason,
      });
      const count = await q.query<{ n: number }>(
        `select count(*)::int as n from attendance_audit_log where entity_type = 'leave_request' and entity_id = $1 and action = 'LEAVE_TYPE_CHANGED'`,
        [request.id],
      );
      return { ok: true, fromName, toName: option.name, status: request.status, paidDays: option.paidDays, lopDays: option.lopDays, changeNumber: count.rows[0]?.n ?? 1 };
    });
  } catch (error) {
    // Before migration 24 the database keeps the leave type locked.
    const message = String((error as Error).message);
    if (message.includes('leave request details cannot be edited') || (error as { code?: string }).code === '23505') {
      return { ok: false, code: 'NEEDS_UPDATE', message: NEEDS_UPDATE };
    }
    throw error;
  }
}
