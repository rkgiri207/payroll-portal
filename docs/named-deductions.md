# Named other deductions (payroll calculator)

Salary advance, fine, loan recovery and so on, each with its own name, for one person in one pay month.

## Setup order
1. Run `supabase/migrations/202611260030_payroll_30_named_deductions.sql` on the database (rollback is in `supabase/rollback`). Take a fresh backup afterwards.
2. Deploy the code.
3. Open the payroll sheet, click the pencil on a person, and use the **Deductions** tab (Director only, while the month is a draft).

## How it works
- Each named deduction adds into the person's "Other deductions" on the sheet, and net pay is worked out again. The "Other deductions" total is still the number that reduces net pay.
- Anything typed into "Other deductions" on the This month tab without a name stays as "not named". The total can't be set lower than the named deductions.
- Named deductions are kept by month and person, so generating the month again keeps them.
- The draft Excel file has an "Other deductions" sheet listing each named deduction and any part with no name.
- The wage slip lists each named deduction on its own row (the unnamed part as "Others"). The names are saved with the record when the month is finalised, so they show only for months finalised after this was deployed.
