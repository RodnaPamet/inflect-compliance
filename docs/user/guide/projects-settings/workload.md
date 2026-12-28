---
route: /t/[tenantSlug]/admin/pm/workload
---

# Workload settings

This page holds how many hours a week people work, and lets you record time off for them.

## Where to find it

On the {{ui:modules.names.PM}} home page, click **{{ui:modules.pm.workItems.myWork.settings}}**. On the {{ui:modules.pm.settings.sections.workload.title}} card, click **{{ui:modules.pm.settings.sections.workload.open}}**.

## Who can use it

| Action | Roles in {{ui:modules.names.PM}} |
| --- | --- |
| Change hours, and record time off for others | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}} |

Everybody records their own time off on the [{{ui:modules.pm.workload.title}}](../projects/workload.md) page.

## What it is for

The workload compares work with hours. It is right only if Inflect knows who works part time.

## What you see

**{{ui:modules.pm.settings.workload.default.heading}}:** the hours of everybody who has none of their own. It begins at 40.

**{{ui:modules.pm.settings.workload.members.heading}}:** each member with the hours of this week, the calendar they count on, and the next change.

**{{ui:modules.pm.settings.workload.timeOff.heading}}:** a month's calendar of the member you choose, with the type of each absence. Only the module's Owners and Admins and the person see the type, so treat it with care: a day marked {{ui:modules.pm.workload.timeOff.type.SICK}} says something about a person's health.

## What you can do

- **Set the default.** Write it as `40h` or `37h 30m`, up to 100 hours, and click **{{ui:modules.pm.settings.workload.default.save}}**.
- **Give a member other hours.** Click **{{ui:modules.pm.settings.workload.members.change}}**. Choose the Monday it starts, the hours, and the calendar whose holidays the person has.
- **Take back a change that has not begun** with **{{ui:modules.pm.settings.workload.members.removeNext}}**.
- **Record time off for somebody.** Choose the member under **{{ui:modules.pm.settings.workload.timeOff.heading}}**.

## What happens next

Weeks before the change keep the old hours. When you record or change somebody's time off, they are told, without its type.

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| {{ui:modules.pm.settings.workload.capacity.notMonday}} | Hours change with the week | Choose a Monday |
| {{ui:modules.pm.settings.workload.default.invalid}} | The hours could not be read, or are too many | Write them like the example |

## Related

- [{{ui:modules.pm.workload.title}}](../projects/workload.md)
- [{{ui:modules.pm.settings.workingCalendars.title}}](working-calendars.md)
