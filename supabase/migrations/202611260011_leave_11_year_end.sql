-- Leave module, migration 11: closing an academic year.
--   One new table, leave_year_closures: a permanent record that a year was closed, by whom, when, what
--   it carried into which next year, and the totals. A year can be closed only once (unique), and a
--   closure row can never be changed or deleted. The closing itself posts ordinary ledger entries
--   (ENCASHMENT, LAPSE, an ADJUSTMENT that moves carried days out, and a CARRY_FORWARD into the next
--   year), all of which the ledger already allows.
-- ADDITIVE: a new table only. No row is removed or rewritten. Nothing in payroll, payslips, employees
-- or users is touched.
-- Requires migrations 01 to 10. Apply to the TEST Supabase project only (kcpaqvuburgehzrdtygk).
-- Idempotent: safe to run twice.

begin;

create table if not exists leave_year_closures (
  id                  serial primary key,
  academic_year_id    integer not null unique references academic_years(id) on delete restrict,
  next_year_id        integer not null references academic_years(id) on delete restrict,
  closed_at           timestamptz not null default now(),
  closed_by           integer references users(id) on delete set null,
  employees_count     integer not null check (employees_count >= 0),
  entries_count       integer not null check (entries_count >= 0),
  days_encashed       numeric(10,2) not null default 0 check (days_encashed >= 0),
  days_carried        numeric(10,2) not null default 0 check (days_carried >= 0),
  days_lapsed         numeric(10,2) not null default 0 check (days_lapsed >= 0),
  constraint leave_year_closures_years_differ check (academic_year_id <> next_year_id)
);

-- A closure is a permanent record: it cannot be edited or removed.
drop trigger if exists leave_year_closures_guard_trg on leave_year_closures;
create trigger leave_year_closures_guard_trg
  before update or delete on leave_year_closures
  for each row execute function attendance_block_mutation();

-- Row Level Security: no browser access (the server is the only way in).
alter table leave_year_closures enable row level security;
revoke all on table leave_year_closures from anon, authenticated;
drop policy if exists "no browser access" on leave_year_closures;
create policy "no browser access" on leave_year_closures for all to anon, authenticated using (false) with check (false);
revoke all on sequence leave_year_closures_id_seq from anon, authenticated;

commit;
