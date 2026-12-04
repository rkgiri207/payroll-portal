-- Behaviour checks for migration 16. Leaves NO data behind (everything is rolled back).
-- Run on the TEST project after applying migration 16.
-- "Success. No rows returned." = every check passed. Any error message = a check failed.

begin;

do $$
declare emp int; failed boolean; n int;
begin
  insert into employees (employee_code, employee_name, status) values ('P16CHK1', 'Check Sixteen', 'ACTIVE') returning id into emp;

  -- Extra earnings: a positive amount, a name, and one row per person, month and name (ignoring case).
  insert into payroll_extra_earnings (pay_month, pay_year, employee_id, label, amount) values (10, 2090, emp, 'Bonus', 1500.50);
  failed := false;
  begin insert into payroll_extra_earnings (pay_month, pay_year, employee_id, label, amount) values (10, 2090, emp, ' bonus ', 10); exception when unique_violation then failed := true; end;
  if not failed then raise exception 'TEST FAILED: the same earning twice for one person and month was accepted'; end if;
  insert into payroll_extra_earnings (pay_month, pay_year, employee_id, label, amount) values (10, 2090, emp, 'Incentive', 200);
  insert into payroll_extra_earnings (pay_month, pay_year, employee_id, label, amount) values (11, 2090, emp, 'Bonus', 100);
  failed := false;
  begin insert into payroll_extra_earnings (pay_month, pay_year, employee_id, label, amount) values (10, 2090, emp, 'Zero', 0); exception when check_violation then failed := true; end;
  if not failed then raise exception 'TEST FAILED: a zero amount was accepted'; end if;
  failed := false;
  begin insert into payroll_extra_earnings (pay_month, pay_year, employee_id, label, amount) values (10, 2090, emp, '  ', 5); exception when check_violation then failed := true; end;
  if not failed then raise exception 'TEST FAILED: a blank name was accepted'; end if;
  failed := false;
  begin insert into payroll_extra_earnings (pay_month, pay_year, employee_id, label, amount) values (13, 2090, emp, 'Bad month', 5); exception when check_violation then failed := true; end;
  if not failed then raise exception 'TEST FAILED: month 13 was accepted'; end if;

  -- Exclusions: one per person and month, with a reason.
  insert into payroll_month_exclusions (pay_month, pay_year, employee_id, reason) values (10, 2090, emp, 'On long leave');
  failed := false;
  begin insert into payroll_month_exclusions (pay_month, pay_year, employee_id, reason) values (10, 2090, emp, 'again'); exception when unique_violation then failed := true; end;
  if not failed then raise exception 'TEST FAILED: two exclusions for one person and month were accepted'; end if;
  failed := false;
  begin insert into payroll_month_exclusions (pay_month, pay_year, employee_id, reason) values (11, 2090, emp, ' '); exception when check_violation then failed := true; end;
  if not failed then raise exception 'TEST FAILED: an exclusion without a reason was accepted'; end if;

  -- Salary history: always from the first of a month, one row per person and month.
  insert into employee_salary_history (employee_id, effective_month, monthly_gross) values (emp, date '2090-06-01', 20000);
  failed := false;
  begin insert into employee_salary_history (employee_id, effective_month, monthly_gross) values (emp, date '2091-06-15', 21000); exception when check_violation then failed := true; end;
  if not failed then raise exception 'TEST FAILED: a salary effective from the middle of a month was accepted'; end if;
  failed := false;
  begin insert into employee_salary_history (employee_id, effective_month, monthly_gross) values (emp, date '2090-06-01', 22000); exception when unique_violation then failed := true; end;
  if not failed then raise exception 'TEST FAILED: two salaries for one month were accepted'; end if;
  failed := false;
  begin insert into employee_salary_history (employee_id, effective_month, monthly_gross) values (emp, date '2091-06-01', -1); exception when check_violation then failed := true; end;
  if not failed then raise exception 'TEST FAILED: a negative salary was accepted'; end if;

  -- Existing salary rows were given a starting history row (none in a fresh test database, so check the rule on a new one).
  insert into employee_salary_setup (employee_id, monthly_gross, last_working_day) values (emp, 20000, date '2090-12-20');
  select count(*) into n from employee_salary_setup where employee_id = emp and last_working_day = date '2090-12-20';
  if n <> 1 then raise exception 'TEST FAILED: the last working day was not saved'; end if;

  -- People with extras, exclusions or history cannot be deleted.
  failed := false;
  begin delete from employees where id = emp; exception when restrict_violation or foreign_key_violation then failed := true; end;
  if not failed then raise exception 'TEST FAILED: an employee with payroll extras was deleted'; end if;

  if has_table_privilege('anon', 'payroll_extra_earnings', 'select') or has_table_privilege('authenticated', 'employee_salary_history', 'select')
     or has_table_privilege('anon', 'payroll_month_exclusions', 'select') then
    raise exception 'TEST FAILED: the browser roles can read payroll data';
  end if;
end $$;

rollback;
