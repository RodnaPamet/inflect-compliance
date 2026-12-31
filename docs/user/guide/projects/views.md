---
route: /t/[tenantSlug]/pm/views
---

# {{ui:modules.pm.nav.views}}

The {{ui:modules.pm.nav.views}} page lists the saved views you can use: your own and those colleagues shared. A view keeps a way of looking at work items under a name.

## Where to find it

In the {{ui:modules.names.PM}} sidebar, click **{{ui:modules.pm.nav.views}}**.

## Who can use it

| Action | Roles in {{ui:modules.names.PM}} |
| --- | --- |
| See the page and open a view, save a view for yourself | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}}, {{ui:admin.members.moduleRole.roles.MEMBER}}, {{ui:admin.members.moduleRole.roles.VIEWER}} |
| Share a view | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}}, {{ui:admin.members.moduleRole.roles.MEMBER}} |
| Change or rename a view | Whoever made it |
| Delete a view | Whoever made it. {{ui:admin.members.moduleRole.roles.OWNER}} and {{ui:admin.members.moduleRole.roles.ADMIN}} can delete a shared one too |

## What it is for

Use it to come back to the same question every day, such as "what is overdue in my team", without setting the filters again.

## What you see

| Column | What it is |
| --- | --- |
| {{ui:modules.pm.views.col.name}} | The view. Click it to open it |
| {{ui:modules.pm.views.col.scope}} | The page it belongs to: {{ui:modules.pm.views.scopeWorkspace}}, or one project |
| {{ui:modules.pm.views.col.layout}} | {{ui:modules.pm.views.layout.LIST}}, {{ui:modules.pm.views.layout.BOARD}}, {{ui:modules.pm.views.layout.TIMELINE}} or {{ui:modules.pm.views.layout.CALENDAR}} |
| {{ui:modules.pm.views.col.visibility}} | {{ui:modules.pm.views.personal}}, which only you see, or {{ui:modules.pm.views.shared}} |

## What you can do

Here you only open views. You make and change them on the page they belong to, [{{ui:modules.pm.workItems.list.title}}](work-items.md) or a [project's page](project-detail.md):

- **Save.** Set the filters, the order, the layout, the swimlanes and the columns, click **{{ui:modules.pm.views.save}}** and give it a name. Tick **{{ui:modules.pm.views.shareWithEveryone}}** to share it.
- **Change.** Choose the view in the **{{ui:modules.pm.views.menu}}** menu, change what you see, and click **{{ui:modules.pm.views.update}}**.
- **Rename, or share later.** Choose the view and click **{{ui:modules.pm.views.rename}}**.
- **Delete.** Choose the view and click **{{ui:modules.pm.views.delete}}**. You can undo it for a few seconds.

## What happens next

A view stores the question, not the answer: it always shows the items that match today. A shared view shows each person only what they may see.

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| {{ui:modules.pm.views.empty}} | You have no view, and nobody shared one | Save one |
| {{ui:modules.pm.views.truncated}} | There are more than 200 | Delete the ones nobody uses |
| {{ui:modules.pm.views.loadFailed}} | The list could not be read | Reload the page |

## Related

- [{{ui:modules.pm.workItems.list.title}}](work-items.md)
- [One project](project-detail.md)
