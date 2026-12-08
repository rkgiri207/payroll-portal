-- Migration 21: every employee's service ends on 30 April; the Director rejoins staff from 1 June.
-- Apply to the TEST Supabase project first. Safe to run twice. Nothing happens until after 30 April 2027.

begin;

-- One row per 30 April already applied, so it can never be applied twice (or to people added later).
create table if not exists service_end_runs (
  year      integer primary key,
  ran_at    timestamptz not null default now()
);

-- Who was ended, with the joining date they had then, and when they came back.
create table if not exists service_history (
  id          serial primary key,
  employee_id integer not null references employees(id) on delete cascade,
  joined_on   date,
  ended_on    date not null,
  rejoined_on date,
  rejoined_by integer references users(id) on delete set null,
  rejoined_at timestamptz,
  unique (employee_id, ended_on)
);

do $$
declare t text;
begin
  foreach t in array array['service_end_runs', 'service_history'] loop
    execute format('alter table %I enable row level security', t);
    execute format('revoke all on table %I from anon, authenticated', t);
    execute format('drop policy if exists "no browser access" on %I', t);
    execute format('create policy "no browser access" on %I for all to anon, authenticated using (false) with check (false)', t);
  end loop;
end $$;
revoke all on sequence service_history_id_seq from anon, authenticated;

commit;
