---
route: /t/[tenantSlug]/admin/pm/guests
---

# {{ui:modules.pm.guests.settings.title}}

This page says whether projects may let in people of other companies, and what such a guest may be allowed to do.

## Where to find it

On the {{ui:modules.names.PM}} home page, click **{{ui:modules.pm.workItems.myWork.settings}}**. On the {{ui:modules.pm.settings.sections.guests.title}} card, click **{{ui:modules.pm.settings.sections.guests.open}}**.

## Who can use it

| Action | Roles in {{ui:modules.names.PM}} |
| --- | --- |
| Read the page | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}} |
| Allow guests, stop them, and choose the project roles | {{ui:admin.members.moduleRole.roles.OWNER}} |
| Invite a guest to a project, change their project role, end their access | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}} |

The page works only where whoever runs your Inflect installation has switched guests on.

## What it is for

Use it once, to decide whether a customer, a supplier or a contractor may work in your projects. Each guest is then invited on [the page of a project's people](../projects/project-people.md).

## What you see

**{{ui:modules.pm.guests.settings.guestsOn}}:** the switch. It is off until an Owner of the module turns it on. Below it stands how many guests there are and how many there may be. Invitations that wait are counted, and so are the guests of your organization's other workspaces when you pay for the module by the seat. Then five guests come with each paid seat. A guest takes no seat.

The files of one guest may take a tenth of [the workspace's file space](files.md) at most.

**{{ui:modules.pm.guests.settings.levelsHeading}}:** what a project may give a guest.

| Project role | What it allows |
| --- | --- |
| {{ui:modules.pm.guests.level.READ}} | {{ui:modules.pm.guests.levelSays.READ}} |
| {{ui:modules.pm.guests.level.COMMENT}} | {{ui:modules.pm.guests.levelSays.COMMENT}} |
| {{ui:modules.pm.guests.level.CONTRIBUTE}} | {{ui:modules.pm.guests.levelSays.CONTRIBUTE}} |

## What you can do

- **Allow guests.** Turn on **{{ui:modules.pm.guests.settings.guestsOn}}**.
- **Choose the project roles.** Tick the ones a project may give and click **{{ui:modules.pm.guests.settings.save}}**. One has to stay.
- **Shut everybody out.** Turn the switch off and confirm.

## What happens next

A role you take away here is given to nobody new. Guests who have it keep it, until somebody changes it on the project's page.

With the switch off, guests see nothing from that moment and no invitation can be accepted. Nobody is removed. Turned on again, each guest is where they were.

Every change is in the audit log.

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| {{ui:modules.pm.guests.settings.closed}} | The installation has not switched guests on | Ask whoever runs it |
| {{ui:modules.pm.guests.settings.ownersOnly}} | Your role may look and not change | Ask an Owner of the module |
| {{ui:modules.pm.guests.settings.levelsNeedOne}} | No project role is ticked | Tick one, or turn guests off |

## Related

- [Invite a guest to a project](../../how-to/projects/invite-a-guest-to-a-project.md)
- [Firms](firms.md), the companies that guests come from
- [Who can see a project](../projects/project-people.md)
- [Public links](public-links.md), to show dates or a page without an account
