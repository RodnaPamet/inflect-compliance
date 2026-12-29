---
route: /t/[tenantSlug]/pm/inbox/notification-preferences
---

# {{ui:modules.pm.inbox.preferences.title}} in {{ui:modules.names.PM}}

This page decides which notifications of the project module reach you, and how: in the bell, by email at once, or in a daily email. Where your workspace offers it, you also connect your own calendar and your Slack account from here.

## Where to find it

In the {{ui:modules.names.PM}} sidebar, click **{{ui:modules.pm.nav.inbox}}**, then **{{ui:modules.pm.inbox.preferencesLink}}**.

## Who can use it

| Action | Roles in {{ui:modules.names.PM}} |
| --- | --- |
| Set your own preferences | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}}, {{ui:admin.members.moduleRole.roles.MEMBER}}, {{ui:admin.members.moduleRole.roles.VIEWER}} |

Nobody can set somebody else's. An Owner or Admin of the workspace can turn a kind of notification off for everyone, or turn all email off, on the workspace's [{{ui:admin.notifications.title}}](../admin/notifications.md) page.

## What it is for

Use it when you get too much, or miss something.

## What you see

**The table** has a row for each kind of notification and two columns:

| Column | What it does |
| --- | --- |
| {{ui:modules.pm.inbox.preferences.col.inApp}} | Whether it appears in your {{ui:modules.pm.nav.inbox}} |
| {{ui:modules.pm.inbox.preferences.col.email}} | {{ui:modules.pm.inbox.preferences.email.OFF}}, {{ui:modules.pm.inbox.preferences.email.IMMEDIATE}} or {{ui:modules.pm.inbox.preferences.email.DAILY}}. Not every kind offers all three |

{{ui:modules.pm.inbox.preferences.immediateHelp}}

{{ui:modules.pm.inbox.preferences.digestHelp}}

**{{ui:modules.pm.calendarSync.member.heading}}** is shown where whoever runs your Inflect installation has made it available. It puts your open items and your projects' milestones into the calendar Inflect, which Inflect makes for you in {{ui:modules.pm.calendarSync.member.google}} or {{ui:modules.pm.calendarSync.member.microsoft}}. {{ui:modules.pm.calendarSync.member.whatLeaves}} If your compliance deadlines go to your calendar too, it is the same calendar and the same connection.

**{{ui:modules.pm.chat.accounts.open}}** leads to your [Slack account](linked-accounts.md), where Slack is available.

## What you can do

- **Change a kind.** Switch the bell on or off, or choose another email setting. It is saved at once.
- **Go back.** Click **{{ui:modules.pm.inbox.preferences.reset}}** on a row you changed.
- **Connect your calendar.** Choose your provider and allow access there. If Inflect has a calendar in your account already, for your deadlines, click the button that adds your items to it: you do not sign in again. An Owner or Admin of the module must have turned calendar sync on first.
- **Move an item in your calendar.** {{ui:modules.pm.calendarSync.member.readBack}}
- **Take your items out.** They leave the calendar; your compliance deadlines stay in it. {{ui:modules.pm.calendarSync.member.googleRemoval}} To stop everything at once, disconnect the calendar on the [{{ui:calendar.title}}](../comply/calendar.md) page.
- **Delete the calendar yourself.** If you delete the calendar Inflect in your account, nothing more is added until you have it made again here.

## What happens next

The new setting holds from the next notification on. Your calendar is filled a few minutes after you connect it.

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| {{ui:modules.pm.inbox.preferences.cap.WORKSPACE_MUTED}} | Your own choice has no effect while that stands | Ask an Owner or Admin of the workspace |
| {{ui:modules.pm.inbox.preferences.cap.WORKSPACE_EMAIL_OFF}} | No email is sent to anyone | The same |
| {{ui:modules.pm.inbox.preferences.cap.BELL_OFF}} | The digest needs the bell | Switch the bell on for that kind |
| {{ui:modules.pm.calendarSync.member.syncOff}} | The workspace has not allowed it | Ask an Owner or Admin of the module |
| {{ui:modules.pm.calendarSync.member.outcome.feed_refused}} | Calendar sync was turned off, or the module's plan or trial ran out or was put on hold, while you were at Google or Microsoft | Connect your calendar when it is on and the module can be changed again |
| {{ui:modules.pm.calendarSync.member.account.ENDING}} | You disconnected the calendar, or you connected Google before Inflect had a calendar of its own | Connect again when they are gone; it can take until after the next nightly update |
| {{ui:modules.pm.calendarSync.member.state.REVOKED}} | The connection ended at Google or Microsoft | {{ui:modules.pm.calendarSync.member.revokedHelp}} |
| {{ui:modules.pm.calendarSync.member.held.MICROSOFT_NOT_AUTHORISED}} | Your administrator withdrew Outlook access | Ask them to give it again |
| {{ui:modules.pm.calendarSync.member.state.CALENDAR_REMOVED}} | The calendar is gone from your account | {{ui:modules.pm.calendarSync.member.calendarRemovedHelp}} |

## Related

- [{{ui:modules.pm.nav.inbox}}](inbox.md)
- [{{ui:modules.pm.chat.accounts.title}}](linked-accounts.md)
- [{{ui:notifications.title}}](../account/notifications.md) of the whole product
