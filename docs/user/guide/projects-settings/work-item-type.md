---
route: /t/[tenantSlug]/admin/pm/work-item-types/[typeId]
---

# One type's fields

This page says which fields an item of one type must have, may have, or does not show.

## Where to find it

On the {{ui:modules.names.PM}} home page, click **{{ui:modules.pm.workItems.myWork.settings}}**. On the {{ui:modules.pm.settings.sections.workItemTypes.title}} card, click **{{ui:modules.pm.settings.sections.workItemTypes.open}}**. Then click the type's name.

## Who can use it

| Action | Roles in {{ui:modules.names.PM}} |
| --- | --- |
| Change the fields | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}} |

## What it is for

Use it to get complete items without asking people again, and to hide what a kind of work never uses.

## What you see

The fields every item can have, such as the assignee, the due date, the priority or the estimate, each with a rule:

| Rule | What it does |
| --- | --- |
| {{ui:modules.pm.workItems.fieldSet.requirement.REQUIRED}} | The field must be filled while the item is open |
| {{ui:modules.pm.workItems.fieldSet.requirement.OPTIONAL}} | It is shown and may stay empty |
| {{ui:modules.pm.workItems.fieldSet.requirement.HIDDEN}} | It is not shown and takes no value |

## What you can do

Choose another rule beside a field. It is saved at once.

Fields of your own, such as a building number, belong to a project. You add them, and set their rule for each type, under **{{ui:modules.pm.settings.projects.fields}}** in the [projects settings](projects.md).

## What happens next

The rule holds in every project. Items that already exist are not changed. If a required field is empty on one, it is asked for when somebody changes the item.

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| {{ui:modules.pm.settings.typeFields.notFound}} | The address is wrong | Go back to the types |
| {{ui:modules.pm.settings.common.failed}} | The rule was not saved | Choose it again |

## Related

- [{{ui:modules.pm.settings.types.title}}](work-item-types.md)
- [One type's review steps](review-steps.md)
