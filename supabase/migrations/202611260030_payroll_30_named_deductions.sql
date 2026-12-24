-- Migration 30: named other deductions in the payroll calculator ("Salary advance", "Fine", ...), one row per person, month and name.
-- Apply to the TEST Supabase project first. Idempotent: safe to run twice. Nothing changes until a deduction is added: the sheet's
-- "Other deductions" total is still the number that reduces net pay (the named rows add up into it).

begin;

create table if not exists payroll_extra_deductions (
  id          serial primary key,
  pay_month   smallint not null check (pay_month between 1 and 12),
  pay_year    smallint not null check (pay_year between 2000 and 2200),
  employee_id integer not null references employees(id) on delete restrict,
  label       text not null check (nullif(btrim(label), '') is not null and char_length(label) <= 40),
  amount      numeric(12,2) not null check (amount > 0),
  note        text,
  created_by  integer references users(id) on delete set null,
  created_at  timestamptz not null default now()
);
create unique index if not exists payroll_extra_deductions_unique_idx on payroll_extra_deductions (pay_year, pay_month, employee_id, lower(btrim(label)));
create index if not exists payroll_extra_deductions_month_idx on payroll_extra_deductions (pay_year, pay_month);

alter table payroll_extra_deductions enable row level security;
revoke all on table payroll_extra_deductions from anon, authenticated;
drop policy if exists "no browser access" on payroll_extra_deductions;
create policy "no browser access" on payroll_extra_deductions for all to anon, authenticated using (false) with check (false);
revoke all on sequence payroll_extra_deductions_id_seq from anon, authenticated;

commit;
