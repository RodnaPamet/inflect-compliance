---
route: /t/[tenantSlug]/pm/projects/[projectKey]/milestones
---

# {{ui:modules.pm.milestones.title}}

A milestone is a date on the way in a project, with the work that must be done by then. This page lists a project's milestones in order.

## Where to find it

Open a [project](project-detail.md) and click **{{ui:modules.pm.milestones.open}}** at the top.

## Who can use it

| Action | Roles in {{ui:modules.names.PM}} |
| --- | --- |
| See the milestones | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}}, {{ui:admin.members.moduleRole.roles.MEMBER}}, {{ui:admin.members.moduleRole.roles.VIEWER}} |
| Make, change, order and delete them | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}}, {{ui:admin.members.moduleRole.roles.MEMBER}} |

## What it is for

Use it to cut a long project into parts that can each be on time or late.

## What you see

Each milestone shows its name, its due date and a bar with how much of its work is done. **{{ui:modules.pm.milestones.late}}** means its date has passed and work is still open. **{{ui:modules.pm.milestones.complete}}** means all of its work is done.

## What you can do

- **Add one.** Click **{{ui:modules.pm.milestones.new}}**, give it a name and, if you like, a due date.
- **Change one.** Click **{{ui:modules.pm.milestones.rowEdit}}**.
- **Order them.** Click **{{ui:modules.pm.milestones.moveUp}}** or **{{ui:modules.pm.milestones.moveDown}}**. The order is yours. Dates do not sort them.
- **Delete one.** Click **{{ui:modules.pm.milestones.rowDelete}}**. Its work items stay in the project and leave the milestone. You can undo this for a few seconds.
- **Put work in one.** Open a [work item](work-item-detail.md) and choose the milestone in its properties, or open the [milestone](milestone.md) and make a new item there.

## What happens next

The milestones' dates stand on the project's timeline and calendar. An item that ends after its milestone's date is marked there as a conflict.

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| {{ui:modules.pm.milestones.empty}} | The project has none | {{ui:modules.pm.milestones.emptyHint}} |
| {{ui:modules.pm.milestones.archived}} | Nothing can be changed | Unarchive the project first |
| {{ui:modules.pm.milestones.form.nameRequired}} | The name is empty | Type one |

## Related

- [One milestone](milestone.md)
- [One project](project-detail.md)
