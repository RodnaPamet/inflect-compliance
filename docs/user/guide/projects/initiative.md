---
route: /t/[tenantSlug]/pm/roadmap/initiatives/[initiativeId]
---

# One initiative

This page follows the projects of one initiative together.

## Where to find it

In the {{ui:modules.names.PM}} sidebar, click **{{ui:modules.pm.nav.roadmap}}**, then the **{{ui:modules.pm.roadmap.tabs.initiatives}}** tab, then the initiative. You can also reach it from the goal it serves.

## Who can use it

| Action | Roles in {{ui:modules.names.PM}} |
| --- | --- |
| See it | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}}, {{ui:admin.members.moduleRole.roles.MEMBER}}, {{ui:admin.members.moduleRole.roles.VIEWER}} |
| Change it, set its health, add and remove projects, archive and delete it | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}}, {{ui:admin.members.moduleRole.roles.MEMBER}} |

Only a person can set the health.

## What it is for

Use it before a meeting about the initiative: which project is behind, which date is in danger, and what the person who answers for it thinks.

## What you see

**At the top,** the goal it serves, the due date, the lead, and the health with its history.

**{{ui:modules.pm.initiatives.detail.projects}}:** each project with its team, its due date, the dates its work is planned for, its progress, and how many of its milestones are late. Archived projects are counted too.

**A forecast** of when the open work is likely to be done, if your role may see analytics.

**{{ui:modules.pm.initiatives.detail.roadmap}}:** the projects over time, as on the [{{ui:modules.pm.nav.roadmap}}](roadmap.md) page.

## What you can do

- **Link a project.** Click **{{ui:modules.pm.initiatives.detail.addProject}}**. A project belongs to one initiative at most, so linking it here takes it out of the other.
- **Make a project** in this initiative, with **{{ui:modules.pm.initiatives.detail.createProject}}**.
- **Take a project out** with **{{ui:modules.pm.initiatives.detail.unlink}}**. The project stays.
- **Say how it goes,** and **change, archive or delete** the initiative. All of it works as [for a goal](goal.md).

## What happens next

Health and status change only when a person changes them. Deleting an initiative deletes none of its projects. For 30 days you can restore it from the [{{ui:modules.pm.initiatives.title}}](initiatives.md) page, with its projects still linked.

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| {{ui:modules.pm.initiatives.detail.projectsEmpty}} | It has nothing to count | Click **{{ui:modules.pm.initiatives.detail.addProject}}** |
| {{ui:modules.pm.initiatives.detail.linkNone}} | There is no other project to link | Make a new one |
| {{ui:modules.pm.initiatives.detail.noSpan}} | No work item of the project has a date | Give its items dates |
| Page not found | The initiative was deleted | Restore it from the [{{ui:modules.pm.initiatives.title}}](initiatives.md) page |

## Related

- [{{ui:modules.pm.initiatives.title}}](initiatives.md)
- [One goal](goal.md)
- [One project](project-detail.md)
