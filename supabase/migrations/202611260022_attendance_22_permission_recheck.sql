-- Migration 22: let an approved (or cancelled) permission update that day's late mark.
-- Apply to the TEST Supabase project first. Safe to run twice. No data is changed.
--
-- Attendance records stay frozen. The only new exception: ON_TIME and LATE (with the late minutes) may be
-- swapped inside a transaction that has said it is re-checking a permission.

begin;

create or replace function attendance_events_guard() returns trigger
language plpgsql set search_path = public as $$
declare rechecking boolean := coalesce(current_setting('attendance.permission_recheck', true), '') = 'on'
                              and old.punctuality in ('ON_TIME', 'LATE') and new.punctuality in ('ON_TIME', 'LATE');
begin
  if tg_op = 'DELETE' then
    raise exception 'attendance_events rows cannot be deleted; record an adjustment instead';
  end if;
  -- Core facts are frozen. Only review fields, face-match fields, is_valid and
  -- selfie removal (retention job) may change.
  if (new.employee_id, new.campus_id, new.event_type, new.work_date, new.server_ts,
      new.shift_login_time, new.shift_logout_time,
      new.shift_grace_minutes, new.gps_lat, new.gps_lng, new.gps_accuracy_m,
      new.gps_distance_m, new.gps_result, new.source, new.token_id,
      new.manual_reason, new.recorded_by, new.created_at)
     is distinct from
     (old.employee_id, old.campus_id, old.event_type, old.work_date, old.server_ts,
      old.shift_login_time, old.shift_logout_time,
      old.shift_grace_minutes, old.gps_lat, old.gps_lng, old.gps_accuracy_m,
      old.gps_distance_m, old.gps_result, old.source, old.token_id,
      old.manual_reason, old.recorded_by, old.created_at)
     or ((new.punctuality, new.late_minutes) is distinct from (old.punctuality, old.late_minutes) and not rechecking)
     or (new.selfie_path is distinct from old.selfie_path and new.selfie_path is not null)
  then
    raise exception 'attendance_events are append-only; record an adjustment instead';
  end if;
  return new;
end $$;

commit;
