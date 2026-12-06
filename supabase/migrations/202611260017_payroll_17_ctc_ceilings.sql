-- Payroll calculator, migration 17: the "AP Payroll with Ceilings" rules.
--   * The amount set up for a person is their monthly CTC; PF and ESI follow statutory ceilings.
--   * New rules: ESI ceilings and the exempt daily wage; the PF figure becomes a WAGE ceiling (25,000, was a 3,000 cap on the contribution).
--   * New per-person flags: person with a disability, ESI continuing.
--   * New per-line facts: absent days (working days with no check-in and no leave) and the dates, flags carried from the person.
--   * The working days a month's sheet was confirmed with.
-- Only calculator tables are changed (new empty columns). Nothing in employees, payroll runs, payslips, attendance or leave.
-- Requires migrations 01 to 16. Apply to the TEST Supabase project first (kcpaqvuburgehzrdtygk).
-- Idempotent: safe to run twice.

begin;

alter table payroll_calc_settings add column if not exists esi_ceiling numeric(12,2) not null default 21000 check (esi_ceiling >= 0);
alter table payroll_calc_settings add column if not exists esi_ceiling_pwd numeric(12,2) not null default 25000 check (esi_ceiling_pwd >= 0);
alter table payroll_calc_settings add column if not exists esi_exempt_daily_wage numeric(12,2) not null default 176 check (esi_exempt_daily_wage >= 0);
-- The old 3,000 was the most PF a month; the rule now is the most WAGES PF is worked on (25,000, giving the same 3,000).
update payroll_calc_settings set pf_cap = 25000 where pf_cap = 3000;
alter table payroll_calc_settings alter column pf_cap set default 25000;

alter table employee_salary_setup add column if not exists pwd boolean not null default false;
alter table employee_salary_setup add column if not exists esi_continue boolean not null default false;

alter table payroll_draft_lines add column if not exists pwd boolean not null default false;
alter table payroll_draft_lines add column if not exists esi_continue boolean not null default false;
alter table payroll_draft_lines add column if not exists absent_days numeric(5,2) not null default 0;
alter table payroll_draft_lines add column if not exists absent_dates text[] not null default '{}';
alter table payroll_draft_lines add column if not exists stat_wages numeric(12,2) not null default 0;

alter table payroll_drafts add column if not exists working_days_confirmed integer;   -- the number the Director confirmed, if any

commit;
