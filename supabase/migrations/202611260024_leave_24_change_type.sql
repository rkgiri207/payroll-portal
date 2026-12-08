-- Migration 24: the Director may change the leave type of a pending or approved request.
-- Apply to the TEST Supabase project first, after migration 23. Safe to run twice. No data is changed.

begin;

create or replace function leave_request_guard() returns trigger
language plpgsql set search_path = public as $$
declare changing boolean := false;
begin
  if tg_op = 'DELETE' then
    raise exception 'leave requests cannot be deleted; cancel them instead';
  end if;

  if tg_op = 'INSERT' then
    if not (new.status = 'PENDING' or (new.status = 'REJECTED' and new.decided_via = 'SYSTEM')) then
      raise exception 'a leave request starts as PENDING (or is rejected automatically by the system)';
    end if;
    if new.status = 'REJECTED' and nullif(btrim(coalesce(new.decision_note, '')), '') is null then
      raise exception 'an automatic rejection needs a reason';
    end if;
    return new;
  end if;

  -- The Director changing the leave type, switched on only inside that one transaction.
  changing := old.status = new.status and old.status in ('PENDING', 'APPROVED')
              and coalesce(current_setting('leave.change_type', true), '') = 'on';

  if new.leave_type_id is distinct from old.leave_type_id and not changing then
    raise exception 'leave request details cannot be edited';
  end if;

  -- UPDATE: the other facts of the request are frozen.
  if (new.employee_id, new.campus_id, new.academic_year_id, new.start_date, new.end_date,
      new.day_mode, new.reason, new.total_days, new.submitted_at, new.submitted_via, new.idempotency_key)
     is distinct from
     (old.employee_id, old.campus_id, old.academic_year_id, old.start_date, old.end_date,
      old.day_mode, old.reason, old.total_days, old.submitted_at, old.submitted_via, old.idempotency_key) then
    raise exception 'leave request details cannot be edited';
  end if;

  -- The paid / without-pay split is fixed again at approval time, and at no other time.
  if (new.paid_days, new.lop_days) is distinct from (old.paid_days, old.lop_days)
     and not changing
     and not (old.status = 'PENDING' and new.status = 'APPROVED')
     -- Recalculating approved leave: days without pay may become paid, never the reverse.
     and not (old.status = 'APPROVED' and new.status = 'APPROVED' and new.paid_days > old.paid_days
              and coalesce(current_setting('leave.recalculate', true), '') = 'on') then
    raise exception 'the paid / without-pay split can only change when a request is approved';
  end if;

  -- A decision, once made, is final.
  if old.status <> 'PENDING'
     and (new.decided_via, new.decided_by_user_id, new.decided_at, new.decision_note)
         is distinct from (old.decided_via, old.decided_by_user_id, old.decided_at, old.decision_note) then
    raise exception 'a recorded decision cannot be changed';
  end if;

  if new.status is distinct from old.status then
    if not ((old.status = 'PENDING' and new.status in ('APPROVED', 'REJECTED', 'CANCELLED'))
         or (old.status = 'APPROVED' and new.status = 'CANCELLED')) then
      raise exception 'invalid leave status change: % to %', old.status, new.status;
    end if;

    if new.status in ('APPROVED', 'REJECTED') then
      if new.decided_at is null or new.decided_via not in ('WEB', 'WHATSAPP') then
        raise exception 'a decision needs decided_at and decided_via (WEB or WHATSAPP)';
      end if;
      -- Only the Director may decide. A web decision names the Director's login, checked here.
      -- A WhatsApp decision is verified by the application against the Director's saved number.
      if new.decided_via = 'WEB' and (new.decided_by_user_id is null or not attendance_is_director(new.decided_by_user_id)) then
        raise exception 'only the Director can approve or reject leave';
      end if;
      if new.status = 'REJECTED' and nullif(btrim(coalesce(new.decision_note, '')), '') is null then
        raise exception 'rejecting needs a reason';
      end if;
    end if;

    if new.status = 'CANCELLED' and (new.cancelled_at is null or new.cancelled_by is null) then
      raise exception 'a cancellation needs cancelled_at and cancelled_by';
    end if;
  end if;
  return new;
end $$;

-- Changing the type returns days with a reversal too, so "reversed at most once" now applies to cancellation.
drop index if exists leave_ledger_request_reversal_idx;
create unique index if not exists leave_ledger_request_cancel_idx
  on leave_ledger (request_id) where entry_type = 'REVERSAL' and reason like 'Cancelled by%';

commit;
