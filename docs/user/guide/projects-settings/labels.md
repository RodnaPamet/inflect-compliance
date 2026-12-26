---
route: /t/[tenantSlug]/admin/pm/labels
---

# {{ui:modules.pm.settings.labels.title}}

A label is a word you put on work items so that you can find them together. This page lists the workspace's labels.

## Where to find it

On the {{ui:modules.names.PM}} home page, click **{{ui:modules.pm.workItems.myWork.settings}}**. On the {{ui:modules.pm.settings.sections.labels.title}} card, click **{{ui:modules.pm.settings.sections.labels.open}}**.

## Who can use it

| Action | Roles in {{ui:modules.names.PM}} |
| --- | --- |
| Make, rename and delete labels | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}} |
| Put labels on work items | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}}, {{ui:admin.members.moduleRole.roles.MEMBER}} |

## What it is for

Use labels for what cuts across projects, such as a customer, a building or a subject. For a step of the work use a [state](team.md), and for a kind of work a [type](work-item-types.md).

## What you see

Each label, and whether the whole workspace can use it or one team.

## What you can do

- **Make a label.** Click **{{ui:modules.pm.settings.labels.create}}**, name it, and choose under **{{ui:modules.pm.settings.labels.scope}}** who can use it. This cannot be changed later.
- **{{ui:modules.pm.settings.common.rename}}** it. Every item that has it shows the new name.
- **{{ui:modules.pm.settings.common.delete}}** it. It is taken off every item that has it.

## What happens next

The label can be chosen on work items at once, and lists can be filtered by it.

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| {{ui:modules.pm.settings.labels.empty}} | Nobody has made one | Make one when you need it |
| A message that the name is taken | Two labels in the same place cannot have the same name | Use the one that exists |

## Related

- [{{ui:modules.pm.workItems.list.title}}](../projects/work-items.md)
