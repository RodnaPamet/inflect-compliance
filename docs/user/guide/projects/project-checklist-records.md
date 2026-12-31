---
route: /t/[tenantSlug]/pm/projects/[projectKey]/checklists/records
---

# A project's checklist records

This page lists every time a checklist was gone through in one project, the newest first.

## Where to find it

On a [project's checklists](project-checklists.md), click the **{{ui:modules.pm.checklists.tabs.records}}** tab.

## Who can use it

| Action | Roles in {{ui:modules.names.PM}} |
| --- | --- |
| Read the records | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}}, {{ui:admin.members.moduleRole.roles.MEMBER}}, {{ui:admin.members.moduleRole.roles.VIEWER}} |
| Start one | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}}, {{ui:admin.members.moduleRole.roles.MEMBER}} |

## What it is for

Use it to show what was checked in this project, by whom, and with what result.

## What you see

The same columns as on the page of [all records](checklist-records.md), without the project. Records of workspace checklists that were done in this project stand here too.

## What you can do

Click **{{ui:modules.pm.checklists.records.new}}** to start one in this project, filter by status, or click a record to [open it](checklist-record.md).

## What happens next

The new record opens, ready for the first check.

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| {{ui:modules.pm.checklists.records.empty}} | No checklist was gone through here | Start one |
| No button to start one | The project is archived, or your role only reads | Ask an Owner or Admin of the module |

## Related

- [One checklist record](checklist-record.md)
- [{{ui:modules.pm.checklists.records.title}}](checklist-records.md)
