---
route: /t/[tenantSlug]/pm/roadmap/goals/[goalId]
---

# One goal

This page shows a goal, how it goes, and the smaller goals, initiatives and work items that serve it.

## Where to find it

In the {{ui:modules.names.PM}} sidebar, click **{{ui:modules.pm.nav.roadmap}}**, then the **{{ui:modules.pm.roadmap.tabs.goals}}** tab, then the goal. A [work item](work-item-detail.md) that serves a goal links to it above its title.

## Who can use it

| Action | Roles in {{ui:modules.names.PM}} |
| --- | --- |
| See it | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}}, {{ui:admin.members.moduleRole.roles.MEMBER}}, {{ui:admin.members.moduleRole.roles.VIEWER}} |
| Change it, set its health, add to it, archive and delete it | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}}, {{ui:admin.members.moduleRole.roles.MEMBER}} |

Only a person can set the health. An agent or an API key cannot.

## What it is for

Use it to keep one honest answer to "how is this going?", with the numbers beside the opinion.

## What you see

**{{ui:modules.pm.goals.detail.overview}}:** the description, the due date and the lead. Above the title are the goals this one belongs to.

**{{ui:modules.pm.roadmap.health.label}}:** the opinion of whoever set it last, with the name and the time, and the earlier ones under **{{ui:modules.pm.roadmap.healthControl.history}}**.

**{{ui:modules.pm.goals.detail.progressHeading}}:** how much of the work is done. It counts the items of the projects of its initiatives, of the goals below it, and those that name the goal themselves. Each item counts once.

**A forecast** of when the open work is likely to be done, if your role may see analytics.

**{{ui:modules.pm.goals.detail.children}}** and **{{ui:modules.pm.goals.detail.initiatives}}**, each with its status, health, date and progress.

**{{ui:modules.pm.goals.detail.direct}}:** how many there are, with a link to them. A work item can name a goal without its project serving it.

## What you can do

- **Say how it goes.** Choose **{{ui:modules.pm.roadmap.health.ON_TRACK}}**, **{{ui:modules.pm.roadmap.health.AT_RISK}}**, **{{ui:modules.pm.roadmap.health.OFF_TRACK}}** or **{{ui:modules.pm.roadmap.health.COMPLETED}}**. Choose the same one again to confirm it today.
- **Change it.** Click **{{ui:modules.pm.roadmap.edit}}** for the title, description, status, due date, lead and parent goal.
- **Divide it.** Click **{{ui:modules.pm.goals.detail.addChild}}**. A goal on the third level cannot be divided.
- **Give it an initiative.** Click **{{ui:modules.pm.goals.detail.addInitiative}}**.
- **Put it away.** **{{ui:modules.pm.roadmap.archive}}** is offered when the status is {{ui:modules.pm.roadmap.status.COMPLETED}} or {{ui:modules.pm.roadmap.status.CANCELLED}}. An archived goal cannot be changed until you click **{{ui:modules.pm.roadmap.unarchive}}**.
- **Delete it.** Click **{{ui:modules.pm.roadmap.delete}}**. The goals below it and all their initiatives go with it. Projects and work items stay.

## What happens next

Status, health and progress do not change each other. A goal whose work is all done keeps its status until a person changes it. A deleted goal can be restored for 30 days from the [{{ui:modules.pm.goals.title}}](goals.md) page.

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| {{ui:modules.pm.roadmap.healthControl.notSet}} | Nobody has said how it goes | Set it |
| {{ui:modules.pm.roadmap.progress.noItems}} | No work serves this goal | Add an initiative and give it a project |
| {{ui:modules.pm.goals.detail.childTooDeep}} | Three levels is the limit | Use an initiative instead |
| Page not found | The goal was deleted | Restore it from the [{{ui:modules.pm.goals.title}}](goals.md) page |

## Related

- [{{ui:modules.pm.goals.title}}](goals.md)
- [One initiative](initiative.md)
