-- ROLLBACK for 202611260015_attendance_15_shift_groups.sql
-- WARNING: this removes the shifts of every NON-default shift group (for example "Morning B") and every shift assignment,
-- because the old structure cannot hold two timetables for one campus. Shifts of the default group stay, with their end
-- dates dropped. Recorded attendance is untouched (each check-in keeps its own copy of the times it was judged against).
-- Do not run without explicit approval, and take a copy of the shift and assignment tables first if you want to keep them.

begin;

drop table if exists employee_shift_assignments;

drop trigger if exists campus_shifts_group_guard on campus_shifts;
drop function if exists campus_shift_group_guard();

delete from campus_shifts where group_id in (select id from shift_groups where not is_default);

drop index if exists campus_shifts_group_idx;
drop index if exists campus_shifts_unique_idx;
create unique index if not exists campus_shifts_unique_idx on campus_shifts (campus_id, effective_from, weekdays);

alter table campus_shifts drop constraint if exists campus_shifts_end_ok;
alter table campus_shifts drop column if exists replaces_id;
alter table campus_shifts drop column if exists end_date;
alter table campus_shifts drop column if exists group_id;

drop table if exists shift_groups;

commit;
