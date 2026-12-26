---
route: /t/[tenantSlug]/admin/pm/working-calendars
---

# {{ui:modules.pm.settings.workingCalendars.title}}

A working calendar says which days are working days. This page holds the workspace's calendar and leads to those of the teams.

## Where to find it

On the {{ui:modules.names.PM}} home page, click **{{ui:modules.pm.workItems.myWork.settings}}**. On the {{ui:modules.pm.settings.sections.workingCalendars.title}} card, click **{{ui:modules.pm.settings.sections.workingCalendars.open}}**.

## Who can use it

| Action | Roles in {{ui:modules.names.PM}} |
| --- | --- |
| Change the calendars | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}} |

## What it is for

Inflect counts working days when it plans the timeline, gives a review step its due day, shares out the hours of the workload, and measures how long work took. A holiday it does not know makes all of these wrong by a day.

## What you see

**{{ui:modules.pm.settings.workingCalendars.workspaceHeading}}:** its name, its time zone, the working weekdays and the holidays.

**{{ui:modules.pm.settings.workingCalendars.teamsHeading}}:** each team, and whether it has a calendar of its own.

Until somebody saves it, the workspace counts Monday to Friday and has no holidays.

## What you can do

- **Set the week.** Choose the days under **{{ui:modules.pm.settings.workingCalendars.workingWeekdays}}** and the **{{ui:modules.pm.settings.workingCalendars.timeZone}}**, then click **{{ui:modules.pm.settings.workingCalendars.save}}**.
- **Add a holiday.** Give the date and the name, and click **{{ui:modules.pm.settings.workingCalendars.addHoliday}}**.
- **Bring this year's holidays to the next year.** Click the button that copies them. Then check the ones whose date moves each year, such as Easter.
- **Give a team its own.** Click the [team](working-calendar.md).

## What happens next

Everything that is worked out from working days follows the new calendar. Dates that people entered, and due dates that were already set, do not move.

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| {{ui:modules.pm.settings.workingCalendars.noHolidays}} | Every working weekday counts | Add your public holidays |
| {{ui:modules.pm.settings.workingCalendars.weekdaysRequired}} | A week needs a working day | Choose one |
| {{ui:modules.pm.settings.workingCalendars.nothingToCopy}} | The next year has them all | Nothing |

## Related

- [A team's working calendar](working-calendar.md)
- [{{ui:modules.pm.workload.title}}](../projects/workload.md)
