---
route: /t/[tenantSlug]/pm/cycles
---

# {{ui:modules.pm.nav.cycles}}

A cycle is a fixed stretch of time, often two weeks, in which a team does the work it chose for it. This page shows every team's cycles.

## Where to find it

In the {{ui:modules.names.PM}} sidebar, click **{{ui:modules.pm.nav.cycles}}**.

## Who can use it

| Action | Roles in {{ui:modules.names.PM}} |
| --- | --- |
| See the cycles | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}}, {{ui:admin.members.moduleRole.roles.MEMBER}}, {{ui:admin.members.moduleRole.roles.VIEWER}} |
| Make, change and delete cycles, and set the schedule | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}}, {{ui:admin.members.moduleRole.roles.MEMBER}} |

## What it is for

Use it when a team plans in short, equal steps: what fits in the next two weeks, how far are we, and what is left over. A team that does not work that way needs no cycles.

## What you see

For each team:

- **the current cycle,** with its dates, the days left, how many of its items are started and completed, and a bar;
- under **{{ui:modules.pm.cycles.upcoming}}**, the cycles that are ready to be filled;
- under **{{ui:modules.pm.cycles.completed}}**, the ones that are over.

**{{ui:modules.pm.cycles.status.ended}}** means the last day has passed and Inflect closes the cycle in the coming night.

## What you can do

**Let Inflect make the cycles.** Click **{{ui:modules.pm.cycles.schedule.open}}** beside the team. Choose:

| Field | What it does |
| --- | --- |
| {{ui:modules.pm.cycles.schedule.enabled}} | When it is off, you make each cycle yourself |
| {{ui:modules.pm.cycles.schedule.length}} | One to eight weeks |
| {{ui:modules.pm.cycles.schedule.firstStartsOn}} | The day from which all cycles are counted |
| {{ui:modules.pm.cycles.schedule.upcoming}} | One to six |
| {{ui:modules.pm.cycles.schedule.rollover}} | **{{ui:modules.pm.cycles.schedule.rolloverNext}}** or **{{ui:modules.pm.cycles.schedule.rolloverNone}}** |

**Make one yourself.** Click **{{ui:modules.pm.cycles.new}}** beside the team and give the dates. The name is optional. Two cycles of a team cannot overlap.

**Delete one.** Only an upcoming cycle can be deleted. Its items leave it and stay as they are.

**Open one.** Click its name to see [its work](cycle.md).

## What happens next

In the night after a cycle ends, Inflect closes it. Done and cancelled items stay in it. Open ones go where the schedule says. The work itself does not change.

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| {{ui:modules.pm.cycles.noTeams}} | Cycles belong to a team, and there is none | Ask an Owner or Admin of the module to make a team |
| {{ui:modules.pm.cycles.noCurrent}} | No cycle of this team includes today | Set a schedule, or make a cycle |
| {{ui:modules.pm.cycles.failed}} | The change was refused. The message under the form says why, for example because the dates overlap | Change the dates |

## Related

- [One cycle](cycle.md)
- [{{ui:modules.pm.workItems.list.title}}](work-items.md)
