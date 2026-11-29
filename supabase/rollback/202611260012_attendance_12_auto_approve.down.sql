-- ROLLBACK for 202611260012_attendance_12_auto_approve.sql
-- Removes the setting row. Records already approved automatically keep their status (it is just a label).
-- Do not run without explicit approval.

begin;

delete from attendance_settings where key = 'auto_approve_normal_checkins';

commit;
