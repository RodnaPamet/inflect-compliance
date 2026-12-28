---
route: /t/[tenantSlug]/admin/pm/project-templates
---

# {{ui:modules.pm.settings.projectTemplates.title}}

A project template holds what a new project can start with. This page lists the templates.

## Where to find it

On the {{ui:modules.names.PM}} home page, click **{{ui:modules.pm.workItems.myWork.settings}}**. On the {{ui:modules.pm.settings.sections.projectTemplates.title}} card, click **{{ui:modules.pm.settings.sections.projectTemplates.open}}**.

## Who can use it

| Action | Roles in {{ui:modules.names.PM}} |
| --- | --- |
| Rename, archive and delete templates | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}} |
| Start a project from one | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}}, {{ui:admin.members.moduleRole.roles.MEMBER}} |

## What it is for

Use a template when you do the same kind of project again and again, so that nobody has to remember the milestones and the first twenty items.

## What you see

Each template with what it holds: how many fields, milestones, item templates, work items and checklists.

## What you can do

- **Make one.** You do not make it here. Open the [project settings](projects.md), choose **{{ui:modules.pm.settings.projects.saveAsTemplate}}** on a project that went well, and tick **{{ui:modules.pm.settings.projects.includeItems}}** if its open items should come along. A template is not private, also when the project is: everybody who can make a project sees it, so you confirm that first.
- **{{ui:modules.pm.settings.common.rename}}** or **{{ui:modules.pm.settings.common.archive}}** one. An archived template is not offered for new projects.
- **{{ui:modules.pm.settings.common.delete}}** one. Projects made from it stay as they are.

A template cannot be edited. Change a project and save it as a new template.

## What happens next

Choose the template when you make a project. Milestones get dates counted from that day. People are not kept, so the new items have no assignee. The new project is open unless whoever makes it turns on **{{ui:modules.pm.settings.projects.private}}**.

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| {{ui:modules.pm.settings.projectTemplates.creatorsOnly}} | Your role may not create projects, so the list is not shown to you | Ask an Owner or Admin of the module |
| {{ui:modules.pm.settings.projectTemplates.empty}} | Nobody has saved one | Save a project as a template |
| {{ui:modules.pm.settings.projectTemplates.unreadable}} | The template is damaged | Delete it and save it again |
| A message that some things were left out of the new project | The template named something that is gone, such as a label or a type | Add it by hand |

## Related

- [Project settings](projects.md)
- [{{ui:modules.pm.nav.projects}}](../projects/projects.md)
