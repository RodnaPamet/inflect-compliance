---
route: /t/[tenantSlug]/admin/pm/teams
---

# {{ui:modules.pm.settings.teams.title}}

A team is a group that works in the same steps. It owns projects, a workflow, its cycles and its working calendar. This page lists the teams.

## Where to find it

On the {{ui:modules.names.PM}} home page, click **{{ui:modules.pm.workItems.myWork.settings}}**. On the {{ui:modules.pm.settings.sections.teams.title}} card, click **{{ui:modules.pm.settings.sections.teams.open}}**.

## Who can use it

| Action | Roles in {{ui:modules.names.PM}} |
| --- | --- |
| Make, change and delete teams | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}} |

## What it is for

Make one team for each group that works in its own way. A small workspace needs only one. A team is not a list of people: members work on any project they can see.

## What you see

Each team with the unit it estimates in, and a link to its [workflow](team.md).

## What you can do

**Make a team.** Click **{{ui:modules.pm.settings.teams.create}}**, give it a name, and choose how it estimates:

| {{ui:modules.pm.settings.teams.estimateUnit.legend}} | When to choose it |
| --- | --- |
| {{ui:modules.pm.settings.teams.estimateUnit.OFF}} | You do not estimate |
| {{ui:modules.pm.settings.teams.estimateUnit.POINTS}} | You compare sizes and not time |
| {{ui:modules.pm.settings.teams.estimateUnit.HOURS}} | You want to compare work with the hours people have. The [workload](../projects/workload.md) counts only hours |

**Change the name or the unit.** Click **{{ui:modules.pm.settings.common.edit}}**. A change of the unit keeps the old estimates out of sight, and shows them again if you change back.

**Change the steps of the work.** Click **{{ui:modules.pm.settings.teams.editWorkflow}}**.

**Delete a team.** Click **{{ui:modules.pm.settings.common.delete}}**. This works only for a team without projects. Archived projects count, and so does a deleted one while it can still be [brought back](projects.md), which is 30 days. A project cannot be moved to another team.

## What happens next

{{ui:modules.pm.settings.teams.description}} The next thing a new team needs is a [project](projects.md).

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| {{ui:modules.pm.settings.teams.empty}} | The workspace is new | Make the first team |
| A message that the name is taken | Two teams cannot have the same name | Choose another |
| A message that a team still has projects, with their names | Its projects would be left without a team | Keep the team, and archive its projects if they are over. If nobody needs them, delete them first |
| A message that a team cannot be deleted yet | Only deleted projects are left in it, and they can still be brought back | Try again the day after the last one the message names |

## Related

- [One team's workflow](team.md)
- [{{ui:modules.pm.settings.sections.projects.title}}](projects.md)
