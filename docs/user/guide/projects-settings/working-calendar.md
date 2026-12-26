---
route: /t/[tenantSlug]/admin/pm/working-calendars/[teamId]
---

# A team's working calendar

This page gives one team working days of its own.

## Where to find it

On the {{ui:modules.names.PM}} home page, click **{{ui:modules.pm.workItems.myWork.settings}}**. On the {{ui:modules.pm.settings.sections.workingCalendars.title}} card, click **{{ui:modules.pm.settings.sections.workingCalendars.open}}**. Then click the team.

## Who can use it

| Action | Roles in {{ui:modules.names.PM}} |
| --- | --- |
| Change it | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}} |

## What it is for

Use it for a team in another country, or one that works on other weekdays. If a team works on the same days as everybody else, leave it on the workspace's calendar, so that a holiday has to be added only once.

## What you see

Either a line that the team uses the workspace's calendar, or the team's own calendar with its time zone, weekdays and holidays.

## What you can do

- **Start one.** Click **{{ui:modules.pm.settings.workingCalendars.giveOwn}}**.
- **Fill it.** Change the weekdays and the time zone, and add holidays as in the [workspace's calendar](working-calendars.md). **{{ui:modules.pm.settings.workingCalendars.copyWorkspace}}** brings over the ones you have.
- **Give it up.** Click **{{ui:modules.pm.settings.workingCalendars.useWorkspace}}**. The team's own holidays are deleted. You can undo this for a few seconds.

## What happens next

The team's work items count on its own calendar from now on. The workspace's holidays no longer apply to them.

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| {{ui:modules.pm.settings.workingCalendars.teamUsesWorkspaceHeading}} | The team has no calendar of its own | Nothing, unless its days differ |
| {{ui:modules.pm.settings.workingCalendars.loadFailed}} | The calendar could not be read | Reload the page |

## Related

- [{{ui:modules.pm.settings.workingCalendars.title}}](working-calendars.md)
- [{{ui:modules.pm.settings.teams.title}}](teams.md)
