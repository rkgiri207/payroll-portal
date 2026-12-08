-- Migration 19: declaring a sudden holiday or compensatory working day from the phone, and telling staff.
-- Apply to the TEST Supabase project first (kcpaqvuburgehzrdtygk). Idempotent: safe to run twice.

begin;

alter table notification_outbox drop constraint if exists notification_outbox_kind_check;
alter table notification_outbox add constraint notification_outbox_kind_check check (kind in
  ('LINK','CHECKIN_CONFIRM','CHECKOUT_CONFIRM','FAILED_VERIFICATION','TOKEN_LOCKED',
   'HELP','COMING_SOON','CAMPUS_CHOICE',
   'DIRECTOR_CHECKIN','DIRECTOR_CHECKOUT','DIRECTOR_LATE','DIRECTOR_EXCEPTION',
   'DIRECTOR_MISSING_OUT','DIRECTOR_DIGEST',
   'DIRECTOR_LEAVE_REQUEST','DIRECTOR_PERMISSION_REQUEST',
   'LEAVE_INFO','LEAVE_DECISION','PERMISSION_DECISION','DIRECTOR_INFO','DAY_NOTICE'));

-- The Director's declaration waiting for a YES.
create table if not exists director_day_command (
  id          uuid primary key default gen_random_uuid(),
  kind        text not null check (kind in ('HOLIDAY', 'SPECIAL_WORKING_DAY')),
  day         date not null,
  reason      text not null check (nullif(btrim(reason), '') is not null),
  campus_id   integer references campuses(id) on delete cascade,   -- null = every campus
  created_at  timestamptz not null default now(),
  expires_at  timestamptz not null,
  consumed_at timestamptz
);

alter table director_day_command enable row level security;
revoke all on table director_day_command from anon, authenticated;
drop policy if exists "no browser access" on director_day_command;
create policy "no browser access" on director_day_command for all to anon, authenticated using (false) with check (false);

commit;
