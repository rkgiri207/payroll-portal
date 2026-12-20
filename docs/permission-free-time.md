# Permission free time per month

Each employee gets a monthly amount of permission time (calendar month) that costs nothing. Past it, each permission costs a fixed part of a day.

## Setup order
1. Run `supabase/migrations/202611260029_leave_29_permission_free_time.sql` on the database (rollback is in `supabase/rollback`). Take a fresh backup afterwards.
2. Deploy the code.
3. Attendance > Settings > Permissions: choose the free time (starts as "none", so nothing changes until chosen).

## Settings
- Free permission time per month (none, or an amount such as 1 h 30 min).
- Cost of a permission over the free time (0.5 or 1 day).
- Take it from paid leave first (on), otherwise it is all LOP.
- Most permissions per month, with an on/off switch. When on, employees cannot apply past the limit and see a message.

## Rules
- A permission that starts inside the free time but goes over it is charged the full cost, and the employee sees a warning while applying.
- With less paid leave than the cost (e.g. 0.25), that part is taken from the balance (an ADJUSTMENT ledger entry) and the rest becomes LOP.
- The charge is worked out when the Director approves (approved permissions only). The form warning counts pending and approved.
- Cancelling an approved permission reverses the charge.
- Payroll adds the LOP part as "permissions" in the LOP days, and the Excel LOP details sheet has its own column.
