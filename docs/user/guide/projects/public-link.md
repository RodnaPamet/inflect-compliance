---
route: /pm-share/[token]
---

# A public link

This page shows one project's dates and milestones, or one page of text, to anyone who has its address. It needs no account.

## Where to find it

Open the address you were given. An Owner or Admin of the module makes it on the [project's page](project-detail.md) or on the [page itself](page.md).

## Who can use it

| Action | Who |
| --- | --- |
| Read what the link shows | Anyone with the address |
| Make a link, end it | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}} of {{ui:modules.names.PM}} |

Links open only where whoever runs the Inflect installation has switched them on, and in a workspace whose module Owner [allows them](../projects-settings/public-links.md).

## What it is for

Use it for a customer, an investor or a neighbour of the site who wants to know how a project stands and should not have an account.

## What you see

**Of a project:** the project's name, when it is planned, when it is due, and its milestones. Each milestone has a name, a date and one of three words: {{ui:modules.pm.publicLinks.view.state.planned}}, {{ui:modules.pm.publicLinks.view.state.started}} or {{ui:modules.pm.publicLinks.view.state.done}}.

**Of a page:** its title, its text and the pictures in the text. Where the text names a person, a work item or another page, you read only that there is one, such as "{{ui:modules.pm.publicLinks.view.reference.workItem}}".

You always see it as it is now, in the workspace's language. You do not see whose workspace it is, unless the text says so.

## What you can do

Read it, print it, and follow the links in its text to other sites. Nothing can be written here, and nobody is told who opened it. The workspace sees only the day on which the link was last opened.

## What happens next

The link stops at the end of its last day, or earlier when somebody ends it. After that the same address opens nothing.

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| {{ui:modules.pm.publicLinks.closed.title}} | The link has ended, or a part of the address is missing | Ask the person who gave it to you |
| {{ui:modules.pm.publicLinks.view.missingPicture}} | The picture was removed, or is still being checked | Ask the person who gave you the link |
| {{ui:modules.pm.publicLinks.view.emptyPage}} | Nobody has written on the page yet | Come back later |

## Related

- [One project](project-detail.md)
- [One page or canvas](page.md)
- [{{ui:modules.pm.publicLinks.settings.title}}](../projects-settings/public-links.md)
