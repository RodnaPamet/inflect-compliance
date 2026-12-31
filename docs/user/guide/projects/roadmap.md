---
route: /t/[tenantSlug]/pm/roadmap
---

# {{ui:modules.pm.nav.roadmap}}

This page draws your initiatives and their projects over time, so that you see on one page what runs when.

## Where to find it

In the {{ui:modules.names.PM}} sidebar, click **{{ui:modules.pm.nav.roadmap}}**. The tabs at the top lead to the [goals](goals.md) and the [initiatives](initiatives.md).

## Who can use it

| Action | Roles in {{ui:modules.names.PM}} |
| --- | --- |
| See it | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}}, {{ui:admin.members.moduleRole.roles.MEMBER}}, {{ui:admin.members.moduleRole.roles.VIEWER}} |

Nothing can be changed on this page.

## What it is for

Use it to talk about the coming months with people who do not follow every work item: what is planned, what overlaps, and what runs past the date it was promised for.

## What you see

**The chart.** One row for each initiative, with its projects under it. A bar runs from the earliest to the latest planned date of the work under it. A diamond marks a due date. The marks for late work and for today are explained below the chart.

**{{ui:modules.pm.roadmap.view.unlinked}}.** The projects that belong to no initiative.

**{{ui:modules.pm.roadmap.view.noDates.heading}}.** What has no bar, because none of its work has a date.

**The table.** The same rows as text, with one more column, **{{ui:modules.pm.roadmap.view.col.flags}}**, that says in words what is late.

The bars show the dates people entered. They do not move work to where it could really be done; the timeline of the [work items](work-items.md) does that.

## What you can do

- **Switch between chart and table** with **{{ui:modules.pm.roadmap.view.chart}}** and **{{ui:modules.pm.roadmap.view.table}}**.
- **Look closer or wider** by choosing months or quarters.
- **Group by goal** instead of by initiative.
- **Filter** by goal, initiative, team, lead, health or status, and show archived ones.
- **Open the timeline of a row.** Click its bar, or **{{ui:modules.pm.roadmap.view.open}}** in the table. There you can change dates, if your role allows it.

Inflect remembers in this browser which view, scale and grouping you chose.

## What happens next

The bars follow the work items: when somebody changes a date there, the bar changes too.

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| {{ui:modules.pm.roadmap.view.empty}} | There are no initiatives with projects, or your filters hide them | Clear the filters, or [make an initiative](initiatives.md) |
| A notice that there are too many projects to show | More than 500 projects match | Filter by team, goal or initiative |
| {{ui:modules.pm.roadmap.view.loadFailed}} | Inflect could not read the plan | Click **{{ui:modules.pm.roadmap.view.retry}}** |

## Related

- [{{ui:modules.pm.goals.title}}](goals.md)
- [{{ui:modules.pm.initiatives.title}}](initiatives.md)
- [{{ui:modules.pm.workItems.list.title}}](work-items.md)
