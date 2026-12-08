-- Migration 20: staff logins with limited access. A user WITH a row here can only do what the row allows;
-- a user without one keeps full access, as today. Apply to the TEST Supabase project first. Safe to run twice.

begin;

create table if not exists staff_access (
  user_id              integer primary key references users(id) on delete cascade,
  access               jsonb not null default '{}'::jsonb,
  must_change_password boolean not null default true,
  created_by           integer references users(id) on delete set null,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now()
);

alter table staff_access enable row level security;
revoke all on table staff_access from anon, authenticated;
drop policy if exists "no browser access" on staff_access;
create policy "no browser access" on staff_access for all to anon, authenticated using (false) with check (false);

commit;
