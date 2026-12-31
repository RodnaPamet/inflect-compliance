---
route: /t/[tenantSlug]/pm/projects/[projectKey]/checklists/new
---

# A new checklist for a project

This page makes a checklist that belongs to one project.

## Where to find it

On a [project's checklists](project-checklists.md), click **{{ui:modules.pm.checklists.new}}**.

## Who can use it

| Action | Roles in {{ui:modules.names.PM}} |
| --- | --- |
| Make a checklist for a project | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}}, {{ui:admin.members.moduleRole.roles.MEMBER}} |

## What you see

The same form as for a [workspace checklist](checklist-new.md), with one setting more. A section that needs a signature can name a **{{ui:modules.pm.checklists.editor.defaultSigner}}**. {{ui:modules.pm.checklists.editor.defaultSignerHint}}

## What you can do

Name the checklist, add its sections and checks, choose their rules, and click **{{ui:modules.pm.checklists.editor.create}}**.

## What happens next

The checklist is saved as version 1. It can be used in this project only.

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| {{ui:modules.pm.checklists.editor.addASection}} | The checklist is still empty | Add a section and a check |
| {{ui:modules.pm.checklists.editor.saveFailed}} | A title is missing, or the project has a checklist with this name | Read the message beside it |
| Page not found | The project is archived, or your role may not make one | Ask an Owner or Admin of the module |

## Related

- [A project's checklists](project-checklists.md)
- [One checklist](checklist.md)
