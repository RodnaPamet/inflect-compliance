---
route: /t/[tenantSlug]/pm/roadmap/initiatives
---

# {{ui:modules.pm.initiatives.title}}

An initiative is a set of projects that belong together because they serve the same goal. This page lists them.

## Where to find it

In the {{ui:modules.names.PM}} sidebar, click **{{ui:modules.pm.nav.roadmap}}**, then the **{{ui:modules.pm.roadmap.tabs.initiatives}}** tab.

## Who can use it

| Action | Roles in {{ui:modules.names.PM}} |
| --- | --- |
| See the initiatives | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}}, {{ui:admin.members.moduleRole.roles.MEMBER}}, {{ui:admin.members.moduleRole.roles.VIEWER}} |
| Make, change, archive, delete and restore them, and set their health | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}}, {{ui:admin.members.moduleRole.roles.MEMBER}} |

## What it is for

Use an initiative when several projects, perhaps of different teams, must come together for one result. It is the row of the [{{ui:modules.pm.nav.roadmap}}](roadmap.md), and the place where the projects are followed as one.

## What you see

Each initiative with the goal it serves, its status, lead, due date, health and progress. They mean the same as [for a goal](goals.md).

## What you can do

- **Make one.** Click **{{ui:modules.pm.initiatives.new}}**. Only the name is required; the goal is optional.
- **Filter** by goal, status, health or lead, or show archived ones.
- **Open one.** Click its name to see [the initiative](initiative.md) and link projects to it.
- **Bring one back.** Click **{{ui:modules.pm.roadmap.deletedView}}**, then **{{ui:modules.pm.roadmap.restore}}**. An initiative that was deleted together with its goal comes back with that goal.

## What happens next

A new initiative has no projects. Open it and add them; from then on its progress counts itself, and it has a bar on the [{{ui:modules.pm.nav.roadmap}}](roadmap.md).

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| {{ui:modules.pm.initiatives.emptyNone}} | Nobody has made an initiative | Click **{{ui:modules.pm.initiatives.new}}** |
| {{ui:modules.pm.initiatives.empty}} | Your filters hide them all | Clear a filter |
| {{ui:modules.pm.initiatives.deleted.empty}} | Nothing was deleted in the last 30 days | Nothing |

## Related

- [One initiative](initiative.md)
- [{{ui:modules.pm.goals.title}}](goals.md)
- [{{ui:modules.pm.nav.roadmap}}](roadmap.md)
