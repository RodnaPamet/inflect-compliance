---
route: /t/[tenantSlug]/pm/projects/[projectKey]/status
---

# A project's {{ui:modules.pm.projectStatus.title}}

The {{ui:modules.pm.projectStatus.title}} page says what happened in a project over a period, what is blocked today, and what puts the project at risk. Everything on it is worked out from the work items. Nobody writes it.

## Where to find it

Open a [project](project-detail.md) and click **{{ui:modules.pm.projectStatus.open}}** at the top.

## Who can use it

| Action | Roles in {{ui:modules.names.PM}} |
| --- | --- |
| See the status | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}}, {{ui:admin.members.moduleRole.roles.MEMBER}}, {{ui:admin.members.moduleRole.roles.VIEWER}} |
| See people over capacity | Those of them who may see workload |

## What it is for

Use it before a meeting about the project, or to see early that a date is in danger.

## What you see

**The period,** at the top: the last 1, 2, 4 or 12 weeks, or two dates of your own. What was done, added or moved is counted in the period. What is open or blocked, and the risks, are as of today.

**The figures:** how many items are open, done, added, moved out, slipped and blocked.

**{{ui:modules.pm.projectStatus.signals.title}}.** Four questions, each answered with {{ui:modules.pm.projectStatus.signals.state.raised}}, {{ui:modules.pm.projectStatus.signals.state.clear}} or {{ui:modules.pm.projectStatus.signals.state.unknown}}:

| Risk | When it is raised |
| --- | --- |
| {{ui:modules.pm.projectStatus.signals.longStarted.title}} | An item has been in progress longer than 85% of the team's own items took |
| {{ui:modules.pm.projectStatus.signals.criticalBlockers.title}} | An open item holds up another on the critical path, the chain that decides when the project ends |
| {{ui:modules.pm.projectStatus.signals.scopeGrowth.title}} | More work came in than was finished in the period |
| {{ui:modules.pm.projectStatus.signals.overCapacity.title}} | Somebody with work on this project has more than their hours in some week, over all their projects |

**{{ui:modules.pm.projectStatus.listsHeading}}.** The items behind the figures: {{ui:modules.pm.projectStatus.done.title}}, {{ui:modules.pm.projectStatus.added.title}}, {{ui:modules.pm.projectStatus.left.title}}, {{ui:modules.pm.projectStatus.slipped.title}} and {{ui:modules.pm.projectStatus.blocked.title}}. "Slipped" means that a due date moved later in the period.

## What you can do

- **Choose another period.**
- **Open an item** by clicking its key.
- **Write a report.** Click **{{ui:modules.pm.statusReports.open}}** to go to the project's [status reports](status-reports.md), which keep a period's figures and add your words.

## What happens next

The page is worked out each time you open it, so tomorrow it can say something else. A status report keeps what it said on one day.

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| {{ui:modules.pm.projectStatus.quiet.title}} | {{ui:modules.pm.projectStatus.quiet.description}} | Choose a longer period |
| {{ui:modules.pm.projectStatus.signals.state.unknown}} beside a risk | There is too little history, or no item has dates | Give items dates. The history comes with time |
| {{ui:modules.pm.projectStatus.slipped.nothingRecorded}} | The period lies before Inflect recorded such changes | Choose a later period |
| A message that asks for a shorter period | Too much changed in it to be followed | Choose a shorter one |

## Related

- [{{ui:modules.pm.statusReports.title}}](status-reports.md)
- [One project](project-detail.md)
