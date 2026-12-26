---
route: /t/[tenantSlug]/pm/projects/[projectKey]/checklists
---

# A project's checklists

This page lists the checklists that belong to one project. The workspace's checklists, which every project can use, are on the [{{ui:modules.pm.checklists.title}}](checklists.md) page.

## Where to find it

Open a [project](project-detail.md) and click **{{ui:modules.pm.checklists.open}}** at the top.

## Who can use it

| Action | Roles in {{ui:modules.names.PM}} |
| --- | --- |
| Read them | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}}, {{ui:admin.members.moduleRole.roles.MEMBER}}, {{ui:admin.members.moduleRole.roles.VIEWER}} |
| Make and change them | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}}, {{ui:admin.members.moduleRole.roles.MEMBER}} |

## What it is for

Use it for steps that only this project needs. A checklist that several projects need belongs to the workspace.

## What you see

Each checklist with its version, and whether it is in use or archived. The **{{ui:modules.pm.checklists.tabs.records}}** tab lists the [records of this project](project-checklist-records.md).

## What you can do

- **Make one.** Click **{{ui:modules.pm.checklists.new}}**. See [a new checklist for a project](project-checklist-new.md).
- **Open one** to [read or change it](checklist.md).

## What happens next

A project template made from this project takes its checklists along, up to 20.

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| {{ui:modules.pm.checklists.empty}} | The project has none of its own | Make one, or use a workspace checklist |
| {{ui:modules.pm.checklists.projectArchived}} | Nothing can be changed | Unarchive the project first |

## Related

- [{{ui:modules.pm.checklists.title}}](checklists.md)
- [One checklist](checklist.md)
