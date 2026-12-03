-- Behaviour checks for migration 15 (shift groups). Leaves NO data behind (everything is rolled back).
-- Run on the TEST project after applying migration 15.
-- "Success. No rows returned." = every check passed. Any error message = a check failed.

begin;

do $$
declare c1 int; c2 int; g_default int; g_b int; s1 int; s2 int; e1 int; n int; failed boolean; gid int;
begin
  insert into campuses (code, name) values ('GRPCHK1', 'Group Check One') returning id into c1;
  insert into campuses (code, name) values ('GRPCHK2', 'Group Check Two') returning id into c2;

  -- A shift added with no group joins the campus's default group, which is created on the spot.
  insert into campus_shifts (campus_id, login_time, logout_time, weekdays, effective_from)
    values (c1, '09:00', '17:00', array[1,2,3,4,5]::smallint[], date '2090-01-01') returning id, group_id into s1, g_default;
  select count(*) into n from shift_groups where campus_id = c1 and is_default and name = 'Morning A' and id = g_default;
  if n <> 1 then raise exception 'TEST FAILED: the default group was not created for a campus with a first shift'; end if;

  -- A second group, with the same dates and days as the first, is allowed.
  insert into shift_groups (campus_id, name) values (c1, 'Morning B') returning id into g_b;
  insert into campus_shifts (campus_id, group_id, login_time, logout_time, weekdays, effective_from)
    values (c1, g_b, '10:00', '18:30', array[1,2,3,4,5]::smallint[], date '2090-01-01') returning id into s2;

  -- ...but the same days and date twice in one group is not.
  failed := false;
  begin
    insert into campus_shifts (campus_id, group_id, login_time, logout_time, weekdays, effective_from)
      values (c1, g_b, '11:00', '19:00', array[1,2,3,4,5]::smallint[], date '2090-01-01');
  exception when unique_violation then failed := true; end;
  if not failed then raise exception 'TEST FAILED: a duplicate shift in one group was accepted'; end if;

  -- Group names are unique per campus, ignoring case; another campus may reuse a name.
  failed := false;
  begin insert into shift_groups (campus_id, name) values (c1, ' morning b '); exception when unique_violation then failed := true; end;
  if not failed then raise exception 'TEST FAILED: a duplicate group name was accepted'; end if;
  insert into shift_groups (campus_id, name) values (c2, 'Morning B');

  -- Only one default group per campus.
  failed := false;
  begin insert into shift_groups (campus_id, name, is_default) values (c1, 'Another default', true); exception when unique_violation then failed := true; end;
  if not failed then raise exception 'TEST FAILED: a second default group was accepted'; end if;

  -- A shift cannot join a group of another campus.
  select id into gid from shift_groups where campus_id = c2 limit 1;
  failed := false;
  begin
    insert into campus_shifts (campus_id, group_id, login_time, logout_time, weekdays, effective_from)
      values (c1, gid, '09:00', '17:00', array[1]::smallint[], date '2091-01-01');
  exception when raise_exception then failed := true; end;
  if not failed then raise exception 'TEST FAILED: a shift joined a group of another campus'; end if;

  -- The last day cannot be before the first.
  failed := false;
  begin update campus_shifts set end_date = date '2089-12-31' where id = s1; exception when check_violation then failed := true; end;
  if not failed then raise exception 'TEST FAILED: an end date before the start date was accepted'; end if;
  update campus_shifts set end_date = date '2090-06-30', replaces_id = null where id = s1;

  -- A group with shifts cannot be deleted.
  failed := false;
  begin delete from shift_groups where id = g_b; exception when restrict_violation or foreign_key_violation then failed := true; end;
  if not failed then raise exception 'TEST FAILED: a group with shifts was deleted'; end if;

  -- Assignments: dates in order, one open-ended row per start day, and the employee cannot be deleted.
  insert into employees (employee_code, employee_name, status) values ('GRPCHKE1', 'Group Check', 'ACTIVE') returning id into e1;
  insert into employee_shift_assignments (employee_id, group_id, start_date) values (e1, g_b, date '2090-02-01');
  failed := false;
  begin insert into employee_shift_assignments (employee_id, group_id, start_date) values (e1, g_default, date '2090-02-01'); exception when unique_violation then failed := true; end;
  if not failed then raise exception 'TEST FAILED: two open-ended assignments on one day were accepted'; end if;
  failed := false;
  begin insert into employee_shift_assignments (employee_id, group_id, start_date, kind) values (e1, g_default, date '2090-04-01', 'TEMPORARY'); exception when check_violation then failed := true; end;
  if not failed then raise exception 'TEST FAILED: a temporary assignment without an end date was accepted'; end if;
  insert into employee_shift_assignments (employee_id, group_id, start_date, end_date, kind) values (e1, g_default, date '2090-02-01', date '2090-02-10', 'TEMPORARY');
  failed := false;
  begin insert into employee_shift_assignments (employee_id, group_id, start_date, end_date) values (e1, g_b, date '2090-03-10', date '2090-03-01'); exception when check_violation then failed := true; end;
  if not failed then raise exception 'TEST FAILED: an assignment ending before it starts was accepted'; end if;
  failed := false;
  begin delete from employees where id = e1; exception when restrict_violation or foreign_key_violation then failed := true; end;
  if not failed then raise exception 'TEST FAILED: an employee with a shift assignment was deleted'; end if;
  failed := false;
  begin delete from shift_groups where id = g_b; exception when restrict_violation or foreign_key_violation then failed := true; end;
  if not failed then raise exception 'TEST FAILED: a group with assignments was deleted'; end if;

  -- The browser roles cannot read any of it.
  if has_table_privilege('anon', 'shift_groups', 'select') or has_table_privilege('authenticated', 'employee_shift_assignments', 'select') then
    raise exception 'TEST FAILED: the browser roles can read the shift tables';
  end if;
end $$;

rollback;
