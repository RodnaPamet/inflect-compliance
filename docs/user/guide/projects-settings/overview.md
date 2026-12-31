---
route: /t/[tenantSlug]/admin/pm
---

# {{ui:modules.pm.settings.title}}

This page leads to everything that is set once for the whole workspace: who the teams are, which steps work goes through, and what the module may do.

## Where to find it

On the {{ui:modules.names.PM}} home page, click **{{ui:modules.pm.workItems.myWork.settings}}**. If you see the administration menu, it has the same pages under {{ui:modules.names.PM}}.

## Who can use it

| Action | Roles in {{ui:modules.names.PM}} |
| --- | --- |
| Open the settings and change them | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}} |
| Make a copy of everything, allow a file that the malware check held back, and allow [public links](public-links.md) and [guests](guests.md) | {{ui:admin.members.moduleRole.roles.OWNER}} |

If your workspace uses custom roles, somebody may be able to open the settings and not to change them. They read: {{ui:modules.pm.settings.readOnly}}

## What it is for

Use it once when you start, and again when a team changes how it works. Most teams need very little of it.

## What you see

A card for each part, with a line that says what it is for. Some cards show how many there are in this workspace.

| Card | Guide |
| --- | --- |
| {{ui:modules.pm.settings.sections.teams.title}} | [Teams](teams.md) and [a team's workflow](team.md) |
| {{ui:modules.pm.settings.sections.workItemTypes.title}} | [Work item types](work-item-types.md) |
| {{ui:modules.pm.settings.sections.labels.title}} | [Labels](labels.md) |
| {{ui:modules.pm.settings.sections.projects.title}} | [Projects](projects.md) |
| {{ui:modules.pm.settings.sections.projectTemplates.title}} | [Project templates](project-templates.md) |
| {{ui:modules.pm.settings.sections.intake.title}} | [Intake settings](intake.md) |
| {{ui:modules.pm.settings.sections.recipientLists.title}} | [Recipient lists](recipient-lists.md) |
| {{ui:modules.pm.settings.sections.workingCalendars.title}} | [Working calendars](working-calendars.md) |
| {{ui:modules.pm.settings.sections.calendarSync.title}} | [Calendar sync settings](calendar-sync.md) |
| {{ui:modules.pm.settings.sections.chat.title}} | [Chat settings](chat.md) |
| {{ui:modules.pm.settings.sections.timeTracking.title}} | [Time tracking settings](time-tracking.md) |
| {{ui:modules.pm.settings.sections.workload.title}} | [Workload settings](workload.md) |
| {{ui:modules.pm.settings.sections.files.title}} | [File settings](files.md) |
| {{ui:modules.pm.settings.sections.aiUse.title}} | [AI use](ai-use.md) |
| {{ui:modules.pm.settings.sections.publicLinks.title}} | [Public links](public-links.md) |
| {{ui:modules.pm.settings.sections.guests.title}} | [Guests](guests.md) |
| {{ui:modules.pm.settings.sections.firms.title}} | [Firms](firms.md) |
| {{ui:modules.pm.settings.sections.webhooks.title}} | [Webhooks](webhooks.md) and [one webhook's deliveries](webhook.md) |
| {{ui:modules.pm.settings.sections.import.title}} | [Import](import.md) |
| {{ui:modules.pm.settings.sections.export.title}} | [Export everything](export.md) |
| {{ui:modules.pm.settings.sections.electricalDesign.title}} | [Electrical design settings](electrical-design.md) |
| {{ui:modules.pm.settings.sections.electricalEquipment.title}} | [Equipment library](electrical-equipment.md) |

## What you can do

**Start a workspace.** You need three things, in this order:

1. [A team](teams.md). It comes with a workflow, and the first team also brings the work item types Feature, Bug and Chore.
2. [A project](projects.md) for that team, with a key.
3. People. Give each member a role in {{ui:modules.names.PM}} on the workspace's [members page](../admin/members.md).

If the work is in another tool today, [import it](import.md) instead of typing it again.

**Change something later.** Click its card. Nothing here has to be decided on the first day.

## What happens next

A change applies to the whole workspace at once. It is kept in the audit log with your name.

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| {{ui:modules.pm.settings.sections.countNone}} on a card | Nothing of this kind exists | Make the first one if you need it |
| {{ui:modules.pm.settings.readOnly}} | Your role may read and not change | Ask an Owner or Admin of the module |
| {{ui:modules.pm.settings.unseenWhileReadOnly}} | The module's plan or trial has run out or is on hold, and this page cannot be read without the right to change it | Tell an owner of your organization. Nothing on the page is lost |
| {{ui:admin.forbidden.title}} | Your role in the module may not open the settings | Ask an Owner or Admin of the module |

## Related

- [{{ui:modules.names.PM}} home](../projects/my-work.md)
- [Members](../admin/members.md)
