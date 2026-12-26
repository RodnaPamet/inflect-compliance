---
route: /t/[tenantSlug]/admin/pm/projects
---

# Project settings

This page lists every project, archived ones too, and is where you change what belongs to the project itself and not to its work.

## Where to find it

On the {{ui:modules.names.PM}} home page, click **{{ui:modules.pm.workItems.myWork.settings}}**. On the {{ui:modules.pm.settings.sections.projects.title}} card, click **{{ui:modules.pm.settings.sections.projects.open}}**.

## Who can use it

| Action | Roles in {{ui:modules.names.PM}} |
| --- | --- |
| Use this page | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}} |

A {{ui:admin.members.moduleRole.roles.MEMBER}} can also make a project, on the [{{ui:modules.pm.nav.projects}}](../projects/projects.md) page.

## What it is for

Use it to set a project up, to add fields to it, and to put it away when it is over.

## What you see

Each project with its key, team, due date, initiative and status.

## What you can do

**Make a project.** Click **{{ui:modules.pm.settings.projects.create}}**. Choose the team, a name and a key prefix. The prefix starts every work item's key, such as ENG-1. It can never be used again for another project, and the project stays with its team. You can start from a [template](project-templates.md).

**For one project,** in its row or under the row's menu:

| Action | What it does |
| --- | --- |
| {{ui:modules.pm.settings.common.rename}} | Changes the name. The key stays |
| {{ui:modules.pm.settings.projects.editDueDate}} | Sets the day its work should be finished. The timeline shows what misses it. No date is moved |
| {{ui:modules.pm.settings.projects.changeInitiative}} | Says which [initiative](../projects/initiatives.md) it belongs to |
| {{ui:modules.pm.settings.projects.fields}} | Adds fields of your own to its items: text, a number, a choice, a date, a person, a link or a check box |
| {{ui:modules.pm.settings.projects.time}} | Says whether time on it is billable, and its rates |
| {{ui:modules.pm.settings.projects.saveAsTemplate}} | Keeps its fields, milestones and item templates for the next project, and its open items if you tick **{{ui:modules.pm.settings.projects.includeItems}}** |
| {{ui:modules.pm.settings.common.archive}} | Puts it away. You type the key to confirm |

The values of a field with text or a link are not encrypted, so that lists can be filtered by them. Keep sensitive text in the item's description.

## What happens next

The items of an archived project can be read and not changed, and they leave the lists and the board. **{{ui:modules.pm.settings.common.unarchive}}** brings everything back.

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| {{ui:modules.pm.settings.projects.empty}} | The workspace is new | Make the first project |
| {{ui:modules.pm.settings.projects.teamNeeded}} | There is no team | {{ui:modules.pm.settings.projects.goTeams}} |
| A message that the key prefix was used | A prefix is never given twice, also after its project is gone | Choose another |

## Related

- [{{ui:modules.pm.nav.projects}}](../projects/projects.md)
- [{{ui:modules.pm.settings.projectTemplates.title}}](project-templates.md)
