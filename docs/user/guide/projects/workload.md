---
route: /t/[tenantSlug]/pm/workload
---

# {{ui:modules.pm.workload.title}}

{{ui:modules.pm.workload.title}} compares the work each person has with the hours they can work, week by week. It is also where you record your time off.

## Where to find it

In the {{ui:modules.names.PM}} sidebar, click **{{ui:modules.pm.nav.workload}}**. Your own two weeks are also on [My work](my-work.md).

## Who can use it

| Action | Roles in {{ui:modules.names.PM}} |
| --- | --- |
| See everybody's weeks | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}}, {{ui:admin.members.moduleRole.roles.MEMBER}}, {{ui:admin.members.moduleRole.roles.VIEWER}} |
| Record your own time off | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}}, {{ui:admin.members.moduleRole.roles.MEMBER}}, {{ui:admin.members.moduleRole.roles.VIEWER}} |
| Record somebody else's time off, and set how many hours people work | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}} |

Everybody who sees this page sees the dates and hours of time off. Only the person and the module's Owners and Admins see its type.

## What it is for

Use it before you promise a date: who has too much, who has room, and who is away. It counts estimates in hours. It does not measure how hard anybody works.

## What you see

**{{ui:modules.pm.workload.mine.heading}}:** your hours a week, and a month's calendar with your time off and the holidays.

**{{ui:modules.pm.workload.grid.heading}}:** a row for each person and a column for each week. Each cell shows the hours of work in that week and the hours the person can work. **Over by** means there is more work than time. The row **{{ui:modules.pm.workload.grid.unassigned}}** holds work that nobody has. Somebody marked **{{ui:modules.pm.workload.grid.inactive}}** or **{{ui:modules.pm.workload.grid.noSeat}}** cannot open their work now: give it to somebody else.

**{{ui:modules.pm.workload.grid.figures}}:** what the weeks cannot show, because an item has no dates, no estimate, or an estimate in points.

An item counts with the hours that are left of its estimate, spread over the working days between its dates. Overdue work counts on the next working day.

## What you can do

**Record time off.** Click **{{ui:modules.pm.workload.timeOff.add}}**. Choose the dates, the type, and whole days or some hours. Weekends and holidays are left out for you. Click a day in the calendar later to change or remove it. Nobody has to approve it.

**Look at one week of a person.** Click the cell. You see the items that fill it.

**Take work off a week that is too full.** In the same panel, if your role may change work items, **{{ui:modules.pm.workload.rebalance.heading}}** suggests who else has room, and which later dates would fit. Choose one, check what it changes, and confirm. Nothing changes before that.

**Look at other weeks** with **{{ui:modules.pm.workload.grid.previous}}**, **{{ui:modules.pm.workload.grid.thisWeek}}** and **{{ui:modules.pm.workload.grid.next}}**.

**Filter** by people, project, team or recipient list, or show only people with too much.

## What happens next

A change to an item's assignee, dates or estimate shows here at once. Time off lowers the hours you can work in that week. It moves no work and is not sent to your calendar. If somebody else records time off for you, you are told.

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| {{ui:modules.pm.workload.grid.filteredEmpty}} | Your filters leave nobody | Clear a filter |
| {{ui:modules.pm.workload.grid.tooLarge}} | There is too much work to add up at once | Filter by team or project |
| {{ui:modules.pm.workload.cell.empty}} | The person's work has no dates in this week, or no estimate in hours | Look at **{{ui:modules.pm.workload.grid.figures}}** |
| {{ui:modules.pm.workload.rebalance.assignNone}} | Everybody else is full | Move the dates, or make the work smaller |
| {{ui:modules.pm.workload.dialog.previewNone}} | You chose only weekends or holidays | Choose other dates |

## Related

- [{{ui:modules.pm.time.myTime.title}}](my-time.md)
- [{{ui:modules.pm.analytics.title}}](analytics.md)
- [My work](my-work.md)
