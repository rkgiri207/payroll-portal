-- ROLLBACK for 202611260016_payroll_16_extras_leavers_history.sql
-- Drops the extra earnings, month exclusions and salary history tables, and the last working day column.
-- Extra earnings and increments entered since the migration are lost. The current salary stays in employee_salary_setup.
-- A payroll run already made from a finalised sheet stays exactly as it is.
-- Do not run without explicit approval.

begin;

drop table if exists employee_salary_history;
drop table if exists payroll_extra_earnings;
drop table if exists payroll_month_exclusions;
alter table employee_salary_setup drop column if exists last_working_day;

commit;
