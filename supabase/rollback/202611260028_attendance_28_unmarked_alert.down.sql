-- Rolls back migration 28: no "not marked yet" alert. Alerts of that kind already queued or sent are deleted.
begin;

delete from notification_outbox where kind = 'DIRECTOR_UNMARKED';

alter table notification_outbox drop constraint if exists notification_outbox_kind_check;
alter table notification_outbox add constraint notification_outbox_kind_check check (kind in
  ('LINK','CHECKIN_CONFIRM','CHECKOUT_CONFIRM','FAILED_VERIFICATION','TOKEN_LOCKED',
   'HELP','COMING_SOON','CAMPUS_CHOICE',
   'DIRECTOR_CHECKIN','DIRECTOR_CHECKOUT','DIRECTOR_LATE','DIRECTOR_EXCEPTION',
   'DIRECTOR_MISSING_OUT','DIRECTOR_DIGEST',
   'DIRECTOR_LEAVE_REQUEST','DIRECTOR_PERMISSION_REQUEST',
   'LEAVE_INFO','LEAVE_DECISION','PERMISSION_DECISION','DIRECTOR_INFO','DAY_NOTICE',
   'HM_LEAVE_REQUEST','HM_PERMISSION_REQUEST','HM_LEAVE_OUTCOME','HM_PERMISSION_OUTCOME'));

delete from attendance_settings where key in ('unmarked_alert_time', 'template_unmarked');

commit;
