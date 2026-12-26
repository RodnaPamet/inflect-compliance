---
route: /t/[tenantSlug]/pm/projects/[projectKey]/milestones/[milestoneId]
---

# One milestone

This page shows one milestone of a project: its date, how far its work is, and the work items in it.

## Where to find it

On a project's [{{ui:modules.pm.milestones.title}}](milestones.md) page, click a milestone.

## Who can use it

| Action | Roles in {{ui:modules.names.PM}} |
| --- | --- |
| Open the page | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}}, {{ui:admin.members.moduleRole.roles.MEMBER}}, {{ui:admin.members.moduleRole.roles.VIEWER}} |
| Change or delete the milestone, and work with its items | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}}, {{ui:admin.members.moduleRole.roles.MEMBER}} |

## What it is for

Use it to see whether the date holds, and which items decide it.

## What you see

**The figures:**

| Figure | What it is |
| --- | --- |
| {{ui:modules.pm.milestones.stats.dueDate}} | The date, with **{{ui:modules.pm.milestones.late}}** when it has passed and work is open |
| {{ui:modules.pm.milestones.stats.scope}} | How many items it holds. Cancelled ones are not counted |
| {{ui:modules.pm.milestones.stats.done}} and {{ui:modules.pm.milestones.stats.percent}} | How many of them are done |

**{{ui:modules.pm.whyLate.title.late}}** appears when the plan says its last item ends after the date. It names what holds the milestone, the first cause first, and lists the items that end too late.

**A forecast** of when its open items are likely to be done, if your role may see analytics.

**The work items,** as a list, a board, a timeline or a calendar. They work as on the [{{ui:modules.pm.workItems.list.title}}](work-items.md) page.

## What you can do

- **Change the name or the date.** Click **{{ui:modules.pm.milestones.edit}}**.
- **Add work.** Click **{{ui:modules.pm.workItems.list.create}}**. The new item is in this milestone.
- **Take an item out.** Open it and choose another milestone, or none.
- **Try another plan.** In the panel that says why it is late, **{{ui:modules.pm.whyLate.whatIf.open}}** shows what a change of dates would do, and saves nothing.
- **Delete the milestone.** Click **{{ui:modules.pm.milestones.delete}}**. Its items stay in the project.

## What happens next

A change of the date shows at once on the project's timeline. Moving a milestone's date moves no item.

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| {{ui:modules.pm.workItems.list.empty}} | Nothing is planned for this milestone | Add an item, or choose this milestone on existing ones |
| {{ui:modules.pm.whyLate.head.milestoneNoDates}} | Items without dates cannot be planned | Give them dates |
| Page not found | It was deleted | Go back to the project's milestones |

## Related

- [{{ui:modules.pm.milestones.title}}](milestones.md)
- [One project](project-detail.md)
