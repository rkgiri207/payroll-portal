-- ROLLBACK for 202611260014_payroll_14_bank_details.sql
-- Drops the bank details table. The saved account numbers and IFSC codes are lost (re-import them from the bank file).
-- Employees, payroll runs, payslips and the other calculator tables are untouched.
-- Do not run without explicit approval.

begin;

drop table if exists employee_bank_details;

commit;
