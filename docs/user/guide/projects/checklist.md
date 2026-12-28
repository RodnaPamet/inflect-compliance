---
route: /t/[tenantSlug]/pm/checklists/[checklistId]
---

# One checklist

This page shows a checklist with its sections and checks, and is where you change it. Each save makes a new version, and the old ones stay readable.

## Where to find it

On the [{{ui:modules.pm.checklists.title}}](checklists.md) page or on a [project's checklists](project-checklists.md), click a checklist's name.

## Who can use it

| Action | Roles in {{ui:modules.names.PM}} |
| --- | --- |
| Read it and its versions | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}}, {{ui:admin.members.moduleRole.roles.MEMBER}}, {{ui:admin.members.moduleRole.roles.VIEWER}} |
| Change, archive and restore a project's checklist | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}}, {{ui:admin.members.moduleRole.roles.MEMBER}} |
| Change, archive and restore a workspace checklist | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}} |

## What it is for

Use it to improve a checklist without touching what people have already recorded.

## What you see

The same parts as when a checklist is [made](checklist-new.md): {{ui:modules.pm.checklists.editor.details}}, {{ui:modules.pm.checklists.editor.sections}} and the {{ui:modules.pm.checklists.editor.recipientList}}. In a project's checklist, a section that needs a signature can also suggest who signs it.

**{{ui:modules.pm.checklists.versions.heading}}** at the bottom lists every version with who saved it and when. {{ui:modules.pm.checklists.versions.description}}

## What you can do

- **Change it.** Add, remove, reorder and rewrite sections and checks, then click **{{ui:modules.pm.checklists.editor.save}}**.
- **Change only who gets the records.** Choose another {{ui:modules.pm.checklists.editor.recipientList}} and save. This makes no new version.
- **Archive it.** Click **{{ui:modules.pm.checklists.editor.archive}}**. {{ui:modules.pm.checklists.editor.archiveBody}} **{{ui:modules.pm.checklists.editor.restore}}** brings it back. A checklist is never deleted.

## What happens next

New records use the new version. A record that is under way stays on its own version. Its page says that a newer one exists and lets whoever started it move it there.

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| {{ui:modules.pm.checklists.editor.readOnly}} | Your role may not change it | Ask an Owner or Admin of the module |
| {{ui:modules.pm.checklists.editor.archivedNote}} | Nothing can be changed | Restore it |
| {{ui:modules.pm.checklists.editor.addASection}} | Every check was removed | A checklist is never saved empty. Add one |

## Related

- [{{ui:modules.pm.checklists.records.title}}](checklist-records.md)
- [{{ui:modules.pm.checklists.editor.newTitle}}](checklist-new.md)
