-- Payroll calculator, migration 13: settings, salary set-up and draft payroll sheets.
--   NEW TABLES ONLY. Nothing in employees, users, payroll_runs, payroll_records, payslips or the
--   attendance and leave tables is changed. A draft sheet is separate from every payroll run until the
--   Director finalises it (a later step), and finalising never replaces an existing run.
-- Requires migrations 01 to 12. Apply to the TEST Supabase project first (kcpaqvuburgehzrdtygk).
-- Idempotent: safe to run twice.

begin;

-- 1. The rules, one row. Defaults are the values on the Settings sheet of the October payroll workbook. ---
create table if not exists payroll_calc_settings (
  id                   smallint primary key default 1 check (id = 1),
  basic_pct            numeric(6,4) not null default 0.5    check (basic_pct between 0 and 1),
  da_pct               numeric(6,4) not null default 0.1    check (da_pct between 0 and 1),
  hra_pct              numeric(6,4) not null default 0.2    check (hra_pct between 0 and 1),
  other_pct            numeric(6,4) not null default 0.2    check (other_pct between 0 and 1),
  standard_days        numeric(5,2) not null default 26     check (standard_days > 0),
  pf_employee_rate     numeric(6,4) not null default 0.12   check (pf_employee_rate between 0 and 1),
  pf_employer_rate     numeric(6,4) not null default 0.12   check (pf_employer_rate between 0 and 1),
  pf_cap               numeric(12,2) not null default 3000  check (pf_cap >= 0),
  esi_employee_rate    numeric(6,4) not null default 0.0075 check (esi_employee_rate between 0 and 1),
  esi_employer_rate    numeric(6,4) not null default 0.0325 check (esi_employer_rate between 0 and 1),
  pt_slab1_upper       numeric(12,2) not null default 15000 check (pt_slab1_upper >= 0),
  pt_slab2_upper       numeric(12,2) not null default 20000,
  pt_slab2_amount      numeric(12,2) not null default 150   check (pt_slab2_amount >= 0),
  pt_above_amount      numeric(12,2) not null default 200   check (pt_above_amount >= 0),
  lates_per_deduction  integer      not null default 3      check (lates_per_deduction >= 0),   -- 0 = no late rule
  late_deduction_days  numeric(4,2) not null default 0.5    check (late_deduction_days >= 0),
  updated_at           timestamptz not null default now(),
  updated_by           integer references users(id) on delete set null,
  constraint payroll_calc_split_total check (round(basic_pct + da_pct + hra_pct + other_pct, 4) = 1),
  constraint payroll_calc_slabs_ordered check (pt_slab2_upper >= pt_slab1_upper)
);
insert into payroll_calc_settings (id) values (1) on conflict (id) do nothing;

-- 2. What each person earns and which contributions apply. ---------------------------------------------------
create table if not exists employee_salary_setup (
  employee_id    integer primary key references employees(id) on delete restrict,
  monthly_gross  numeric(12,2) not null check (monthly_gross >= 0),
  pf_applicable  boolean not null default true,
  esi_applicable boolean not null default true,
  updated_at     timestamptz not null default now(),
  updated_by     integer references users(id) on delete set null
);

-- 3. A draft payroll sheet for one month, and its lines. ----------------------------------------------------
create table if not exists payroll_drafts (
  id                serial primary key,
  pay_month         smallint not null check (pay_month between 1 and 12),
  pay_year          smallint not null check (pay_year between 2000 and 2200),
  status            text not null default 'DRAFT' check (status in ('DRAFT', 'FINALISED', 'DISCARDED')),
  settings_snapshot jsonb not null,                 -- the rules used, so an old sheet can always be explained
  chain_log         jsonb not null default '[]'::jsonb,   -- what each step did, shown on the dashboard
  skipped           jsonb not null default '[]'::jsonb,   -- people left out, and why
  created_by        integer references users(id) on delete set null,
  created_at        timestamptz not null default now(),
  finalised_at      timestamptz,
  finalised_run_id  integer references payroll_runs(id) on delete set null
);
-- One open draft per month: generating again replaces the open draft, never a finalised one.
create unique index if not exists payroll_drafts_open_month_idx on payroll_drafts (pay_year, pay_month) where status = 'DRAFT';

create table if not exists payroll_draft_lines (
  id               serial primary key,
  draft_id         integer not null references payroll_drafts(id) on delete cascade,
  employee_id      integer not null references employees(id) on delete restrict,
  employee_code    text not null,
  employee_name    text not null,
  branch           text,
  -- inputs (an admin may correct these; the amounts are then recalculated)
  monthly_gross    numeric(12,2) not null,
  days_payable     numeric(5,2) not null,
  working_days     integer not null,
  leave_lop_days   numeric(5,2) not null default 0,   -- approved unpaid leave
  late_count       integer not null default 0,
  late_lop_days    numeric(5,2) not null default 0,   -- from the late rule
  lop_days         numeric(5,2) not null default 0,   -- the days actually deducted (starts as leave + lates)
  pf_applicable    boolean not null,
  esi_applicable   boolean not null,
  other_deductions numeric(12,2) not null default 0 check (other_deductions >= 0),
  -- amounts
  basic            numeric(12,2) not null,
  da               numeric(12,2) not null,
  hra              numeric(12,2) not null,
  other_earnings   numeric(12,2) not null,
  gross            numeric(12,2) not null,
  pf_employee      numeric(12,2) not null,
  pf_employer      numeric(12,2) not null,
  esi_employee     numeric(12,2) not null,
  esi_employer     numeric(12,2) not null,
  pt               numeric(12,2) not null,
  lop              numeric(12,2) not null,
  net              numeric(12,2) not null,
  edited_fields    text[] not null default '{}',        -- which inputs an admin changed
  warnings         text[] not null default '{}',
  updated_at       timestamptz not null default now(),
  constraint payroll_draft_lines_unique unique (draft_id, employee_id)
);
create index if not exists payroll_draft_lines_draft_idx on payroll_draft_lines (draft_id);

-- 4. Row Level Security: no browser access. Salary data is read only through the signed-in server. ------------
do $$
declare t text;
begin
  foreach t in array array['payroll_calc_settings', 'employee_salary_setup', 'payroll_drafts', 'payroll_draft_lines'] loop
    execute format('alter table %I enable row level security', t);
    execute format('revoke all on table %I from anon, authenticated', t);
    execute format('drop policy if exists "no browser access" on %I', t);
    execute format(
      'create policy "no browser access" on %I for all to anon, authenticated using (false) with check (false)', t);
  end loop;
end $$;

revoke all on sequence payroll_drafts_id_seq      from anon, authenticated;
revoke all on sequence payroll_draft_lines_id_seq from anon, authenticated;

commit;
