-- Attendance, migration 15: named shifts (shift groups) per campus, per-employee shift assignments, and shift end dates.
--   * shift_groups: a campus can have several named timetables, for example "Morning A" (the default) and "Morning B".
--   * campus_shifts gets group_id (which timetable it belongs to), end_date (the last day a version applies, so a new
--     version can really replace an old one) and replaces_id (which version it replaced, so removing it can reopen that one).
--   * employee_shift_assignments: which timetable a person follows, permanently from a date or temporarily between two dates.
-- ADDITIVE for data: existing shifts become the campus's default group "Morning A" and behave exactly as before.
-- The only structural change is the unique index on shifts, which now includes the group. Nothing in payroll, payslips,
-- employees, users, leave or attendance events is changed.
-- Requires migrations 01 to 14. Apply to the TEST Supabase project first (kcpaqvuburgehzrdtygk).
-- Idempotent: safe to run twice.

begin;

-- 1. The named timetables of a campus. --------------------------------------------------------------------------
create table if not exists shift_groups (
  id          serial primary key,
  campus_id   integer not null references campuses(id) on delete cascade,
  name        text not null check (nullif(btrim(name), '') is not null and char_length(name) <= 40),
  is_default  boolean not null default false,
  created_at  timestamptz not null default now(),
  created_by  integer references users(id) on delete set null
);
create unique index if not exists shift_groups_name_idx on shift_groups (campus_id, lower(btrim(name)));
create unique index if not exists shift_groups_one_default_idx on shift_groups (campus_id) where is_default;

-- Every campus that already has shifts gets its default group; its shifts join it.
insert into shift_groups (campus_id, name, is_default)
select c.campus_id, 'Morning A', true
  from (select distinct campus_id from campus_shifts) c
 where not exists (select 1 from shift_groups g where g.campus_id = c.campus_id and g.is_default);

-- 2. Shifts: which timetable, the last day, and what they replaced. ----------------------------------------------
alter table campus_shifts add column if not exists group_id integer references shift_groups(id) on delete restrict;
alter table campus_shifts add column if not exists end_date date;
alter table campus_shifts add column if not exists replaces_id integer references campus_shifts(id) on delete set null;

update campus_shifts s set group_id = g.id
  from shift_groups g
 where s.group_id is null and g.campus_id = s.campus_id and g.is_default;

alter table campus_shifts alter column group_id set not null;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'campus_shifts_end_ok') then
    alter table campus_shifts add constraint campus_shifts_end_ok check (end_date is null or end_date >= effective_from);
  end if;
end $$;

-- A shift is unique per timetable (two timetables may start on the same date with the same days).
drop index if exists campus_shifts_unique_idx;
create unique index if not exists campus_shifts_unique_idx on campus_shifts (group_id, effective_from, weekdays);
create index if not exists campus_shifts_group_idx on campus_shifts (group_id, effective_from desc);

-- A new shift without a group joins the campus's default group (created on the spot if the campus has none), and a
-- shift can only belong to a group of its own campus. This keeps older code and scripts that insert shifts working.
create or replace function campus_shift_group_guard() returns trigger
language plpgsql set search_path = public as $$
declare gid integer; gcampus integer;
begin
  if new.group_id is null then
    select id into gid from shift_groups where campus_id = new.campus_id and is_default;
    if gid is null then
      insert into shift_groups (campus_id, name, is_default) values (new.campus_id, 'Morning A', true) returning id into gid;
    end if;
    new.group_id := gid;
  end if;
  select campus_id into gcampus from shift_groups where id = new.group_id;
  if gcampus is distinct from new.campus_id then
    raise exception 'a shift must belong to a shift group of its own campus';
  end if;
  return new;
end $$;
drop trigger if exists campus_shifts_group_guard on campus_shifts;
create trigger campus_shifts_group_guard before insert or update of group_id, campus_id on campus_shifts
  for each row execute function campus_shift_group_guard();

-- 3. Who follows which timetable. -------------------------------------------------------------------------------
-- A PERMANENT row applies from its start date until it is closed by a later permanent one (then it has an end date too).
-- A TEMPORARY row always has an end date and overrides the permanent ones between those dates. Nobody with no row
-- follows their campus's default group.
create table if not exists employee_shift_assignments (
  id           serial primary key,
  employee_id  integer not null references employees(id) on delete restrict,
  group_id     integer not null references shift_groups(id) on delete restrict,
  start_date   date not null,
  end_date     date,
  kind         text not null default 'PERMANENT' check (kind in ('PERMANENT', 'TEMPORARY')),
  note         text,
  created_at   timestamptz not null default now(),
  created_by   integer references users(id) on delete set null,
  constraint employee_shift_assignments_dates_ok check (end_date is null or end_date >= start_date),
  constraint employee_shift_assignments_temporary_ok check (kind <> 'TEMPORARY' or end_date is not null)
);
create index if not exists employee_shift_assignments_employee_idx on employee_shift_assignments (employee_id, start_date desc);
create index if not exists employee_shift_assignments_group_idx on employee_shift_assignments (group_id);
create unique index if not exists employee_shift_assignments_open_start_idx on employee_shift_assignments (employee_id, start_date) where kind = 'PERMANENT' and end_date is null;

-- 4. Row Level Security: no browser access. -----------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['shift_groups', 'employee_shift_assignments'] loop
    execute format('alter table %I enable row level security', t);
    execute format('revoke all on table %I from anon, authenticated', t);
    execute format('drop policy if exists "no browser access" on %I', t);
    execute format(
      'create policy "no browser access" on %I for all to anon, authenticated using (false) with check (false)', t);
  end loop;
end $$;

revoke all on sequence shift_groups_id_seq               from anon, authenticated;
revoke all on sequence employee_shift_assignments_id_seq from anon, authenticated;

commit;
