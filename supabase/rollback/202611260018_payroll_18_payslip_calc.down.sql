-- ROLLBACK for 202611260018_payroll_18_payslip_calc.sql
-- Drops the stored wage-slip figures; payslips for calculator runs then use the old layout. Do not run without explicit approval.
begin;
alter table payroll_records drop column if exists payslip_calc;
commit;
