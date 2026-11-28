-- Behaviour checks for migration 11. Leaves NO data behind (everything is rolled back).
-- Run on the TEST project after applying migration 11.
-- "Success. No rows returned." = every check passed. Any error message = a check failed.

begin;

do $$
declare
  y1 int; y2 int; n int;
begin
  insert into academic_years (label, start_date, end_date) values ('ZZ-YE-1', '2090-06-12', '2091-04-23') returning id into y1;
  insert into academic_years (label, start_date, end_date) values ('ZZ-YE-2', '2091-06-12', '2092-04-23') returning id into y2;

  -- 1. A closure can be recorded once per year.
  insert into leave_year_closures (academic_year_id, next_year_id, employees_count, entries_count, days_encashed, days_carried, days_lapsed)
    values (y1, y2, 3, 7, 2, 5.5, 1.25);
  begin
    insert into leave_year_closures (academic_year_id, next_year_id, employees_count, entries_count)
      values (y1, y2, 0, 0);
    raise exception 'TEST FAILED: a year was closed twice';
  exception when unique_violation then null; end;

  -- 2. A year cannot be its own next year.
  begin
    insert into leave_year_closures (academic_year_id, next_year_id, employees_count, entries_count)
      values (y2, y2, 0, 0);
    raise exception 'TEST FAILED: a year was its own next year';
  exception when check_violation then null; end;

  -- 3. A closure record cannot be edited or deleted.
  begin
    update leave_year_closures set days_lapsed = 0 where academic_year_id = y1;
    raise exception 'TEST FAILED: a closure record was edited';
  exception when others then
    if sqlerrm like 'TEST FAILED%' then raise; end if;
  end;
  begin
    delete from leave_year_closures where academic_year_id = y1;
    raise exception 'TEST FAILED: a closure record was deleted';
  exception when others then
    if sqlerrm like 'TEST FAILED%' then raise; end if;
  end;

  -- 4. Row Level Security is on.
  select count(*) into n from pg_class where relname = 'leave_year_closures' and relrowsecurity;
  if n <> 1 then raise exception 'TEST FAILED: row level security is off'; end if;
end $$;

rollback;
