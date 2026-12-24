-- ROLLBACK for 202611260030_payroll_30_named_deductions.sql
-- Drops the named deductions table. The names are lost; each person's "Other deductions" total on a sheet stays as it is.
-- Do not run without explicit approval.

begin;

drop table if exists payroll_extra_deductions;

commit;
