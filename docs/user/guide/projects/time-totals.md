---
route: /t/[tenantSlug]/pm/time/totals
---

# {{ui:modules.pm.time.totals.title}}

{{ui:modules.pm.time.totals.title}} adds up the time everybody recorded over a range of dates, by project, person, work item or week.

## Where to find it

In the {{ui:modules.names.PM}} sidebar, click **{{ui:modules.pm.nav.time}}**, then the **{{ui:modules.pm.time.tabs.totals}}** tab.

## Who can use it

| Action | Roles in {{ui:modules.names.PM}} |
| --- | --- |
| See the totals and export them | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}}, {{ui:admin.members.moduleRole.roles.MEMBER}}, {{ui:admin.members.moduleRole.roles.VIEWER}} |
| See rates and amounts of money | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}} |
| See other people's descriptions in an export | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}} |

## What it is for

Use it to bill a customer, to see where a month went, or to compare projects.

## What you see

**The filters:** the dates, a project, a person, and billable time or not. The page opens on this month up to today.

**{{ui:modules.pm.time.totals.groupBy}}** decides what a row is: a project, a person, a work item or a week.

**The table:**

| Column | What it is |
| --- | --- |
| {{ui:modules.pm.time.totals.col.time}} | All the time of the row |
| {{ui:modules.pm.time.totals.col.billable}} | The part of it that is billable |
| {{ui:modules.pm.time.totals.col.entries}} | How many entries it is made of |
| {{ui:modules.pm.time.totals.col.amount}} | The billable time at its hourly rates. Only for those who may see money |

A line below adds everything up. A timer that is still on is not counted.

## What you can do

- **Change the question.** Choose other dates, a project, a person or a way to add up. A range holds at most 366 days.
- **Export.** Click **{{ui:modules.pm.time.totals.export}}** and choose **{{ui:modules.pm.time.totals.exportAs.csv}}** or **{{ui:modules.pm.time.totals.exportAs.xlsx}}**. The file has one row for each time entry behind the totals, up to 50,000.

## What happens next

An amount uses the project's rate, else the person's, else the workspace's, as it stood on the day of the work. The amounts of an approved week no longer move. {{ui:admin.members.moduleRole.roles.OWNER}} and {{ui:admin.members.moduleRole.roles.ADMIN}} set the rates in the module's settings, under {{ui:modules.pm.settings.nav.timeTracking}}, and for one project on its [own page](project-detail.md).

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| {{ui:modules.pm.time.totals.empty}} | Nobody recorded time in these dates, or the filters leave nothing | Widen them |
| {{ui:modules.pm.time.totals.noCurrency}} | The workspace has not chosen a currency | An {{ui:admin.members.moduleRole.roles.OWNER}} or {{ui:admin.members.moduleRole.roles.ADMIN}} chooses one in the settings |
| A part of a row "with no rate" | Some billable time has no hourly rate | Set a rate for the project, the person or the workspace |
| A message that an export holds at most a number of entries | The range is too long for one file | Export it in parts |

## Related

- [{{ui:modules.pm.time.myTime.title}}](my-time.md)
- [{{ui:modules.pm.time.timesheets.title}}](timesheets.md)
