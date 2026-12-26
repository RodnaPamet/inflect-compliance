---
route: /t/[tenantSlug]/admin/pm/recipient-lists
---

# The workspace's recipient lists

A recipient list is a named group of colleagues to notify. This page holds the lists that every project can use.

## Where to find it

On the {{ui:modules.names.PM}} home page, click **{{ui:modules.pm.workItems.myWork.settings}}**. On the {{ui:modules.pm.settings.sections.recipientLists.title}} card, click **{{ui:modules.pm.settings.sections.recipientLists.open}}**.

## Who can use it

| Action | Roles in {{ui:modules.names.PM}} |
| --- | --- |
| Make and change the workspace's lists | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}} |
| Use them in a project | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}}, {{ui:admin.members.moduleRole.roles.MEMBER}} |

## What it is for

Use it for groups that many projects need, such as the people who sign off drawings. A group that only one project needs belongs to [that project's lists](../projects/project-recipient-lists.md).

## What you see

Each list with its name, its description and the people on it. Archived lists are folded away at the bottom.

## What you can do

Make a list, add people, take them off, change its name, and archive or restore it. All of it works as described for [a project's lists](../projects/project-recipient-lists.md).

## What happens next

The list can be chosen in a work item's watchers, in review steps, for a project's [intake](intake.md), for status reports and in automation rules. Being on a list gives nobody access to anything.

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| {{ui:modules.pm.recipientLists.empty}} | The workspace has no list | Make one when you name the same people a second time |
| {{ui:modules.pm.recipientLists.readOnly}} | Your role may read and not change | Ask an Owner or Admin of the module |

## Related

- [A project's recipient lists](../projects/project-recipient-lists.md)
- [One type's review steps](review-steps.md)
