-- Rolls back migration 29: no free permission time rule. The record of what approved permissions cost is dropped, and the
-- days already taken off leave balances stay as ledger adjustments (the ledger is never edited).
begin;

delete from attendance_settings where key in
  ('permission_free_minutes_per_month', 'permission_over_cost_days', 'permission_over_paid_first', 'permission_count_limit_on');

alter table payroll_draft_lines drop column if exists permission_lop_days;

alter table permission_requests
  drop column if exists charge_reversed_at,
  drop column if exists charged_at,
  drop column if exists charge_leave_type_id,
  drop column if exists charge_lop_days,
  drop column if exists charge_paid_days,
  drop column if exists charge_days;

commit;
