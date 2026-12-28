---
route: /t/[tenantSlug]/admin/pm/calendar-sync
---

# Calendar sync settings

This page says whether members may put their work into their own Google or Outlook calendar.

## Where to find it

On the {{ui:modules.names.PM}} home page, click **{{ui:modules.pm.workItems.myWork.settings}}**. On the {{ui:modules.pm.settings.sections.calendarSync.title}} card, click **{{ui:modules.pm.settings.sections.calendarSync.open}}**.

## Who can use it

| Action | Roles in {{ui:modules.names.PM}} |
| --- | --- |
| Allow calendar sync, or stop it | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}} |

The page works only where whoever runs your Inflect installation has switched calendar sync on.

## What it is for

Some people live in their calendar. With this switch on, each member can choose to see their open items there. Nobody's calendar is connected for them.

## What you see

**{{ui:modules.pm.calendarSync.settings.switchHeading}}:** the switch, and how many members have connected a Google and an Outlook calendar. You do not see whose.

**{{ui:modules.pm.calendarSync.settings.microsoftHeading}}:** whether your organisation's Microsoft administrator has allowed calendar access.

## What you can do

- **Allow it.** Turn on **{{ui:modules.pm.calendarSync.settings.allow}}**.
- **Allow Outlook too.** An administrator of your Microsoft directory gives this permission once for everybody, on the page that **{{ui:modules.pm.calendarSync.settings.openIntegrations}}** opens.
- **Stop it.** Turn the switch off.

## What happens next

Each member connects their own calendar under [{{ui:modules.pm.inbox.preferences.title}}](../projects/notification-preferences.md). Only titles, dates and links of their open items and their projects' milestones leave Inflect. If you turn the switch off, those events are removed from everybody's calendar; the compliance deadlines a member has there stay.

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| {{ui:modules.pm.calendarSync.settings.closed}} | The installation has not switched it on | Ask whoever runs it |
| {{ui:modules.pm.calendarSync.settings.providerMissing}} | The installation is not set up for Google or Microsoft | Ask whoever runs it |
| {{ui:modules.pm.calendarSync.settings.microsoftNotGranted}} | Google can work, Outlook cannot | Ask your Microsoft administrator |

## Related

- [{{ui:modules.pm.inbox.preferences.title}}](../projects/notification-preferences.md)
