-- Payroll calculator, migration 14: bank details for the salary transfer file.
--   ONE NEW TABLE. Nothing in employees, users, payroll_runs, payroll_records, payslips, attendance or leave is changed.
--   The table is private: no browser access at all, and the app shows only the last four digits of an account number.
-- Requires migrations 01 to 13. Apply to the TEST Supabase project first (kcpaqvuburgehzrdtygk).
-- Idempotent: safe to run twice.

begin;

create table if not exists employee_bank_details (
  employee_id     integer primary key references employees(id) on delete restrict,
  account_number  text not null check (account_number ~ '^[0-9]{5,20}$'),
  ifsc            text not null check (ifsc ~ '^[A-Z]{4}0[A-Z0-9]{6}$'),
  updated_at      timestamptz not null default now(),
  updated_by      integer references users(id) on delete set null
);

do $$
declare t text;
begin
  foreach t in array array['employee_bank_details'] loop
    execute format('alter table %I enable row level security', t);
    execute format('revoke all on table %I from anon, authenticated', t);
    execute format('drop policy if exists "no browser access" on %I', t);
    execute format(
      'create policy "no browser access" on %I for all to anon, authenticated using (false) with check (false)', t);
  end loop;
end $$;

commit;
