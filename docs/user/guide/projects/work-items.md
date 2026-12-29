---
route: /t/[tenantSlug]/pm/work-items
---

# {{ui:modules.pm.workItems.list.title}}

The {{ui:modules.pm.workItems.list.title}} page holds every work item of every project you can see. You can look at the same items as a list, a board, a timeline or a calendar.

## Where to find it

In the {{ui:modules.names.PM}} sidebar, click **{{ui:modules.pm.nav.workItems}}**. A project's own page, a cycle's and a milestone's show their items the same way, so this guide holds for them too.

## Who can use it

| Action | Roles in {{ui:modules.names.PM}} |
| --- | --- |
| See the items | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}}, {{ui:admin.members.moduleRole.roles.MEMBER}}, {{ui:admin.members.moduleRole.roles.VIEWER}} |
| Make, change, assign and move items | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}}, {{ui:admin.members.moduleRole.roles.MEMBER}} |
| Delete items and restore deleted ones | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}} |
| Save a view for yourself | All four |
| Share a view with everyone | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}}, {{ui:admin.members.moduleRole.roles.MEMBER}} |

## What it is for

Use it to find work across projects, to plan who does what, and to change many items at once. To look after one project, open its [own page](project-detail.md) instead.

## What you see

**At the top:** the {{ui:modules.pm.views.menu}} menu, a switch between the four layouts, and the settings of the layout you are in. If your role may see analytics, **{{ui:modules.pm.analytics.forecast.open}}** says when the items you are looking at are likely to be done.

**Search and filters.** Search finds an item by its key, its title, its description and its comments. You can filter by state, priority, type, label, assignee, project, due date, cycle, milestone, reviewer, goal and more. The filters are part of the page's address, so a link you send shows the same items.

### The four layouts

| Layout | What it shows |
| --- | --- |
| {{ui:modules.pm.workItems.layout.list}} | One row for each item. Choose the order and the columns at the top right. A project's own fields can be columns on its page |
| {{ui:modules.pm.workItems.layout.board}} | One card for each item, in a column for its state. Across projects the columns are the five categories: {{ui:modules.pm.workItems.category.BACKLOG}}, {{ui:modules.pm.workItems.category.UNSTARTED}}, {{ui:modules.pm.workItems.category.STARTED}}, {{ui:modules.pm.workItems.category.DONE}} and {{ui:modules.pm.workItems.category.CANCELLED}}. **{{ui:modules.pm.workItems.lanes.choose}}** split the board into rows, by assignee, priority or label for example. By {{ui:modules.pm.workItems.fields.waitingOn}}, each person and each [firm](../projects-settings/firms.md) that work waits on has a row |
| {{ui:modules.pm.workItems.layout.timeline}} | A bar for each item from its start date to its due date, with the items that block each other joined by lines. **{{ui:modules.pm.workItems.timeline.criticalPath}}** marks the items that decide when the work ends. **{{ui:modules.pm.workItems.timeline.table}}** shows the same as a table |
| {{ui:modules.pm.workItems.layout.calendar}} | A month, with each item on the day it is due. Cycles, milestones and projects' due dates can be shown with them |

The page remembers your layout, order, columns and swimlanes in this browser.

## What you can do

**Make an item.** Click **{{ui:modules.pm.workItems.list.create}}**. Give it a title and choose its project. The rest is optional, unless the item's type requires it: a required field is marked. If the project has templates, one can fill in the rest and add sub-items. On the board, the plus sign on a column makes an item in that state.

**Open an item.** Click its row, card or bar. It opens in a panel at the side. See [one work item](work-item-detail.md).

**Move a card.** Drag it to another column, or use the menu on the card. With the keyboard, press Space to pick it up, the arrow keys to move it and Space to drop it. Moving it to another column changes its state, and moving it to another swimlane changes that value, such as its assignee.

**Change dates on the timeline.** Drag a bar, or drag its end. Nothing is saved at once: **Change dates** first shows what the new dates do, which items they push later, whether there are new conflicts, and offers to move those items too. Draw a line from the end of one bar to the start of another to say that the first blocks the second.

**Change a due date on the calendar.** Drag an item to another day. The same preview opens. An item's start date moves with it.

**Change several items.** In the list, tick up to 100 rows. A bar appears with **{{ui:modules.pm.workItems.bulk.setState}}**, **{{ui:modules.pm.workItems.bulk.assign}}** and **{{ui:modules.pm.workItems.bulk.delete}}**. Across projects you set a category, and each item goes to its own team's state of that category.

**Save a view.** Click **{{ui:modules.pm.views.save}}** to keep the filters, the search, the order, the layout, the swimlanes and the columns under a name. Tick **{{ui:modules.pm.views.shareWithEveryone}}** to share it. Choose a view in the {{ui:modules.pm.views.menu}} menu to apply it. **{{ui:modules.pm.views.update}}** stores what you see now under the same name.

**Bring back a deleted item.** In the list, click **{{ui:modules.pm.workItems.deleted.open}}**, then **{{ui:modules.pm.workItems.deleted.restore}}**. {{ui:modules.pm.workItems.deleted.description}}

## What happens next

A change shows at once, here and for everybody who looks at the same items. If it is refused, the item goes back to where it was and a message says why. The person you assign an item to is told in their [{{ui:modules.pm.nav.inbox}}](inbox.md).

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| {{ui:modules.pm.workItems.list.empty}} | There is no work item in any project you see | Make one, or [import some](../projects-settings/import.md) |
| {{ui:modules.pm.workItems.list.noMatches}} | The search or the filters hide everything | Clear them |
| {{ui:modules.pm.workItems.list.recentMatches}} | The search word is very common | Add a second word |
| A message that begins "Narrow the filter" | A timeline shows at most 5,000 items, and a calendar at most 2,000 | Filter by project, assignee or cycle |
| {{ui:modules.pm.workItems.toast.conflict}} | A colleague changed the item while you did | Look at the item, then make your change again if it is still needed |
| {{ui:modules.pm.workItems.timeline.summary.addDates}} | No item has a start or due date | Give items dates. They are listed under {{ui:modules.pm.workItems.timeline.showNoDates}} |

## Related

- [One work item](work-item-detail.md)
- [{{ui:modules.pm.nav.views}}](views.md)
- [One project](project-detail.md)
