-- ROLLBACK for 202611260032_attendance_32_half_day_timings.sql
-- Removes the half-day marker. Half-day entries already made stay as ordinary shifts with an end date (they still apply on their dates).
-- Do not run without explicit approval.

begin;

alter table campus_shifts drop column if exists is_half_day;

commit;
