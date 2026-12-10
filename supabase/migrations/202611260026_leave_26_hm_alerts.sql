-- Migration 26: the Head Master (H.M.) of each campus also gets leave and permission alerts, without buttons.
-- Apply to the TEST Supabase project first (kcpaqvuburgehzrdtygk). Idempotent: safe to run twice.

begin;

-- Each campus can have one H.M. number. Empty = no H.M. alerts for that campus.
alter table campuses add column if not exists hm_name text;
alter table campuses add column if not exists hm_whatsapp_e164 text;

-- A third kind of recipient, and four new kinds of message for them.
alter table notification_outbox drop constraint if exists notification_outbox_recipient_type_check;
alter table notification_outbox add constraint notification_outbox_recipient_type_check
  check (recipient_type in ('DIRECTOR', 'EMPLOYEE', 'HM'));

alter table notification_outbox drop constraint if exists notification_outbox_kind_check;
alter table notification_outbox add constraint notification_outbox_kind_check check (kind in
  ('LINK','CHECKIN_CONFIRM','CHECKOUT_CONFIRM','FAILED_VERIFICATION','TOKEN_LOCKED',
   'HELP','COMING_SOON','CAMPUS_CHOICE',
   'DIRECTOR_CHECKIN','DIRECTOR_CHECKOUT','DIRECTOR_LATE','DIRECTOR_EXCEPTION',
   'DIRECTOR_MISSING_OUT','DIRECTOR_DIGEST',
   'DIRECTOR_LEAVE_REQUEST','DIRECTOR_PERMISSION_REQUEST',
   'LEAVE_INFO','LEAVE_DECISION','PERMISSION_DECISION','DIRECTOR_INFO','DAY_NOTICE',
   'HM_LEAVE_REQUEST','HM_PERMISSION_REQUEST','HM_LEAVE_OUTCOME','HM_PERMISSION_OUTCOME'));

commit;
