-- Rolls back migration 26: no H.M. alerts. H.M. numbers and the H.M. messages already queued or sent are deleted.
begin;

delete from notification_outbox where recipient_type = 'HM' or kind like 'HM\_%';

alter table notification_outbox drop constraint if exists notification_outbox_kind_check;
alter table notification_outbox add constraint notification_outbox_kind_check check (kind in
  ('LINK','CHECKIN_CONFIRM','CHECKOUT_CONFIRM','FAILED_VERIFICATION','TOKEN_LOCKED',
   'HELP','COMING_SOON','CAMPUS_CHOICE',
   'DIRECTOR_CHECKIN','DIRECTOR_CHECKOUT','DIRECTOR_LATE','DIRECTOR_EXCEPTION',
   'DIRECTOR_MISSING_OUT','DIRECTOR_DIGEST',
   'DIRECTOR_LEAVE_REQUEST','DIRECTOR_PERMISSION_REQUEST',
   'LEAVE_INFO','LEAVE_DECISION','PERMISSION_DECISION','DIRECTOR_INFO','DAY_NOTICE'));

alter table notification_outbox drop constraint if exists notification_outbox_recipient_type_check;
alter table notification_outbox add constraint notification_outbox_recipient_type_check
  check (recipient_type in ('DIRECTOR', 'EMPLOYEE'));

alter table campuses drop column if exists hm_whatsapp_e164;
alter table campuses drop column if exists hm_name;

commit;
