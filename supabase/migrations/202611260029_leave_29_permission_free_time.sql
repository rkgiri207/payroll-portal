-- Migration 29: free permission time per month. A permission that goes over it costs half a day: paid leave first, the rest is loss of pay.
-- Apply to the TEST Supabase project first. Idempotent: safe to run twice. It starts OFF (no free-time rule): nothing changes until the
-- Director sets the free time in Settings. The old "permissions allowed per month" number gets an on/off switch that keeps its current behaviour.

begin;

-- What an approved permission cost, recorded on the request itself.
alter table permission_requests
  add column if not exists charge_days          numeric(4,2),
  add column if not exists charge_paid_days     numeric(4,2),
  add column if not exists charge_lop_days      numeric(4,2),
  add column if not exists charge_leave_type_id integer references leave_types(id) on delete restrict,
  add column if not exists charged_at           timestamptz,
  add column if not exists charge_reversed_at   timestamptz;

-- The payroll calculator shows these days separately from unpaid leave and lates.
alter table payroll_draft_lines add column if not exists permission_lop_days numeric(5,2) not null default 0;

insert into attendance_settings (key, value, description) values
  ('permission_free_minutes_per_month', 'null'::jsonb, 'Permission minutes per employee per month at no cost (empty = no free-time rule)'),
  ('permission_over_cost_days', '0.5'::jsonb, 'Days a permission costs once the free time is used up (0.5 or 1)'),
  ('permission_over_paid_first', 'true'::jsonb, 'Take that cost from paid leave first; only what is not covered is loss of pay')
on conflict (key) do nothing;

-- The count limit keeps working as before: it is on exactly when a number was already saved.
insert into attendance_settings (key, value, description)
select 'permission_count_limit_on',
       to_jsonb(coalesce((select value <> 'null'::jsonb from attendance_settings where key = 'permission_max_per_month'), false)),
       'Whether the most-permissions-per-month number is enforced'
on conflict (key) do nothing;

commit;
