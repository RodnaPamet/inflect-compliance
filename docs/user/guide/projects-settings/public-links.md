---
route: /t/[tenantSlug]/admin/pm/public-links
---

# Public links

This page says whether a project's dates and milestones, or a page, may be shown to people without an account, and lists what is public now.

## Where to find it

On the {{ui:modules.names.PM}} home page, click **{{ui:modules.pm.workItems.myWork.settings}}**. On the {{ui:modules.pm.settings.sections.publicLinks.title}} card, click **{{ui:modules.pm.settings.sections.publicLinks.open}}**.

## Who can use it

| Action | Roles in {{ui:modules.names.PM}} |
| --- | --- |
| See what is public | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}} |
| Allow public links, or stop them | {{ui:admin.members.moduleRole.roles.OWNER}} |
| Make a link to a project's dates and milestones or to a page, and end it | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}} |

The page works only where whoever runs your Inflect installation has switched public links on.

## What it is for

Use it to decide once whether anything may leave the workspace this way, and to look over what is public.

## What you see

**{{ui:modules.pm.publicLinks.settings.linksOn}}:** the switch. It is off until an Owner of the module turns it on.

**{{ui:modules.pm.publicLinks.settings.listHeading}}:** each link that opens today: what it shows, its last day, who made it and when it was last opened. The address itself is not here. It is shown once, to the person who makes the link.

## What you can do

- **Allow public links.** Turn on **{{ui:modules.pm.publicLinks.settings.linksOn}}**. Owners and Admins of the module can then make one on a [project's page](../projects/project-detail.md) or on a [page](../projects/page.md).
- **End one link.** Click its name. On the page that opens, click **Public until …** or **{{ui:modules.pm.publicLinks.share.manage}}**, then **{{ui:modules.pm.publicLinks.share.end}}**.
- **End them all.** Turn the switch off and confirm.

## What happens next

A link that has ended opens nothing, and it cannot be brought back. You can make a new one, with another address.

A link also ends by itself: after its last day, when its project is archived, deleted or made private, when its page is deleted or moved to a private project, and when the person who made it is removed from the workspace or deactivated. A workspace can have 200 links at a time, one for each project and each page.

Who made a link, who ended it and why is in the audit log. The address never is.

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| {{ui:modules.pm.publicLinks.settings.closed}} | The installation has not switched public links on | Ask whoever runs it |
| {{ui:modules.pm.publicLinks.settings.ownersOnly}} | Your role may look and not change | Ask an Owner of the module |
| {{ui:modules.pm.publicLinks.settings.empty}} | No link opens today | Nothing, if that is what you want |

## Related

- [A public link](../projects/public-link.md)
- [Intake settings](intake.md), for forms that anyone can fill in
