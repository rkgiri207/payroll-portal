-- Behaviour checks for migration 14 (bank details). Leaves NO data behind (everything is rolled back).
-- Run on the TEST project after applying migration 14.
-- "Success. No rows returned." = every check passed. Any error message = a check failed.

begin;

do $$
declare emp int; failed boolean;
begin
  insert into employees (employee_code, employee_name, status) values ('BANKCHK1', 'Bank Check', 'ACTIVE') returning id into emp;
  insert into employee_bank_details (employee_id, account_number, ifsc) values (emp, '50100000009999', 'HDFC0000099');

  -- One bank row per employee.
  failed := false;
  begin insert into employee_bank_details (employee_id, account_number, ifsc) values (emp, '12345', 'SBIN0000001'); exception when unique_violation then failed := true; end;
  if not failed then raise exception 'TEST FAILED: two bank rows for one employee were accepted'; end if;

  -- Account numbers are digits only, 5 to 20 long.
  failed := false;
  begin update employee_bank_details set account_number = '12AB45'; exception when check_violation then failed := true; end;
  if not failed then raise exception 'TEST FAILED: a non-numeric account number was accepted'; end if;
  failed := false;
  begin update employee_bank_details set account_number = '1234'; exception when check_violation then failed := true; end;
  if not failed then raise exception 'TEST FAILED: a too-short account number was accepted'; end if;

  -- IFSC: four capital letters, a zero, then six letters or digits.
  failed := false;
  begin update employee_bank_details set ifsc = 'hdfc0000099'; exception when check_violation then failed := true; end;
  if not failed then raise exception 'TEST FAILED: a lower-case IFSC was accepted'; end if;
  failed := false;
  begin update employee_bank_details set ifsc = 'HDFC1000099'; exception when check_violation then failed := true; end;
  if not failed then raise exception 'TEST FAILED: an IFSC without the zero was accepted'; end if;

  -- An employee with bank details cannot be deleted.
  failed := false;
  begin delete from employees where id = emp; exception when restrict_violation or foreign_key_violation then failed := true; end;
  if not failed then raise exception 'TEST FAILED: an employee with bank details was deleted'; end if;

  -- The browser roles cannot read bank details.
  if has_table_privilege('anon', 'employee_bank_details', 'select') or has_table_privilege('authenticated', 'employee_bank_details', 'select') then
    raise exception 'TEST FAILED: the browser roles can read bank details';
  end if;
end $$;

rollback;
