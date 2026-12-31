---
route: /t/[tenantSlug]/admin/pm/work-item-types
---

# {{ui:modules.pm.settings.types.title}}

A type says what kind of work an item is, such as a feature, a bug or a question. This page lists the workspace's types.

## Where to find it

On the {{ui:modules.names.PM}} home page, click **{{ui:modules.pm.workItems.myWork.settings}}**. On the {{ui:modules.pm.settings.sections.workItemTypes.title}} card, click **{{ui:modules.pm.settings.sections.workItemTypes.open}}**.

## Who can use it

| Action | Roles in {{ui:modules.names.PM}} |
| --- | --- |
| Make, change and archive types | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}} |

## What it is for

Use types when different kinds of work need different answers: a bug needs steps to repeat it, a question needs somebody to answer it, a drawing needs a review. If all your work is alike, the first three types are enough.

## What you see

Each type, whether it can be chosen, and its review. **{{ui:modules.pm.settings.types.reviewRequired}}** means an item of this type cannot be done before it is signed off.

## What you can do

- **Make a type.** Click **{{ui:modules.pm.settings.types.create}}** and name it.
- **Add questions.** Click **{{ui:modules.pm.settings.types.question.add}}**. An item of this type needs a due date and somebody it waits on, and one of its comments can be marked as the answer.
- **Say which fields it needs.** Click the [type's name](work-item-type.md).
- **Say who signs it off.** Click [{{ui:modules.pm.settings.types.reviewSteps}}](review-steps.md).
- **{{ui:modules.pm.settings.common.rename}}** or **{{ui:modules.pm.settings.common.archive}}** it. A type cannot be deleted, because old items keep it. An archived type makes no copies either: when the next copy of an item that [repeats](../projects/work-item-detail.md) is due, its repeat goes on hold and says why.

## What happens next

A new type can be chosen on every new item in the workspace, in every team.

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| {{ui:modules.pm.settings.types.empty}} | There is no team | [Make a team](teams.md) |
| A message that the name is taken | Two types cannot have the same name. An archived one counts too | Choose another, or unarchive the old one |

## Related

- [One type's fields](work-item-type.md)
- [One type's review steps](review-steps.md)
