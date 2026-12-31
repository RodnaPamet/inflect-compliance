---
route: /t/[tenantSlug]/pm/inbox/linked-accounts
---

# {{ui:modules.pm.chat.accounts.title}}

This page links your own Slack account to {{ui:modules.names.PM}}, so that what you do from Slack is done as you.

## Where to find it

In the {{ui:modules.names.PM}} sidebar, click **{{ui:modules.pm.nav.inbox}}**, then **{{ui:modules.pm.inbox.preferencesLink}}**, then **{{ui:modules.pm.chat.accounts.open}}**. The Slack app also sends you here when you use it before you have linked your account.

## Who can use it

| Action | Roles in {{ui:modules.names.PM}} |
| --- | --- |
| Link and unlink your own account | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}}, {{ui:admin.members.moduleRole.roles.MEMBER}}, {{ui:admin.members.moduleRole.roles.VIEWER}} |

What you can do from Slack is what your role lets you do in {{ui:modules.names.PM}}. A {{ui:admin.members.moduleRole.roles.VIEWER}} can link an account and see previews, and cannot create work items.

The page works where whoever runs your Inflect installation has made Slack available, and once an {{ui:admin.members.moduleRole.roles.OWNER}} or {{ui:admin.members.moduleRole.roles.ADMIN}} of the module has connected your Slack workspace.

## What it is for

- {{ui:modules.pm.chat.accounts.whatCreate}}
- {{ui:modules.pm.chat.accounts.whatPreview}}
- {{ui:modules.pm.chat.accounts.whatElse}}

## What you see

One entry for each Slack workspace that is connected, and whether your account there is linked, with the date.

## What you can do

- **Link.** Click **{{ui:modules.pm.chat.accounts.link}}** and sign in to Slack. You come back to this page.
- **Unlink.** Click **{{ui:modules.pm.chat.accounts.unlink}}**.

## What happens next

In Slack, type `/islestone new` and a title, or choose **{{ui:modules.pm.chat.slack.form.title}}** in the menu of a message. A form opens, and the new item links back to the message. The work items you made stay when you unlink.

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| {{ui:modules.pm.chat.accounts.closed}} | Slack is switched off for this installation | Ask whoever runs it |
| {{ui:modules.pm.chat.accounts.empty}} | There is nothing to link to yet | Ask an {{ui:admin.members.moduleRole.roles.OWNER}} or {{ui:admin.members.moduleRole.roles.ADMIN}} of the module |
| {{ui:modules.pm.chat.accounts.outcome.in_use}} | A colleague linked it, perhaps by mistake | They unlink it, or an {{ui:admin.members.moduleRole.roles.OWNER}} or {{ui:admin.members.moduleRole.roles.ADMIN}} removes the link in the settings |
| {{ui:modules.pm.chat.accounts.outcome.already_linked}} | You can link one account in each Slack workspace | Unlink the other first |
| {{ui:modules.pm.chat.accounts.outcome.not_connected}} | You were signed in to another Slack workspace | Try again and choose the right one |
| {{ui:modules.pm.chat.accounts.outcome.read_only}} | The module's plan or trial ran out or was put on hold while you signed in to Slack | Link your account when the module can be changed again |

## Related

- [{{ui:modules.pm.inbox.preferences.title}}](notification-preferences.md)
- [{{ui:modules.pm.nav.inbox}}](inbox.md)
