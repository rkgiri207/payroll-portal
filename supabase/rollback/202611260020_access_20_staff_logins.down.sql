-- Roll back migration 20. IMPORTANT: without staff_access a staff login would have FULL access,
-- so every staff login is switched off first.
begin;

update users set is_active = false where id in (select user_id from staff_access);
drop table if exists staff_access;

commit;
