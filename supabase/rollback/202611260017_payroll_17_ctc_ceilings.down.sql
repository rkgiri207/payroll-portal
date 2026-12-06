-- ROLLBACK for 202611260017_payroll_17_ctc_ceilings.sql
-- Drops the new columns. Sheets made after the migration keep their amounts, but the absent days and flags are lost.
-- The PF setting stays at 25,000 (a wage ceiling); set it back to 3,000 by hand if the old rule is restored.
-- Do not run without explicit approval.

begin;

alter table payroll_drafts drop column if exists working_days_confirmed;
alter table payroll_draft_lines drop column if exists stat_wages;
alter table payroll_draft_lines drop column if exists absent_dates;
alter table payroll_draft_lines drop column if exists absent_days;
alter table payroll_draft_lines drop column if exists esi_continue;
alter table payroll_draft_lines drop column if exists pwd;
alter table employee_salary_setup drop column if exists esi_continue;
alter table employee_salary_setup drop column if exists pwd;
alter table payroll_calc_settings drop column if exists esi_exempt_daily_wage;
alter table payroll_calc_settings drop column if exists esi_ceiling_pwd;
alter table payroll_calc_settings drop column if exists esi_ceiling;

commit;
