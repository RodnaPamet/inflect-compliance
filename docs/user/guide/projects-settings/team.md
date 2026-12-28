---
route: /t/[tenantSlug]/admin/pm/teams/[teamId]
---

# One team's workflow

This page holds the steps, called states, that a team's work goes through.

## Where to find it

On the {{ui:modules.names.PM}} home page, click **{{ui:modules.pm.workItems.myWork.settings}}**. On the {{ui:modules.pm.settings.sections.teams.title}} card, click **{{ui:modules.pm.settings.sections.teams.open}}**. Then click the team.

## Who can use it

| Action | Roles in {{ui:modules.names.PM}} |
| --- | --- |
| Change the workflow | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}} |

## What it is for

Use it to make the board look like the way the team really works. Keep it short: every state is a question a person has to answer again and again.

## What you see

The states in order. Each belongs to a category, which tells Inflect what the state means:

| Category | What it means |
| --- | --- |
| {{ui:modules.pm.workItems.category.BACKLOG}} | An idea nobody has promised |
| {{ui:modules.pm.workItems.category.UNSTARTED}} | Agreed and not begun |
| {{ui:modules.pm.workItems.category.STARTED}} | Somebody works on it, or it is in review |
| {{ui:modules.pm.workItems.category.DONE}} | Finished |
| {{ui:modules.pm.workItems.category.CANCELLED}} | It is not going to be done |

Progress, forecasts and every figure count categories, so you can name the states as you like. The state marked **{{ui:modules.pm.settings.states.default}}** is where new work begins.

## What you can do

- **Add a state.** Click **{{ui:modules.pm.settings.states.create}}**, give it a name and choose the category. The category cannot be changed later.
- **Change the order** with **{{ui:modules.pm.settings.states.moveUp}}** and **{{ui:modules.pm.settings.states.moveDown}}**, inside the category.
- **Choose where new work begins** with **{{ui:modules.pm.settings.states.makeDefault}}**.
- **{{ui:modules.pm.settings.common.rename}}** a state. Its items stay in it.
- **{{ui:modules.pm.settings.common.archive}}** a state you no longer use. Items in it keep it, and nobody can choose it.
- **{{ui:modules.pm.settings.common.delete}}** a state, and choose the state its items move to.

## What happens next

The board and the lists of the team's projects show the change at once. Work in other teams is not touched.

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| A message that the default state cannot be archived or deleted | New work needs a place to begin | Make another state the default first |
| A message that a team keeps at least one state | A team needs a state for done work and one for cancelled work | Add another in that category first |
| {{ui:modules.pm.settings.states.notFound}} | It was deleted | Go back to the teams |

## Related

- [{{ui:modules.pm.settings.teams.title}}](teams.md)
- [{{ui:modules.pm.workItems.list.title}}](../projects/work-items.md)
