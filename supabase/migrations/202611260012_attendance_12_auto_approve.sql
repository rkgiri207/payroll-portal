-- Attendance, migration 12: approve normal check-ins automatically.
--   One new setting row. The app already treats a missing row as "on", so this only makes the switch
--   visible and changeable on the Attendance Settings screen.
-- ADDITIVE: one settings row, nothing removed or rewritten. Nothing in payroll, payslips, employees or users is touched.
-- Requires migrations 01 to 11. Apply to the TEST Supabase project only (kcpaqvuburgehzrdtygk).
-- Idempotent: safe to run twice.

begin;

insert into attendance_settings (key, value, description) values
  ('auto_approve_normal_checkins', 'true'::jsonb,
     'Approve a check-in or check-out by itself when its location was verified and it was on time (or a check-out). Off = every one waits for review.')
on conflict (key) do nothing;

commit;
