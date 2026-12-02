-- Behaviour checks for migration 13 (payroll calculator tables). Leaves NO data behind (everything is rolled back).
-- Run on the TEST project after applying migration 13.
-- "Success. No rows returned." = every check passed. Any error message = a check failed.

begin;

do $$
declare n int; emp int; d1 int; failed boolean;
begin
  -- The rules row exists once, with the October workbook's values.
  select count(*) into n from payroll_calc_settings;
  if n <> 1 then raise exception 'TEST FAILED: expected one settings row, got %', n; end if;
  if (select pf_cap from payroll_calc_settings) <> 3000 or (select standard_days from payroll_calc_settings) <> 26 then
    raise exception 'TEST FAILED: default rules are not the workbook values';
  end if;
  insert into payroll_calc_settings (id) values (1) on conflict (id) do nothing;
  select count(*) into n from payroll_calc_settings;
  if n <> 1 then raise exception 'TEST FAILED: re-running changed the settings row count'; end if;

  -- The salary split must total 100%.
  failed := false;
  begin update payroll_calc_settings set basic_pct = 0.6; exception when check_violation then failed := true; end;
  if not failed then raise exception 'TEST FAILED: a split that does not total 100 percent was accepted'; end if;

  -- A second settings row is refused.
  failed := false;
  begin insert into payroll_calc_settings (id) values (2); exception when check_violation then failed := true; end;
  if not failed then raise exception 'TEST FAILED: a second settings row was accepted'; end if;

  -- Slabs must be in order.
  failed := false;
  begin update payroll_calc_settings set pt_slab2_upper = 100, pt_slab1_upper = 200; exception when check_violation then failed := true; end;
  if not failed then raise exception 'TEST FAILED: out-of-order slabs were accepted'; end if;

  -- Salary set-up: one row per employee, never negative.
  insert into employees (employee_code, employee_name, status) values ('PAYCHK1', 'Payroll Check', 'ACTIVE') returning id into emp;
  insert into employee_salary_setup (employee_id, monthly_gross) values (emp, 20000);
  failed := false;
  begin insert into employee_salary_setup (employee_id, monthly_gross) values (emp, 1); exception when unique_violation then failed := true; end;
  if not failed then raise exception 'TEST FAILED: two salary rows for one employee were accepted'; end if;
  failed := false;
  begin update employee_salary_setup set monthly_gross = -1; exception when check_violation then failed := true; end;
  if not failed then raise exception 'TEST FAILED: a negative salary was accepted'; end if;

  -- One OPEN draft per month; a finalised one does not block a new one.
  insert into payroll_drafts (pay_month, pay_year, settings_snapshot) values (10, 2090, '{}'::jsonb) returning id into d1;
  failed := false;
  begin insert into payroll_drafts (pay_month, pay_year, settings_snapshot) values (10, 2090, '{}'::jsonb); exception when unique_violation then failed := true; end;
  if not failed then raise exception 'TEST FAILED: two open drafts for one month were accepted'; end if;
  update payroll_drafts set status = 'FINALISED' where id = d1;
  insert into payroll_drafts (pay_month, pay_year, settings_snapshot) values (10, 2090, '{}'::jsonb);

  -- A line belongs to one draft and one employee once; deleting a draft removes its lines.
  insert into payroll_draft_lines (draft_id, employee_id, employee_code, employee_name, monthly_gross, days_payable, working_days,
      pf_applicable, esi_applicable, basic, da, hra, other_earnings, gross, pf_employee, pf_employer, esi_employee, esi_employer, pt, lop, net)
    values (d1, emp, 'PAYCHK1', 'Payroll Check', 20000, 26, 13, true, true, 10000, 2000, 4000, 4000, 20000, 1440, 1440, 90, 390, 150, 0, 16490);
  failed := false;
  begin
    insert into payroll_draft_lines (draft_id, employee_id, employee_code, employee_name, monthly_gross, days_payable, working_days,
        pf_applicable, esi_applicable, basic, da, hra, other_earnings, gross, pf_employee, pf_employer, esi_employee, esi_employer, pt, lop, net)
      values (d1, emp, 'PAYCHK1', 'Payroll Check', 1, 1, 1, true, true, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1);
  exception when unique_violation then failed := true; end;
  if not failed then raise exception 'TEST FAILED: a duplicate line was accepted'; end if;
  delete from payroll_drafts where id = d1;
  select count(*) into n from payroll_draft_lines where draft_id = d1;
  if n <> 0 then raise exception 'TEST FAILED: deleting a draft left its lines behind'; end if;

  -- An employee with salary set-up or a line cannot be deleted (history is protected).
  failed := false;
  begin delete from employees where id = emp; exception when restrict_violation or foreign_key_violation then failed := true; end;
  if not failed then raise exception 'TEST FAILED: an employee with a salary row was deleted'; end if;

  -- The browser roles cannot read salary data.
  if has_table_privilege('anon', 'employee_salary_setup', 'select') or has_table_privilege('authenticated', 'payroll_draft_lines', 'select') then
    raise exception 'TEST FAILED: the browser roles can read salary data';
  end if;
end $$;

rollback;
