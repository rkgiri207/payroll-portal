-- Payroll calculator, migration 16: extra earnings (bonus, incentive, arrears), leavers and removed people, salary history.
--   * payroll_extra_earnings: one-off earnings for one person in one pay month ("Bonus", "Arrears", any name). They are
--     paid on top of the net pay and shown on the payslip as "added after net pay". Kept by month and person, so they
--     survive generating the month's sheet again.
--   * payroll_month_exclusions: people taken off one month's sheet on purpose (with the reason).
--   * employee_salary_setup.last_working_day: a leaver is paid up to that day and then drops off by themselves.
--   * employee_salary_history: what a person's monthly gross was from each month on, so an increment never changes
--     an earlier month when it is worked out again.
-- NEW TABLES, and one new empty column on a calculator table. Nothing in employees, users, payroll runs, payslips,
-- attendance or leave is changed.
-- Requires migrations 01 to 15. Apply to the TEST Supabase project first (kcpaqvuburgehzrdtygk).
-- Idempotent: safe to run twice.

begin;

alter table employee_salary_setup add column if not exists last_working_day date;

create table if not exists payroll_month_exclusions (
  id          serial primary key,
  pay_month   smallint not null check (pay_month between 1 and 12),
  pay_year    smallint not null check (pay_year between 2000 and 2200),
  employee_id integer not null references employees(id) on delete restrict,
  reason      text not null check (nullif(btrim(reason), '') is not null),
  created_by  integer references users(id) on delete set null,
  created_at  timestamptz not null default now(),
  constraint payroll_month_exclusions_unique unique (pay_year, pay_month, employee_id)
);

create table if not exists payroll_extra_earnings (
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
create unique index if not exists payroll_extra_earnings_unique_idx on payroll_extra_earnings (pay_year, pay_month, employee_id, lower(btrim(label)));
create index if not exists payroll_extra_earnings_month_idx on payroll_extra_earnings (pay_year, pay_month);

create table if not exists employee_salary_history (
  id              serial primary key,
  employee_id     integer not null references employees(id) on delete restrict,
  effective_month date not null check (extract(day from effective_month) = 1),
  monthly_gross   numeric(12,2) not null check (monthly_gross >= 0),
  note            text,
  created_by      integer references users(id) on delete set null,
  created_at      timestamptz not null default now(),
  constraint employee_salary_history_unique unique (employee_id, effective_month)
);
create index if not exists employee_salary_history_employee_idx on employee_salary_history (employee_id, effective_month desc);

-- Everyone who already has a salary gets one history row "from the beginning", so nothing changes for months worked out before.
insert into employee_salary_history (employee_id, effective_month, monthly_gross, note)
select s.employee_id, date '2000-01-01', s.monthly_gross, 'Salary before history was kept'
  from employee_salary_setup s
 where not exists (select 1 from employee_salary_history h where h.employee_id = s.employee_id);

do $$
declare t text;
begin
  foreach t in array array['payroll_month_exclusions', 'payroll_extra_earnings', 'employee_salary_history'] loop
    execute format('alter table %I enable row level security', t);
    execute format('revoke all on table %I from anon, authenticated', t);
    execute format('drop policy if exists "no browser access" on %I', t);
    execute format(
      'create policy "no browser access" on %I for all to anon, authenticated using (false) with check (false)', t);
  end loop;
end $$;

revoke all on sequence payroll_month_exclusions_id_seq from anon, authenticated;
revoke all on sequence payroll_extra_earnings_id_seq    from anon, authenticated;
revoke all on sequence employee_salary_history_id_seq   from anon, authenticated;

commit;
