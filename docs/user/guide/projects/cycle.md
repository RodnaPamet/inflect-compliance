---
route: /t/[tenantSlug]/pm/cycles/[cycleId]
---

# One cycle

This page shows one cycle of a team: how far it is, and the work in it.

## Where to find it

In the {{ui:modules.names.PM}} sidebar, click **{{ui:modules.pm.nav.cycles}}**, then the cycle.

## Who can use it

| Action | Roles in {{ui:modules.names.PM}} |
| --- | --- |
| See it | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}}, {{ui:admin.members.moduleRole.roles.MEMBER}}, {{ui:admin.members.moduleRole.roles.VIEWER}} |
| Change its name or dates, or delete it | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}}, {{ui:admin.members.moduleRole.roles.MEMBER}} |
| Put work in it or take it out | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}}, {{ui:admin.members.moduleRole.roles.MEMBER}} |

## What it is for

Use it at the start of a cycle to fill it, during it to see whether the team is on course, and at the end to talk about what was left over.

## What you see

**The figures:**

| Figure | What it is |
| --- | --- |
| {{ui:modules.pm.cycles.stats.scope}} | The items in the cycle, without the cancelled ones |
| {{ui:modules.pm.cycles.stats.started}} and {{ui:modules.pm.cycles.stats.completed}} | How many of them are at work, and how many are done |
| {{ui:modules.pm.cycles.stats.percent}} | The share that is done |
| {{ui:modules.pm.cycles.stats.daysLeft}} | The days left in the cycle |

**{{ui:modules.pm.cycles.burnUp.title}}** draws the first three for each day. When the line of the scope rises, work was added on the way. If the team estimates its work, **{{ui:modules.pm.cycles.burnUp.measure.label}}** switches from items to the team's points or hours. **{{ui:modules.pm.cycles.burnUp.showTable}}** gives the same numbers as text.

**A forecast** of when the open items are likely to be done, if your role may see analytics.

**The work items,** as a list, a board, a timeline or a calendar. They work as on the [{{ui:modules.pm.workItems.list.title}}](work-items.md) page.

## What you can do

- **Fill the cycle.** Click **{{ui:modules.pm.workItems.list.create}}** for new work. For existing work, open an item of the same team and choose this cycle.
- **Take an item out.** Open it and choose another cycle, or none.
- **Change the name or the dates.** Click **{{ui:modules.pm.cycles.edit}}**. A cycle that has started keeps its first day, and a completed one cannot be changed.
- **Delete it.** **{{ui:modules.pm.cycles.delete}}** is offered while the cycle is upcoming.

## What happens next

In the night after the last day, Inflect closes the cycle. Open items move to the next cycle or leave it, as the team's schedule says. The completed cycle stays here to look back on.

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| {{ui:modules.pm.workItems.list.empty}} | Nothing is planned for this cycle | Add an item, or choose this cycle on existing ones |
| {{ui:modules.pm.cycles.burnUp.empty}} | The cycle has not begun | Wait for its first day |
| {{ui:modules.pm.cycles.burnUp.truncated}} | The chart is cut, the figures above it are not | Read the figures |
| Page not found | The cycle was deleted | Go back to {{ui:modules.pm.nav.cycles}} |

## Related

- [{{ui:modules.pm.nav.cycles}}](cycles.md)
- [{{ui:modules.pm.workItems.list.title}}](work-items.md)
