-- Migration 28: a daily "not marked yet" WhatsApp alert for the Director.
-- Apply to the TEST Supabase project first. Idempotent: safe to run twice. It starts OFF: nothing is sent until the
-- Director picks a time in Settings (after Meta has approved the template `attendance_unmarked`).

begin;

insert into attendance_settings (key, value, description) values
  ('unmarked_alert_time', '"off"'::jsonb, 'Time of day to tell the Director who has not checked in yet (off = never)'),
  ('template_unmarked', '"attendance_unmarked"'::jsonb, 'WhatsApp template name for the not-marked-yet alert')
on conflict (key) do nothing;

alter table notification_outbox drop constraint if exists notification_outbox_kind_check;
alter table notification_outbox add constraint notification_outbox_kind_check check (kind in
  ('LINK','CHECKIN_CONFIRM','CHECKOUT_CONFIRM','FAILED_VERIFICATION','TOKEN_LOCKED',
   'HELP','COMING_SOON','CAMPUS_CHOICE',
   'DIRECTOR_CHECKIN','DIRECTOR_CHECKOUT','DIRECTOR_LATE','DIRECTOR_EXCEPTION',
   'DIRECTOR_MISSING_OUT','DIRECTOR_DIGEST','DIRECTOR_UNMARKED',
   'DIRECTOR_LEAVE_REQUEST','DIRECTOR_PERMISSION_REQUEST',
   'LEAVE_INFO','LEAVE_DECISION','PERMISSION_DECISION','DIRECTOR_INFO','DAY_NOTICE',
   'HM_LEAVE_REQUEST','HM_PERMISSION_REQUEST','HM_LEAVE_OUTCOME','HM_PERMISSION_OUTCOME'));

commit;
