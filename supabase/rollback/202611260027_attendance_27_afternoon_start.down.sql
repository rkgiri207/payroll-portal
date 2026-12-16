-- Rolls back migration 27: campuses lose their afternoon start time (the middle of the shift is used instead).
begin;
alter table campuses drop column if exists afternoon_start;
commit;
