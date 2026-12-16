# "Not marked yet" alert for the Director

Once a working day, at the time set in Settings (Director alerts, "Who has not checked in"), the Director gets one WhatsApp message
listing who has not checked IN, grouped by campus (at most 8 names, then "and N more"). Nothing is sent when everyone has.
Works in every alert mode. It starts **Off**.

Not listed: people on approved full-day leave, people on approved morning half-day leave before the afternoon start plus grace,
people with an approved permission that has not ended yet, holidays and weekly offs. Sent only in the 90 minutes after the chosen time.

## Setup order
1. Run `supabase/migrations/202611260028_attendance_28_unmarked_alert.sql` on the TEST project first (rollback: `supabase/rollback/202611260028_attendance_28_unmarked_alert.down.sql`).
2. In Meta (WhatsApp Manager, Message templates) create the NEW template below. Category Utility, language English, no buttons. Never edit existing ones.
3. When Meta shows it as Approved, choose a time in Settings.

| Name | Text | Sample values |
|---|---|---|
| `attendance_unmarked` | Not marked yet: as of {{1}} on {{2}}, {{3}} employees have not checked IN: {{4}}. Please review: {{5}}. This is an automated alert. | 10:00 AM; 02 Mar 2026; 3; Main Campus: Asha Rao, Ravi Kumar; North Campus: Meena Devi; https://example.com/attendance |
