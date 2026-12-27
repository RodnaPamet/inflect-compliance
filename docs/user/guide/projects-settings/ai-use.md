---
route: /t/[tenantSlug]/admin/pm/ai-use
---

# AI use

This page shows how much AI the module used in this workspace, month by month, by kind and by project.

## Where to find it

On the {{ui:modules.names.PM}} home page, click **{{ui:modules.pm.workItems.myWork.settings}}**. On the {{ui:modules.pm.settings.sections.aiUse.title}} card, click **{{ui:modules.pm.settings.sections.aiUse.open}}**.

## Who can use it

| Action | Roles in {{ui:modules.names.PM}} |
| --- | --- |
| Read it | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}} |

Nothing is changed here.

## What it is for

Use it to see what agents and drafted texts come to in a month, and which projects use the most.

## What you see

**{{ui:modules.pm.aiUse.limit.title}}:** whether there is a limit on a month, and how much of it is used. While there is none, it says: {{ui:modules.pm.aiUse.limit.unlimited}}

**A card for each month,** the current one first. A month begins and ends at midnight UTC. Each card has:

- the total, in tokens. A token is a piece of a word, and it is what AI providers measure by.
- **{{ui:modules.pm.aiUse.month.runs}}:** what agents used on work items that were given to them. A run counts in the month it started in.
- **{{ui:modules.pm.aiUse.month.answers}}:** drafted status reports, and suggestions for requests in Intake.
- **{{ui:modules.pm.aiUse.month.byProject}}:** the projects whose agents used the most, first. A private project that you do not see has no name here. What its agents used is in **{{ui:modules.pm.aiUse.month.otherProjects}}**.

**{{ui:modules.pm.aiUse.leftOut.title}}:** what else uses AI in the workspace and is not in these numbers. Search by meaning is not in them either, because it asks no AI provider.

The page shows numbers only. What people asked and what the AI answered is not on it.

## What you can do

- **Open a project.** Click its name.
- **Hold down what a project's agents use.** On the project's page, click **{{ui:modules.pm.workItems.projects.tokenBudget.open}}**. See [One project](../projects/project-detail.md).

## What happens next

The numbers grow as agents work. If your plan has a monthly limit, the Owners and Admins of the module are told once when 80 percent of it is used. When it is used up, no new agent run, draft or suggestion starts until the next month. What was already running goes on, and everything people do themselves goes on as before.

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| {{ui:modules.pm.aiUse.month.unused}} | Nobody used an agent, a draft or a suggestion in that month | Nothing |
| {{ui:modules.pm.aiUse.loadFailed}} | The numbers did not arrive | Load the page again |

## Related

- [{{ui:modules.pm.settings.title}}](overview.md)
- [One project](../projects/project-detail.md)
