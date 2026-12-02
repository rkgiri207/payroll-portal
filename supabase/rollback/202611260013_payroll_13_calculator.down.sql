-- ROLLBACK for 202611260013_payroll_13_calculator.sql
-- Drops the four calculator tables. Draft sheets, salary set-up and the rules are lost.
-- Payroll runs, payslips, employees and attendance data are untouched (nothing there was changed).
-- A run that was created by finalising a draft stays as an ordinary payroll run.
-- Do not run without explicit approval.

begin;

drop table if exists payroll_draft_lines;
drop table if exists payroll_drafts;
drop table if exists employee_salary_setup;
drop table if exists payroll_calc_settings;

commit;
