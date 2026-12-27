---
route: /t/[tenantSlug]/pm/time
---

# {{ui:modules.pm.time.myTime.title}}

{{ui:modules.pm.time.myTime.title}} is your own week: which work items you spent time on, on which day, and how much.

## Where to find it

In the {{ui:modules.names.PM}} sidebar, click **{{ui:modules.pm.nav.time}}**. You can also start a timer or add time on the [work item](work-item-detail.md) itself.

## Who can use it

| Action | Roles in {{ui:modules.names.PM}} |
| --- | --- |
| Record, change and delete your own time | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}}, {{ui:admin.members.moduleRole.roles.MEMBER}} |
| Submit your week and take it back | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}}, {{ui:admin.members.moduleRole.roles.MEMBER}} |

A {{ui:admin.members.moduleRole.roles.VIEWER}} who clicks **{{ui:modules.pm.nav.time}}** comes to [{{ui:modules.pm.time.totals.title}}](time-totals.md) instead. Nobody can record time for somebody else, and neither an API key nor an agent can record any.

## What it is for

Use it to keep an honest record of your week for your team, for a customer's bill, or to compare with an estimate. Inflect records only what you enter or time yourself.

## What you see

**The week** as a grid, Monday to Sunday. There is a row for each item you spent time on, a column for each day, and the totals. **{{ui:modules.pm.time.myTime.previousWeek}}**, **{{ui:modules.pm.time.myTime.thisWeek}}** and **{{ui:modules.pm.time.myTime.nextWeek}}** move it.

**The week's status,** if your workspace approves weeks: whether it is submitted, approved or returned. A returned week shows the reason.

**The timer.** While yours is on, a bar on every page of the module shows the item, the time so far and **{{ui:modules.pm.time.stopTimer}}**.

## What you can do

**Add time.** Click **{{ui:modules.pm.time.add}}**, or an empty cell of an item you already have. Choose the work item and the date, and write the time as `1h 30m`, `1.5h` or `90m`. A description is optional.

**Use the timer.** On the work item, click **{{ui:modules.pm.time.startTimer}}**, and **{{ui:modules.pm.time.stopTimer}}** when you finish. You have one timer at a time: starting another stops and records the first. A timer under 30 seconds is discarded, and one you forget stops counting at 12 hours.

**Change or delete an entry.** Click its cell. A cell with several entries lists them first.

**Mark it billable.** Tick **{{ui:modules.pm.time.billable}}** in the entry. A new entry starts with the project's own setting.

**Submit your week,** if your workspace approves weeks. Click **{{ui:modules.pm.time.status.submit}}**. **{{ui:modules.pm.time.status.withdraw}}** brings it back until somebody has decided it.

**Use the keyboard.** The arrow keys move between cells, and Enter opens one.

## What happens next

Colleagues see on the work item how much time it took and who spent it. A submitted week goes to the people who approve weeks, and cannot be changed until it is returned or taken back. You are told when it is approved or returned. If you forget, you get one reminder on Monday morning.

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| {{ui:modules.pm.time.myTime.empty}} | You recorded nothing this week | Add time, or look at another week |
| {{ui:modules.pm.time.stopFull.title}} | A day holds at most 24 hours, and the timer does not fit | {{ui:modules.pm.time.stopFull.nothingLeft}} |
| {{ui:modules.pm.time.status.frozen}} | The week is submitted or approved | Take it back, or ask an approver to reopen it |
| {{ui:modules.pm.time.status.timerOn}} | Your timer is on for a day of this week | Stop it, then submit |
| A line above the page that the module can be read but not changed for now | The plan or trial of your organization has run out or is on hold. Your weeks stay here to read | Tell an owner of your organization |
| {{ui:modules.pm.time.myTime.emptyToRead}} | You recorded nothing this week, and nothing can be added now | Look at another week |
| {{ui:modules.pm.time.dialog.invalidDuration}} | The time could not be read | Write it like one of the examples |

## Related

- [{{ui:modules.pm.time.timesheets.title}}](timesheets.md)
- [{{ui:modules.pm.time.totals.title}}](time-totals.md)
