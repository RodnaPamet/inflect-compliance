---
route: /t/[tenantSlug]/pm/checklists/new
---

# {{ui:modules.pm.checklists.editor.newTitle}}

This page makes a checklist for the whole workspace. To make one for a single project, use the [project's own page](project-checklist-new.md).

## Where to find it

On the [{{ui:modules.pm.checklists.title}}](checklists.md) page, click **{{ui:modules.pm.checklists.new}}**.

## Who can use it

| Action | Roles in {{ui:modules.names.PM}} |
| --- | --- |
| Make a workspace checklist | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}} |

## What you see

**{{ui:modules.pm.checklists.editor.details}}:** the name and a description.

**{{ui:modules.pm.checklists.editor.sections}}:** the content. A checklist has sections, and each section has checks. It can hold 30 sections and 300 checks.

| Setting | What it does |
| --- | --- |
| {{ui:modules.pm.checklists.editor.guidance}} | Tells whoever does the check how to do it |
| {{ui:modules.pm.checklists.editor.rule.evidenceRequired}} | A result needs a photo or a file |
| {{ui:modules.pm.checklists.editor.rule.failNeedsWorkItem}} | A check that fails must open a work item, or name one. You can say which type |
| {{ui:modules.pm.checklists.editor.rule.notApplicableAllowed}} | The check can be skipped as "Not applicable" |
| {{ui:modules.pm.checklists.editor.signOffRequired}} | One named person signs the section, and the next section opens only then |

**{{ui:modules.pm.checklists.editor.recipientList}}:** the people who get each completed record, with its PDF.

## What you can do

1. Give the checklist a name.
2. Click **{{ui:modules.pm.checklists.editor.addSection}}** and name the first section.
3. Click **{{ui:modules.pm.checklists.editor.addCheck}}** for each check, write it as something a person can answer, and tick its rules.
4. Order sections and checks by dragging them, or with **{{ui:modules.pm.checklists.editor.moveUp}}** and **{{ui:modules.pm.checklists.editor.moveDown}}**.
5. Click **{{ui:modules.pm.checklists.editor.create}}**.

## What happens next

The checklist is saved as version 1, and every project can use it.

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| {{ui:modules.pm.checklists.editor.addASection}} | The checklist is still empty | Add a section and a check |
| {{ui:modules.pm.checklists.editor.saveFailed}} | A title is missing, or the name is taken, also by an archived checklist | Read the message beside it |

## Related

- [One checklist](checklist.md)
- [{{ui:modules.pm.checklists.title}}](checklists.md)
