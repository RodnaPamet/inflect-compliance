---
route: /t/[tenantSlug]/admin/pm/chat
---

# {{ui:modules.pm.chat.settings.title}} settings

This page connects Slack, so that people can make work items from a message, see what a link leads to, and get posts from automation rules in a channel.

## Where to find it

On the {{ui:modules.names.PM}} home page, click **{{ui:modules.pm.workItems.myWork.settings}}**. On the {{ui:modules.pm.settings.sections.chat.title}} card, click **{{ui:modules.pm.settings.sections.chat.open}}**.

## Who can use it

| Action | Roles in {{ui:modules.names.PM}} |
| --- | --- |
| Connect and disconnect Slack, remove accounts and channels | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}} |
| Link your own Slack account | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}}, {{ui:admin.members.moduleRole.roles.MEMBER}}, {{ui:admin.members.moduleRole.roles.VIEWER}} |

The page works only where whoever runs your Inflect installation has set Slack up.

## What it is for

Use it if your team talks in Slack and work gets lost there. {{ui:modules.pm.chat.settings.standing}}

## What you see

Each Slack workspace that is connected, with its state, its last activity and how many members linked an account. Below it, under **{{ui:modules.pm.chat.settings.channels.title}}**, the channels with the rules that post to each.

## What you can do

**Connect Slack.** Click **{{ui:modules.pm.chat.settings.connect}}** and agree in Slack. You need to be allowed to install apps there.

**Add a channel for rules.** This happens in Slack. In the channel, type `/invite @Islestone`, then `/islestone channel add`. A channel shared with another organisation is never added. After that you can choose the channel in an [automation rule](../projects/automations.md).

**Take away one link.** Open the list of linked accounts and click **{{ui:modules.pm.chat.settings.removeLink}}** beside the name.

**Disconnect.** Click **{{ui:modules.pm.chat.settings.disconnect}}**. {{ui:modules.pm.chat.settings.disconnectBody}}

## What happens next

Each member links their own account under [{{ui:modules.pm.chat.accounts.title}}](../projects/linked-accounts.md). Then they can use `/islestone new` in Slack, or **{{ui:modules.pm.chat.slack.form.title}}** in a message's menu.

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| {{ui:modules.pm.chat.settings.closed}} | The installation has no Slack app | Ask whoever runs it |
| {{ui:modules.pm.chat.settings.empty}} | Nobody has connected Slack | Click **{{ui:modules.pm.chat.settings.connect}}** |
| {{ui:modules.pm.chat.settings.outcome.in_use}} | A Slack workspace belongs to one Inflect workspace | Disconnect it there first |
| {{ui:modules.pm.chat.settings.state.TOKEN_REFUSED}} | Somebody removed the permission in Slack | Connect it again |
| {{ui:modules.pm.chat.settings.channels.state.NOT_IN_CHANNEL}} | The app was taken out of the channel | Invite it again in Slack |

## Related

- [{{ui:modules.pm.chat.accounts.title}}](../projects/linked-accounts.md)
- [{{ui:modules.pm.automations.title}}](../projects/automations.md)
