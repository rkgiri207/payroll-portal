-- Behaviour checks for migration 12. Leaves NO data behind (everything is rolled back).
-- Run on the TEST project after applying migration 12.
-- "Success. No rows returned." = every check passed. Any error message = a check failed.

begin;

do $$
declare v jsonb; n int;
begin
  select value into v from attendance_settings where key = 'auto_approve_normal_checkins';
  if v is distinct from 'true'::jsonb then raise exception 'TEST FAILED: the setting should exist and be true, got %', v; end if;

  -- Running the insert again changes nothing.
  update attendance_settings set value = 'false'::jsonb where key = 'auto_approve_normal_checkins';
  insert into attendance_settings (key, value, description) values ('auto_approve_normal_checkins', 'true'::jsonb, 'x') on conflict (key) do nothing;
  select value into v from attendance_settings where key = 'auto_approve_normal_checkins';
  if v is distinct from 'false'::jsonb then raise exception 'TEST FAILED: re-running the migration changed an admin''s choice'; end if;

  select count(*) into n from attendance_settings where key = 'auto_approve_normal_checkins';
  if n <> 1 then raise exception 'TEST FAILED: expected one row, got %', n; end if;
end $$;

rollback;
