# H.M. WhatsApp alerts

Each campus can have a Head Master (H.M.) number (Attendance setup, Campuses). That H.M. gets, for their own campus only:
a new leave request, a new permission request, and what the Director decided. Information only: **no Approve or Reject buttons**.
The Director's messages are unchanged. A campus with no number sends nothing.

## Setup order
1. Run `supabase/migrations/202611260026_leave_26_hm_alerts.sql` on the TEST project first (rollback: `supabase/rollback/202611260026_leave_26_hm_alerts.down.sql`).
2. In Meta (WhatsApp Manager, Message templates) create the four NEW templates below. Category Utility, language English. Never edit the existing ones.
3. Wait until Meta shows each as Approved, then set the H.M. number on the campus.

Until a template is approved, sending that message fails and shows in the failed-messages list; nothing else is affected.

## Templates (names are fixed in the code)
| Name | Text | Sample values |
|---|---|---|
| `hm_leave_request` | Leave request for your information: {{1}} (ID {{2}}) at {{3}} has asked for {{4}} on {{5}} ({{6}}). Reason: {{7}}. The Director will decide. This is an automated alert. | Asha Rao; T001; Main Campus; Casual Leave; 07 Sep 2026 to 08 Sep 2026; 2 days: 2 paid, 0 without pay; Family function |
| `hm_permission_request` | Permission request for your information: {{1}} (ID {{2}}) at {{3}} has asked for permission on {{4}} from {{5}} to {{6}} ({{7}}). Reason: {{8}}. The Director will decide. This is an automated alert. | Asha Rao; T001; Main Campus; 07 Sep 2026; 10:00 AM; 11:00 AM; 60 minutes; Doctor appointment |
| `hm_leave_outcome` | Leave update: the {{1}} request of {{2}} (ID {{3}}) at {{4}} for {{5}} was {{6}}. {{7}} This is an automated message. | Casual Leave; Asha Rao; T001; Main Campus; 07 Sep 2026 to 08 Sep 2026; approved; All days are paid. |
| `hm_permission_outcome` | Permission update: the permission request of {{1}} (ID {{2}}) at {{3}} for {{4}} from {{5}} to {{6}} was {{7}}. {{8}} This is an automated message. | Asha Rao; T001; Main Campus; 07 Sep 2026; 10:00 AM; 11:00 AM; approved; No further action is needed. |

No buttons on any of them.
