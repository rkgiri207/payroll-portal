-- Rollback of migration 22: late marks are frozen again.

begin;

create or replace function attendance_events_guard() returns trigger
language plpgsql set search_path = public as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'attendance_events rows cannot be deleted; record an adjustment instead';
  end if;
  -- Core facts are frozen. Only review fields, face-match fields, is_valid and
  -- selfie removal (retention job) may change.
  if (new.employee_id, new.campus_id, new.event_type, new.work_date, new.server_ts,
      new.punctuality, new.late_minutes, new.shift_login_time, new.shift_logout_time,
      new.shift_grace_minutes, new.gps_lat, new.gps_lng, new.gps_accuracy_m,
      new.gps_distance_m, new.gps_result, new.source, new.token_id,
      new.manual_reason, new.recorded_by, new.created_at)
     is distinct from
     (old.employee_id, old.campus_id, old.event_type, old.work_date, old.server_ts,
      old.punctuality, old.late_minutes, old.shift_login_time, old.shift_logout_time,
      old.shift_grace_minutes, old.gps_lat, old.gps_lng, old.gps_accuracy_m,
      old.gps_distance_m, old.gps_result, old.source, old.token_id,
      old.manual_reason, old.recorded_by, old.created_at)
     or (new.selfie_path is distinct from old.selfie_path and new.selfie_path is not null)
  then
    raise exception 'attendance_events are append-only; record an adjustment instead';
  end if;
  return new;
end $$;

commit;
