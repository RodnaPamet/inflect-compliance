---
route: /t/[tenantSlug]/pm/projects/[projectKey]/intake
---

# One project's intake

This page shows the requests sent to one project, and nothing else. It works as the [{{ui:modules.pm.nav.intake}}](intake.md) page does for every project.

## Where to find it

On the [project's page](project-detail.md), click **{{ui:modules.pm.intake.open}}**. The number beside it says how many requests are new. The notification about a new request leads here too.

## Who can use it

| Action | Roles in {{ui:modules.names.PM}} |
| --- | --- |
| See the requests, accept, decline, merge, snooze and move them | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}}, {{ui:admin.members.moduleRole.roles.MEMBER}} |

## What it is for

Use it when you look after one project's requests and do not want to see the others.

## What you see

The project's requests in four lists, {{ui:modules.pm.intake.views.new}}, {{ui:modules.pm.intake.views.snoozed}}, {{ui:modules.pm.intake.views.spam}} and {{ui:modules.pm.intake.views.decided}}, with the selected request beside them.

## What you can do

Everything the [{{ui:modules.pm.nav.intake}}](intake.md) guide describes. A request you move to another project leaves this page.

## What happens next

An accepted request becomes a work item, in this project unless you choose another.

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| {{ui:modules.pm.intake.empty.new}} | Nothing waits for a decision | Nothing |
| Page not found | The project does not exist, or your role may not see requests | Check the address, or ask an Owner or Admin of the module |

## Related

- [{{ui:modules.pm.nav.intake}}](intake.md)
- [One project](project-detail.md)
