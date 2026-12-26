---
route: /t/[tenantSlug]/pm/roadmap/goals
---

# {{ui:modules.pm.goals.title}}

A goal is something your organisation wants to reach. This page lists the goals with the progress of the work that serves them.

## Where to find it

In the {{ui:modules.names.PM}} sidebar, click **{{ui:modules.pm.nav.roadmap}}**, then the **{{ui:modules.pm.roadmap.tabs.goals}}** tab.

## Who can use it

| Action | Roles in {{ui:modules.names.PM}} |
| --- | --- |
| See the goals | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}}, {{ui:admin.members.moduleRole.roles.MEMBER}}, {{ui:admin.members.moduleRole.roles.VIEWER}} |
| Make, change, archive, delete and restore them, and set their health | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}}, {{ui:admin.members.moduleRole.roles.MEMBER}} |

## What it is for

Use goals to say why work is done. A goal can hold smaller goals, up to three levels. An [initiative](initiatives.md) serves a goal, projects belong to an initiative, and the work is in the projects.

## What you see

The goals, with smaller ones indented under the goal they belong to:

| Column | What it shows |
| --- | --- |
| {{ui:modules.pm.goals.col.title}} | The name, with **{{ui:modules.pm.roadmap.late}}** when its due date has passed and work is open |
| {{ui:modules.pm.goals.col.status}} | {{ui:modules.pm.roadmap.status.PLANNED}}, {{ui:modules.pm.roadmap.status.STARTED}}, {{ui:modules.pm.roadmap.status.COMPLETED}} or {{ui:modules.pm.roadmap.status.CANCELLED}}, set by a person |
| {{ui:modules.pm.goals.col.lead}} | Who answers for it |
| {{ui:modules.pm.goals.col.dueDate}} | The date it should be reached |
| {{ui:modules.pm.goals.col.health}} | A person's opinion of how it goes |
| {{ui:modules.pm.goals.col.progress}} | How much of the work under it is done, counted by Inflect |

## What you can do

- **Make one.** Click **{{ui:modules.pm.goals.new}}**. Only the title is required.
- **Filter** by status, health or lead, or show archived goals.
- **Open one.** Click its name to see [the goal](goal.md).
- **Bring one back.** Click **{{ui:modules.pm.roadmap.deletedView}}**, then **{{ui:modules.pm.roadmap.restore}}**.

## What happens next

Give the goal [initiatives](initiatives.md), and give those projects. The progress then counts itself. A deleted goal can be restored for 30 days, together with the goals and initiatives that were deleted with it.

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| {{ui:modules.pm.goals.emptyNone}} | Nobody has made a goal | Click **{{ui:modules.pm.goals.new}}** |
| {{ui:modules.pm.goals.empty}} | Your filters hide them all | Clear a filter |
| {{ui:modules.pm.roadmap.progress.noItems}} | No work serves this goal | Link a project through an initiative |
| {{ui:modules.pm.goals.deleted.empty}} | Nothing was deleted in the last 30 days | Nothing |

## Related

- [One goal](goal.md)
- [{{ui:modules.pm.initiatives.title}}](initiatives.md)
- [{{ui:modules.pm.nav.roadmap}}](roadmap.md)
