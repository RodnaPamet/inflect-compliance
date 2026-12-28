---
route: /t/[tenantSlug]/pm/checklists
---

# {{ui:modules.pm.checklists.title}}

A checklist is a list of checks that somebody goes through and signs, such as the handover of a site or a release. This page lists the checklists of the workspace and of every project you can see.

## Where to find it

In the {{ui:modules.names.PM}} sidebar, click **{{ui:modules.pm.nav.checklists}}**. The **{{ui:modules.pm.checklists.tabs.records}}** tab beside it lists the [records](checklist-records.md), the times a checklist was gone through.

## Who can use it

| Action | Roles in {{ui:modules.names.PM}} |
| --- | --- |
| Read checklists and records | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}}, {{ui:admin.members.moduleRole.roles.MEMBER}}, {{ui:admin.members.moduleRole.roles.VIEWER}} |
| Make and change a project's checklist | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}}, {{ui:admin.members.moduleRole.roles.MEMBER}} |
| Make and change a workspace checklist | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}} |
| Go through a checklist | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}}, {{ui:admin.members.moduleRole.roles.MEMBER}} |

## What it is for

Use it when the same steps must be done the same way each time, and somebody must be able to show later that they were.

## What you see

| Column | What it is |
| --- | --- |
| {{ui:modules.pm.checklists.col.name}} | The checklist. Click it to [open it](checklist.md) |
| {{ui:modules.pm.checklists.col.scope}} | {{ui:modules.pm.checklists.scopeWorkspace}}, which every project can use, or the one project it belongs to |
| {{ui:modules.pm.checklists.col.version}} | Its newest version |
| {{ui:modules.pm.checklists.col.status}} | {{ui:modules.pm.checklists.live}} or {{ui:modules.pm.checklists.archived}} |

## What you can do

- **Make a checklist for the workspace.** Click **{{ui:modules.pm.checklists.new}}**. See [a new checklist](checklist-new.md). A project's checklist is made on the [project's own page](project-checklists.md).
- **Go through one.** Open the **{{ui:modules.pm.checklists.tabs.records}}** tab and click **{{ui:modules.pm.checklists.records.new}}**, or start one from a work item.

## What happens next

A checklist changes only by saving a new version. The records started before stay on the version they began with, until somebody moves them.

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| {{ui:modules.pm.checklists.empty}} | Nobody has made one | An Owner or Admin of the module makes one here, or anybody who works on a project makes one there |
| {{ui:modules.pm.checklists.loadFailed}} | The list could not be read | Reload the page |

## Related

- [One checklist](checklist.md)
- [{{ui:modules.pm.checklists.records.title}}](checklist-records.md)
- [A project's checklists](project-checklists.md)
