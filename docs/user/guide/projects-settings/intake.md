---
route: /t/[tenantSlug]/admin/pm/intake
---

# Intake settings

This page says which projects take requests, who hears of a new one, and which forms people fill in.

## Where to find it

On the {{ui:modules.names.PM}} home page, click **{{ui:modules.pm.workItems.myWork.settings}}**. On the {{ui:modules.pm.settings.sections.intake.title}} card, click **{{ui:modules.pm.settings.sections.intake.open}}**.

## Who can use it

| Action | Roles in {{ui:modules.names.PM}} |
| --- | --- |
| Change the settings, make forms, block senders | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}} |

## What it is for

Use it to give the people around a project one door for their wishes. They then arrive in [{{ui:modules.pm.nav.intake}}](../projects/intake.md), where a member decides each one.

## What you see

A card for each project with a switch, and below the projects the blocked senders. While a project takes requests, its card also shows:

| Part | What it is for |
| --- | --- |
| {{ui:modules.pm.settings.intake.notify}} | The members who hear of each new request |
| {{ui:modules.pm.settings.intake.recipientList}} | One [recipient list](recipient-lists.md) that hears of it too |
| {{ui:modules.pm.settings.intake.email.title}} | An address of the project's own. An email to it becomes a request |
| {{ui:modules.pm.settings.intake.forms}} | The project's forms |

Public forms and requests by email work only where whoever runs your Inflect installation has switched them on.

## What you can do

**Let a project take requests.** Turn its switch on. The card says **{{ui:modules.pm.settings.intake.on}}**.

**Make a form.**

1. Click **{{ui:modules.pm.settings.intake.newForm}}** and name it.
2. Write an introduction, and what people read after they send it.
3. Under **{{ui:modules.pm.settings.intake.builder.fields}}**, click **{{ui:modules.pm.settings.intake.builder.addField}}** for each question. Every form asks for a title and a description already.
4. Under **{{ui:modules.pm.settings.intake.builder.customField}}** you can choose a field of the project that the answer fills in when the request is accepted.
5. Click **{{ui:modules.pm.settings.intake.builder.preview}}** to see it as other people see it.
6. Tick **{{ui:modules.pm.settings.intake.builder.published}}** and save it.

**Let people outside the workspace use it.** Under **{{ui:modules.pm.settings.intake.builder.access}}**, choose **{{ui:modules.pm.settings.intake.builder.accessPublic}}**, and say whether to ask for a name and an email address. Copy the link from the list of forms.

**Close a form** with **{{ui:modules.pm.settings.intake.unpublish}}**, or put it away with **{{ui:modules.pm.settings.intake.archive}}**.

**Take requests by email.** Turn on the switch beside **{{ui:modules.pm.settings.intake.email.title}}** and copy the address. **{{ui:modules.pm.settings.intake.email.rotate}}** replaces it, for example when it gets spam. The old one stops at once.

**Block a sender.** Type the address under **{{ui:modules.pm.settings.intake.blocked.title}}**, choose the workspace or one project, and click **{{ui:modules.pm.settings.intake.blocked.block}}**. Inflect keeps only a fingerprint of the address, so type it again to find and lift the block.

## What happens next

A published form for members is on the [{{ui:modules.pm.nav.forms}}](../projects/forms.md) page. If you turn a project's switch off, its forms and its address take nothing. The requests that are there stay.

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| {{ui:modules.pm.settings.intake.noForms}} | The project takes requests and nobody can send one through a form | Make a form |
| {{ui:modules.pm.settings.intake.email.closed}} | The installation takes no email | Ask whoever runs it |
| {{ui:modules.pm.settings.intake.recipientListArchived}} | The list you chose was archived | Restore it, or choose another |
| {{ui:modules.pm.settings.intake.failed}} | The change was not saved | Try again |

## Related

- [{{ui:modules.pm.nav.intake}}](../projects/intake.md)
- [{{ui:modules.pm.nav.forms}}](../projects/forms.md)
