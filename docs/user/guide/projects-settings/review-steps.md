---
route: /t/[tenantSlug]/admin/pm/work-item-types/[typeId]/review-steps
---

# One type's review steps

This page says who looks at an item of one type before it is done.

## Where to find it

On the {{ui:modules.names.PM}} home page, click **{{ui:modules.pm.workItems.myWork.settings}}**. On the {{ui:modules.pm.settings.sections.workItemTypes.title}} card, click **{{ui:modules.pm.settings.sections.workItemTypes.open}}**. Then click **{{ui:modules.pm.settings.types.reviewSteps}}** beside the type.

## Who can use it

| Action | Roles in {{ui:modules.names.PM}} |
| --- | --- |
| Change the steps | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}} |

## What it is for

Use it where work must be checked by somebody else in the same order every time, for example first by a colleague and then by the client's contact. For a single item, plan the review on the [item](../projects/work-item-detail.md) instead.

## What you see

The steps in order, each with its name, who must sign off, the working days they have, and the reviewers.

## What you can do

- **Add a step.** Click **{{ui:modules.pm.settings.typeReviewSteps.add}}**. Name it, choose people or [recipient lists](recipient-lists.md), choose whether everyone or any one of them must sign off, and give the working days.
- **Change the order** with **{{ui:modules.pm.settings.typeReviewSteps.moveUp}}** and **{{ui:modules.pm.settings.typeReviewSteps.moveDown}}**.
- **{{ui:modules.pm.settings.typeReviewSteps.edit}}** or **{{ui:modules.pm.settings.typeReviewSteps.remove}}** a step. You can undo a removal for a few seconds; until then the page takes no other change.
- **Hold the item until the review is over.** Turn on **{{ui:modules.pm.settings.typeReviewSteps.required}}**. An item can always be cancelled.

## What happens next

Every item of this type made from now on starts with these steps. They are planned, not sent: somebody sends the item for review when it is ready. Items that exist keep the steps they have. The person who does the work is never asked to review it.

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| {{ui:modules.pm.settings.typeReviewSteps.empty}} | Nothing is reviewed unless somebody plans it on the item | Add a step if you want one |
| {{ui:modules.pm.settings.typeReviewSteps.requiredWithoutSteps}} | The item waits for a review that nobody planned | Add a step |
| {{ui:modules.pm.settings.typeReviewSteps.nobody}} | The step names nobody | Edit it and choose people |

## Related

- [{{ui:modules.pm.settings.types.title}}](work-item-types.md)
- [One work item](../projects/work-item-detail.md)
