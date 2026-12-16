import { writeAudit } from '../attendance/auditStore';
import { withTransaction, type PoolLike, type Queryable } from '../attendance/db';
import { recheckCheckIn } from '../attendance/permissionLate';
import { autoPaidChoice, paidCandidates } from './autoPaid';
import { splitPaidLop, type InsufficientBalance } from './balance';
import { balancesFor } from './recalculate';
import { niceDay } from './leaveEvaluate';
import { REQUEST_COLUMNS, toRequest, type LeaveRequestRecord } from './leaveRequestStore';

/**
 * The Director's decision on a leave request, and what follows from it.
 *
 *  - Approve: the paid days are deducted from the balance of THAT academic year, in the leave
 *    ledger, in the same transaction as the approval. The paid / without-pay split is fixed now,
 *    from the balance at this moment. Days beyond the balance are recorded as loss of pay only.
 *    Unpaid Leave uses available paid leave first and is then saved under that paid type.
 *  - Reject: no balance is touched and the campus places are released.
 *  - Cancel: an employee may cancel their own pending request. Only the Director or an admin may
 *    cancel an approved one, which posts an auditable reversal of the deduction.
 *
 * Who is allowed to decide is checked by the caller (web: the Director's login; WhatsApp: the
 * Director's saved number) and checked again by the database for web decisions.
 */

export type DecidedVia = 'WEB' | 'WHATSAPP';

export type DecisionResult =
  | { status: 'DONE'; request: LeaveRequestRecord }
  | { status: 'NOT_FOUND' }
  /** Someone already decided it. Returned so a repeated tap can say so instead of failing. */
  | { status: 'ALREADY'; request: LeaveRequestRecord }
  | { status: 'REFUSED'; code: 'INSUFFICIENT_BALANCE' | 'NOT_ALLOWED' | 'INVALID_INPUT'; message: string };

const refused = (code: Extract<DecisionResult, { status: 'REFUSED' }>['code'], message: string): DecisionResult => ({ status: 'REFUSED', code, message });

async function lockRequest(q: Queryable, id: string): Promise<LeaveRequestRecord | null> {
  const { rows } = await q.query<Parameters<typeof toRequest>[0]>(`select ${REQUEST_COLUMNS} from leave_requests where id = $1 for update`, [id]);
  return rows[0] ? toRequest(rows[0]) : null;
}

/** Serialise everything that changes one employee's balance for one leave type and academic year. */
async function lockBalance(q: Queryable, r: LeaveRequestRecord): Promise<void> {
  await q.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [`leave-balance:${r.employeeId}:${r.leaveTypeId}:${r.academicYearId}`]);
}

async function typeAndRule(q: Queryable, r: LeaveRequestRecord): Promise<{ name: string; isPaid: boolean; tracksBalance: boolean; rule: InsufficientBalance }> {
  const { rows } = await q.query<{ name: string; is_paid: boolean; tracks_balance: boolean; insufficient_balance: InsufficientBalance | null }>(
    `select t.name, t.is_paid, t.tracks_balance, p.insufficient_balance
       from leave_types t left join leave_policies p on p.leave_type_id = t.id and p.academic_year_id = $2
      where t.id = $1`,
    [r.leaveTypeId, r.academicYearId],
  );
  const row = rows[0];
  return { name: row?.name ?? 'Leave', isPaid: row?.is_paid ?? true, tracksBalance: row?.tracks_balance ?? true, rule: row?.insufficient_balance ?? 'LOP' };
}

export type Split =
  | {
    ok: true; paidDays: number; lopDays: number; balance: number; usable: number;
    /** Unpaid Leave only: the paid type that will take this request on approval. */
    paidFrom?: { typeId: number; name: string };
  }
  | { ok: false; balance: number; message: string };

const isUnpaid = (type: { isPaid: boolean; tracksBalance: boolean }) => !type.isPaid && !type.tracksBalance;

/** What approving would do right now, for the screen the Director sees before deciding. */
export async function suggestedSplit(q: Queryable, r: LeaveRequestRecord): Promise<Split> {
  const [{ balance, usable }, type] = await Promise.all([balancesFor(q, r), typeAndRule(q, r)]);
  if (isUnpaid(type)) {
    const paid = await autoPaidChoice(q, r);
    if (paid) return { ok: true, paidDays: paid.paidDays, lopDays: paid.lopDays, balance: paid.balance, usable: paid.usable, paidFrom: { typeId: paid.typeId, name: paid.name } };
  }
  // Only what was credited by the leave's month counts, so a later month's credit never pays for it.
  const split = splitPaidLop({ requestedDays: r.totalDays, balance: usable, tracksBalance: type.tracksBalance, insufficientBalance: type.rule });
  return split.ok
    ? { ok: true, paidDays: split.paidDays, lopDays: split.lopDays, balance, usable }
    : { ok: false, balance, message: `Only ${split.availableDays} day${split.availableDays === 1 ? '' : 's'} of ${type.name} ${split.availableDays === 1 ? 'is' : 'are'} left, and the policy does not allow going beyond the balance.` };
}

/** Lock every balance this approval could draw on, in a fixed order, so days cannot be spent twice. */
async function lockForApproval(q: Queryable, r: LeaveRequestRecord): Promise<void> {
  const ids = [r.leaveTypeId];
  if (isUnpaid(await typeAndRule(q, r))) ids.push(...(await paidCandidates(q, r.academicYearId)).map(c => c.id));
  for (const leaveTypeId of ids.sort((a, b) => a - b)) await lockBalance(q, { ...r, leaveTypeId });
}

export async function approveLeave(
  pool: PoolLike, input: { requestId: string; via: DecidedVia; userId: number | null },
): Promise<DecisionResult> {
  try {
    return await withTransaction<DecisionResult>(pool, async q => {
      const request = await lockRequest(q, input.requestId);
      if (!request) return { status: 'NOT_FOUND' };
      if (request.status !== 'PENDING') return { status: 'ALREADY', request };

      await lockForApproval(q, request);
      const split = await suggestedSplit(q, request);
      if (!split.ok) return refused('INSUFFICIENT_BALANCE', split.message);
      const leaveTypeId = split.paidFrom?.typeId ?? request.leaveTypeId;

      // The type changes while the request is still pending, so the deduction below matches it.
      if (split.paidFrom) {
        const from = (await typeAndRule(q, request)).name;
        await q.query(`select set_config('leave.change_type', 'on', true)`);
        await q.query('update leave_requests set leave_type_id = $2, paid_days = $3, lop_days = $4 where id = $1',
          [request.id, leaveTypeId, split.paidDays, split.lopDays]);
        await q.query(`select set_config('leave.change_type', 'off', true)`);
        await writeAudit(q, {
          actorType: input.userId === null ? 'WEBHOOK' : 'USER', actorUserId: input.userId,
          action: 'LEAVE_PAID_DAYS_USED', entityType: 'leave_request', entityId: request.id,
          oldValue: { type: from }, newValue: { type: split.paidFrom.name, paid: split.paidDays, lop: split.lopDays },
        });
      }

      await q.query(
        `update leave_requests
            set status = 'APPROVED', decided_via = $2, decided_by_user_id = $3, decided_at = now(), paid_days = $4, lop_days = $5
          where id = $1`,
        [request.id, input.via, input.userId, split.paidDays, split.lopDays],
      );
      if (split.paidDays > 0) {
        await q.query(
          `insert into leave_ledger (employee_id, leave_type_id, academic_year_id, entry_type, amount, effective_date, request_id, created_by)
           values ($1, $2, $3, 'DEDUCTION', $4, $5::date, $6, $7)`,
          [request.employeeId, leaveTypeId, request.academicYearId, -split.paidDays, request.startDate, request.id, input.userId],
        );
      }
      // Approved morning half-day leave moves the day's start to the afternoon: work today's check-in out again.
      if (request.dayMode === 'FIRST_HALF') await recheckCheckIn(q, request.employeeId, request.startDate, request.id, 'Leave');
      const done = await lockRequest(q, request.id);
      return { status: 'DONE', request: done! };
    });
  } catch (error) {
    // Before migration 24 the database keeps the leave type locked.
    if (String((error as Error).message).includes('leave request details cannot be edited')) {
      return refused('NOT_ALLOWED', 'The database update for using paid leave (migration 24) has not been run yet.');
    }
    throw error;
  }
}

export async function rejectLeave(
  pool: PoolLike, input: { requestId: string; via: DecidedVia; userId: number | null; note: unknown },
): Promise<DecisionResult> {
  const note = typeof input.note === 'string' ? input.note.trim().replace(/\s+/g, ' ') : '';
  if (note === '') return refused('INVALID_INPUT', 'Please give a reason for rejecting.');
  if (note.length > 500) return refused('INVALID_INPUT', 'The reason must be at most 500 characters.');
  return withTransaction<DecisionResult>(pool, async q => {
    const request = await lockRequest(q, input.requestId);
    if (!request) return { status: 'NOT_FOUND' };
    if (request.status !== 'PENDING') return { status: 'ALREADY', request };
    await q.query(
      `update leave_requests set status = 'REJECTED', decided_via = $2, decided_by_user_id = $3, decided_at = now(), decision_note = $4 where id = $1`,
      [request.id, input.via, input.userId, note],
    );
    return { status: 'DONE', request: (await lockRequest(q, request.id))! };
  });
}

export type Canceller = { by: 'EMPLOYEE'; employeeId: number } | { by: 'DIRECTOR' | 'ADMIN' };

export async function cancelLeave(
  pool: PoolLike, input: { requestId: string; canceller: Canceller; reason: unknown; today: string },
): Promise<DecisionResult> {
  const reason = typeof input.reason === 'string' ? input.reason.trim().replace(/\s+/g, ' ') : '';
  if (reason.length > 500) return refused('INVALID_INPUT', 'The reason must be at most 500 characters.');
  return withTransaction<DecisionResult>(pool, async q => {
    const request = await lockRequest(q, input.requestId);
    if (!request) return { status: 'NOT_FOUND' };
    if (input.canceller.by === 'EMPLOYEE' && input.canceller.employeeId !== request.employeeId) return { status: 'NOT_FOUND' };
    if (request.status === 'CANCELLED') return { status: 'ALREADY', request };
    if (request.status === 'REJECTED') return refused('NOT_ALLOWED', 'A rejected request does not need cancelling.');
    if (request.status === 'APPROVED' && input.canceller.by === 'EMPLOYEE') {
      return refused('NOT_ALLOWED', 'This leave is already approved. Please contact the school administration to cancel it.');
    }
    if (request.status === 'APPROVED' && reason === '') return refused('INVALID_INPUT', 'Please give a reason for cancelling approved leave.');

    if (request.status === 'APPROVED') {
      await lockBalance(q, request);
      // Return what is still deducted from this leave type, once. A unique index also guards against a second cancellation.
      const { rows } = await q.query<{ amount: number }>(
        `select coalesce(sum(-amount), 0)::float8 as amount from leave_ledger
          where request_id = $1 and leave_type_id = $2 and entry_type in ('DEDUCTION', 'REVERSAL')`, [request.id, request.leaveTypeId],
      );
      if (rows[0] && rows[0].amount > 0) {
        await q.query(
          `insert into leave_ledger (employee_id, leave_type_id, academic_year_id, entry_type, amount, effective_date, request_id, reason)
           values ($1, $2, $3, 'REVERSAL', $4, $5::date, $6, $7)`,
          [request.employeeId, request.leaveTypeId, request.academicYearId, rows[0].amount, input.today, request.id,
            `Cancelled by ${input.canceller.by.toLowerCase()}: ${reason}`],
        );
      }
    }
    await q.query(
      `update leave_requests set status = 'CANCELLED', cancelled_at = now(), cancelled_by = $2, cancel_reason = $3 where id = $1`,
      [request.id, input.canceller.by, reason === '' ? null : reason],
    );
    if (request.status === 'APPROVED' && request.dayMode === 'FIRST_HALF') await recheckCheckIn(q, request.employeeId, request.startDate, request.id, 'Leave');
    return { status: 'DONE', request: (await lockRequest(q, request.id))! };
  });
}

/** Plain wording of a decision for the employee. The same text is used on WhatsApp and the screen. */
export function decisionText(r: LeaveRequestRecord, typeName: string): string {
  const range = r.startDate === r.endDate ? niceDay(r.startDate) : `${niceDay(r.startDate)} to ${niceDay(r.endDate)}`;
  const days = `${r.totalDays} day${r.totalDays === 1 ? '' : 's'}`;
  if (r.status === 'APPROVED') {
    const lop = r.lopDays <= 0 ? ''
      : r.lopDays >= r.totalDays ? (r.totalDays === 1 ? ' This day is without pay.' : ' All of these days are without pay.')
        : ` ${r.lopDays} of these ${r.totalDays} days ${r.lopDays === 1 ? 'is' : 'are'} without pay.`;
    return `Your ${typeName} request for ${range} (${days}) has been approved.${lop}`;
  }
  if (r.status === 'REJECTED') {
    return `Your ${typeName} request for ${range} was not approved.${r.decisionNote ? ` Reason: ${r.decisionNote}` : ''}`;
  }
  return `Your ${typeName} request for ${range} has been cancelled.`;
}
