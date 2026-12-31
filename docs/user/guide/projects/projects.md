---
route: /t/[tenantSlug]/pm/projects
---

# {{ui:modules.pm.workItems.projects.title}}

The {{ui:modules.pm.workItems.projects.title}} page lists every project you can see. A private project is in the list only for its people and the module's Owners. A project belongs to one team and holds work items, whose keys begin with the project's prefix.

## Where to find it

In the {{ui:modules.names.PM}} sidebar, click **{{ui:modules.pm.nav.projects}}**.

## Who can use it

| Action | Roles in {{ui:modules.names.PM}} |
| --- | --- |
| See the projects and open one | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}}, {{ui:admin.members.moduleRole.roles.MEMBER}}, {{ui:admin.members.moduleRole.roles.VIEWER}} |
| Make a project | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}}, {{ui:admin.members.moduleRole.roles.MEMBER}} |
| Rename, archive or unarchive one | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}}, in the module's settings |

## What it is for

Use it to find a project, or to begin one.

## What you see

One row for each project, with these columns:

| Column | What it is |
| --- | --- |
| {{ui:modules.pm.workItems.projects.col.name}} | The project. Click it to open [its page](project-detail.md). A private one says **{{ui:modules.pm.projectAccess.private}}** beside its name |
| {{ui:modules.pm.workItems.projects.col.key}} | The prefix of its items' keys. `WEB` gives `WEB-1`, `WEB-2` and so on |
| {{ui:modules.pm.workItems.projects.col.team}} | The team it belongs to. The team decides the states its items go through |
| {{ui:modules.pm.workItems.projects.col.dueDate}} | The date everything in it should be finished by, if somebody gave one |
| {{ui:modules.pm.workItems.projects.col.status}} | {{ui:modules.pm.workItems.projects.active}} or {{ui:modules.pm.workItems.projects.archived}} |

## What you can do

**Make a project.** Click **{{ui:modules.pm.settings.projects.create}}** at the top right and fill in the form:

1. Give it a name and choose its **{{ui:modules.pm.settings.projects.team}}**.
2. Choose a **{{ui:modules.pm.settings.projects.keyPrefix}}**: {{ui:modules.pm.settings.projects.keyPrefixHint}} It cannot be changed later, and no other project of the workspace can ever use it.
3. If you like, choose a **{{ui:modules.pm.settings.projects.template}}**. The project then starts with the template's fields, milestones, item templates and first work items.
4. If you like, give it a **{{ui:modules.pm.settings.projects.dueDate}}** and the **{{ui:modules.pm.settings.projects.initiative}}** it serves.
5. If not everybody should see it, turn on **{{ui:modules.pm.settings.projects.private}}** and choose the people. You are in it yourself.
6. Click **{{ui:modules.pm.settings.projects.createSubmit}}**.

**Rename or archive a project.** An Owner or Admin of the module does this in the module's settings, under **{{ui:modules.pm.settings.nav.projects}}**. An archived project can still be read, leaves the lists and boards, and takes no change until it is unarchived.

**Make a project private, or open it.** Open the project and click **{{ui:modules.pm.projectAccess.whoCanSee}}**. See [who can see a project](project-people.md).

**Bring a project from another tracker.** See [{{ui:modules.pm.import.title}}](../projects-settings/import.md).

## What happens next

The new project is in the list for everybody in the module, or for its people if you made it private. Open it to add the first work item.

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| {{ui:modules.pm.workItems.projects.empty}} | Nobody has made a project | Click **{{ui:modules.pm.settings.projects.create}}** |
| {{ui:modules.pm.settings.projects.teamNeeded}} | A project needs a team first | An Owner or Admin of the module makes one in the settings, under {{ui:modules.pm.settings.nav.teams}} |
| A message that the key prefix is or was used | Prefixes are never given twice | Choose another |
| A message that some things of the template were left out | A label or a type of the template does not exist here | Nothing to mend. Add what is missing by hand if you need it |

## Related

- [{{ui:modules.pm.projectAccess.title}}](project-people.md)
- [One project](project-detail.md)
- [{{ui:modules.pm.workItems.list.title}}](work-items.md)
