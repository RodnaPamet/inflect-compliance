---
route: /t/[tenantSlug]/pm/projects/[projectKey]
---

# One project

A project's page shows its work items, and leads to everything else that belongs to the project: its status, requests, milestones, pages, checklists and recipient lists.

## Where to find it

On the [{{ui:modules.pm.workItems.projects.title}}](projects.md) page, click a project. Its address ends in the project's key prefix, such as `/pm/projects/WEB`.

## Who can use it

| Action | Roles in {{ui:modules.names.PM}} |
| --- | --- |
| Open the page | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}}, {{ui:admin.members.moduleRole.roles.MEMBER}}, {{ui:admin.members.moduleRole.roles.VIEWER}} |
| Work with its items | See [{{ui:modules.pm.workItems.list.title}}](work-items.md) |
| Change the due date, the fields, the item templates and the agent budget | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}}, {{ui:admin.members.moduleRole.roles.MEMBER}} |
| Set the project's billable rates | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}} |
| Show its dates and milestones to anyone with a link, and end the link | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}} |

## What it is for

Use it to run a project from day to day: what is open, who does it, what comes next, and whether the date holds.

## What you see

**The word {{ui:modules.pm.projectAccess.private}},** with a lock, under the name, when only its people and the Owners see the project.

**The project's own buttons,** along the top. You see those your role allows:

| Button | Where it leads |
| --- | --- |
| {{ui:modules.pm.workItems.projects.dueDate.change}} | The date by which everything in the project should be finished |
| [{{ui:modules.pm.projectStatus.open}}](project-status.md) | What was done, added and moved in a period, what is blocked, and what puts the project at risk |
| [{{ui:modules.pm.intake.open}}](project-intake.md) | The requests sent to the project. A number beside it says how many are new |
| [{{ui:modules.pm.milestones.open}}](milestones.md) | The dates on the way, and how much of each is done |
| [{{ui:modules.pm.pages.open}}](project-pages.md) | The project's documents and drawings |
| [{{ui:modules.pm.checklists.open}}](project-checklists.md) | Lists of steps people work through and sign |
| [{{ui:modules.pm.recipientLists.open}}](project-recipient-lists.md) | Named groups of people to notify |
| [{{ui:modules.pm.projectAccess.whoCanSee}}](project-people.md) | Whether the project is private, and who is in it |
| {{ui:modules.pm.time.projectTime.open}} | Whether time on this project is billable, and its rates |
| {{ui:modules.pm.workItems.projects.tokenBudget.open}} | How much agents may use in a month on this project's items |
| {{ui:modules.pm.workItems.templates.open}} | What a new work item can start from |
| {{ui:modules.pm.workItems.customFields.manage}} | Fields of your own on this project's items |
| {{ui:modules.pm.publicLinks.share.open}} | The project's dates and milestones, for people without an account. Once there is a link, the button says until when, and everybody who can open the project sees it |

**A forecast** of when the open items are likely to be done, if your role may see analytics.

**The work items,** as a list, a board, a timeline or a calendar. They work as on the [{{ui:modules.pm.workItems.list.title}}](work-items.md) page, with these differences:

- The board has one column for each state of the project's team.
- The project's own fields can be columns, filters, swimlanes and an order.
- Setting a state for several items offers the team's states.

## What you can do

**Set a due date.** Click **{{ui:modules.pm.workItems.projects.dueDate.change}}**. {{ui:modules.pm.workItems.projects.dueDate.hint}}

**Add fields.** Click **{{ui:modules.pm.workItems.customFields.manage}}**, give the field a name and choose its type: {{ui:modules.pm.workItems.customFields.type.TEXT}}, {{ui:modules.pm.workItems.customFields.type.NUMBER}}, {{ui:modules.pm.workItems.customFields.type.SELECT}}, {{ui:modules.pm.workItems.customFields.type.MULTI_SELECT}}, {{ui:modules.pm.workItems.customFields.type.DATE}}, {{ui:modules.pm.workItems.customFields.type.PERSON}}, {{ui:modules.pm.workItems.customFields.type.URL}} or {{ui:modules.pm.workItems.customFields.type.CHECKBOX}}. A project can have 50 fields. A field you no longer want is archived, and its values are kept. {{ui:modules.pm.workItems.customFields.notEncrypted}}

**Make item templates.** Click **{{ui:modules.pm.workItems.templates.open}}**, then fill in a name, a title and whatever else a new item should start with, sub-items too. The template is then offered when somebody makes an item in this project.

**Hold down what agents cost.** Click **{{ui:modules.pm.workItems.projects.tokenBudget.open}}** and set a number of tokens for a month. A budget of 0 lets no agent begin on this project's items.

**Show the project to somebody outside.** Click **{{ui:modules.pm.publicLinks.share.open}}**, choose the last day and click **{{ui:modules.pm.publicLinks.share.make}}**. Copy the address then: it is shown only once. Anyone who has it sees the project's name, its dates and its milestones, and [nothing else](public-link.md). To stop it, click the same button and **{{ui:modules.pm.publicLinks.share.end}}**. A private or archived project cannot have a link, and an Owner of the module has to [allow them](../projects-settings/public-links.md) first.

**Save a view of this project.** Click **{{ui:modules.pm.views.save}}**. The view belongs to this page.

## What happens next

Changes show at once for everybody who sees the project. When a project is finished, an Owner or Admin of the module archives it in the [settings](../projects-settings/projects.md). They can delete it there too, and bring it back for 30 days.

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| {{ui:modules.pm.workItems.list.empty}} | The project has no items | Click **{{ui:modules.pm.workItems.list.create}}**, or [import some](../projects-settings/import.md) |
| Page not found | No project has this prefix, it was deleted, or it is private and you are not in it | Look for it on the {{ui:modules.pm.workItems.projects.title}} page, or ask an Owner of the module |
| No button to change anything, and items that cannot be changed | The project is archived, or your role only reads | Ask an Owner or Admin of the module |

## Related

- [{{ui:modules.pm.projectAccess.title}}](project-people.md)
- [{{ui:modules.pm.workItems.projects.title}}](projects.md)
- [{{ui:modules.pm.workItems.list.title}}](work-items.md)
- [One work item](work-item-detail.md)
