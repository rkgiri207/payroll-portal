-- Payroll 18: the figures the wage slip shows beyond the old columns (days, earned amounts, statutory wages, employer share, masked bank account).
-- Filled only for runs finalised from the calculator; uploaded runs leave it empty and keep the old payslip layout. Idempotent.
begin;
alter table payroll_records add column if not exists payslip_calc jsonb;
commit;
