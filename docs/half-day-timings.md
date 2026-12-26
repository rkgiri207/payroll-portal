# Half-day timings

Shorter hours for one date or a few, at one or more campuses. The normal timings come back by themselves afterwards.

## Setup order
1. Run `supabase/migrations/202611260032_attendance_32_half_day_timings.sql` on the database (rollback is in `supabase/rollback`). Take a fresh backup afterwards.
2. Deploy the code.
3. Attendance > Shifts > **Half-day timings** (Director only). Choose the campuses, the first and last date, and the times (filled in from the shift in use). Press **Check**, read the summary, then **Apply half day**.

## How it works
- It is saved as an ordinary shift of each timetable of the campus, with an end date, marked as a half day. The normal shift is never touched: on those dates the later-starting half-day shift is the one that applies, and the day after the last date the normal shift applies again.
- Check-ins, late marks, "who is expected" and alerts all follow the half-day times on those dates. Past check-ins keep the times they were judged against.
- Only the weekdays that are school days of the timetable are covered, so a Sunday inside the range does not become a working day. Holidays still win.
- On those dates morning and afternoon half-day leave are refused with a clear message; full-day leave and permission stay available. Half-day leave already approved or pending is kept.
- It cannot be saved when: the first date is in the past, the normal timings change inside the dates (add it in two parts), or the campus already has half-day timings overlapping those dates.
- Remove a half day that has not started with the bin icon on its row in the Shifts list (once it has started it is history).
