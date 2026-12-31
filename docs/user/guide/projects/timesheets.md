---
route: /t/[tenantSlug]/pm/time/timesheets
---

# {{ui:modules.pm.time.timesheets.title}}

The {{ui:modules.pm.time.timesheets.title}} page is where the weeks of time that members submitted are approved or returned.

## Where to find it

In the {{ui:modules.names.PM}} sidebar, click **{{ui:modules.pm.nav.time}}**, then the **{{ui:modules.pm.time.tabs.timesheets}}** tab.

## Who can use it

| Action | Roles in {{ui:modules.names.PM}} |
| --- | --- |
| See the submitted weeks, approve, return and reopen them | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}} |

Nobody can decide their own week, whatever their role. So a workspace needs two people who approve if both record time.

Weeks can be submitted only while an {{ui:admin.members.moduleRole.roles.OWNER}} or {{ui:admin.members.moduleRole.roles.ADMIN}} has turned on {{ui:modules.pm.settings.timeTracking.approvalRequired}} in the module's settings, under {{ui:modules.pm.settings.nav.timeTracking}}.

## What it is for

Use it to check hours before they are billed or reported, and to close each week.

## What you see

Two lists:

| List | What is in it |
| --- | --- |
| {{ui:modules.pm.time.timesheets.pending}} | {{ui:modules.pm.time.timesheets.descriptionPending}} |
| {{ui:modules.pm.time.timesheets.decided}} | {{ui:modules.pm.time.timesheets.descriptionDecided}} |

Each row names the person and the week, with its time, how much of it is billable, and when it was submitted.

## What you can do

- **Read a week.** Click its row. It opens at the side with every entry, by day and work item.
- **Approve it.** Click **{{ui:modules.pm.time.timesheets.approve}}**.
- **Return it.** Click **{{ui:modules.pm.time.timesheets.return}}** and say what to change. Only the member sees the reason.
- **Reopen an approved week.** Click **{{ui:modules.pm.time.timesheets.reopen}}** and say why. The member can then change it and submit it again.

## What happens next

The member is told of the decision. An approved week can no longer be changed, and its amounts keep the rates in force on the day you approved it, even if a rate is changed later. A reopened week is priced again.

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| {{ui:modules.pm.time.timesheets.emptyPending}} | Everything is decided, or nobody has submitted a week | Nothing |
| {{ui:modules.pm.time.timesheets.emptyDecided}} | No week was approved or returned lately | Nothing |
| No buttons on a week | It is your own | Ask another {{ui:admin.members.moduleRole.roles.OWNER}} or {{ui:admin.members.moduleRole.roles.ADMIN}} |
| {{ui:modules.pm.time.timesheets.explanationRequired}} | A return needs a reason | Write one |

## Related

- [{{ui:modules.pm.time.myTime.title}}](my-time.md)
- [{{ui:modules.pm.time.totals.title}}](time-totals.md)
