-- Migration 25: the Director may enter one leave request over the campus limit for a date.
-- Apply to the TEST Supabase project first, after migration 24. Safe to run twice. No data is changed.

begin;

create or replace function leave_day_cap_guard() returns trigger
language plpgsql set search_path = public as $$
declare cap integer; used integer; allowed_by text;
begin
  if tg_op = 'DELETE' then
    raise exception 'leave day rows cannot be deleted';
  end if;

  if tg_op = 'UPDATE' then
    if (new.request_id, new.employee_id, new.campus_id, new.leave_date, new.fraction)
       is distinct from (old.request_id, old.employee_id, old.campus_id, old.leave_date, old.fraction) then
      raise exception 'leave day rows cannot be edited';
    end if;
    if new.counts_toward_cap and not old.counts_toward_cap then
      raise exception 'a released leave day cannot be re-activated; submit a new request';
    end if;
    return new;
  end if;

  if new.counts_toward_cap then
    perform pg_advisory_xact_lock(hashtextextended('leave-cap:' || new.campus_id::text || ':' || new.leave_date::text, 0));
    -- Holds the Director's user id, set only inside the one transaction that enters their request.
    allowed_by := coalesce(current_setting('leave.over_cap', true), '');
    if allowed_by ~ '^[0-9]+$' then
      if attendance_is_director(allowed_by::integer) then
        return new;
      end if;
    end if;
    select coalesce((select (value #>> '{}')::integer from attendance_settings where key = 'leave_cap_per_campus_per_day'), 2)
      into cap;
    select count(*) into used
      from leave_request_days
     where campus_id = new.campus_id and leave_date = new.leave_date and counts_toward_cap;
    if used >= cap then
      raise exception 'LEAVE_CAP_EXCEEDED: campus % already has % leave applications on %', new.campus_id, used, new.leave_date
        using errcode = 'LC001';
    end if;
  end if;
  return new;
end $$;

commit;
