---
route: /t/[tenantSlug]/pm/automations/analytics
---

# {{ui:modules.pm.automations.analytics.title}}

This page shows how busy the rules are and how often they fail.

## Where to find it

In the {{ui:modules.names.PM}} sidebar, click **{{ui:modules.pm.nav.automations}}**, then the **{{ui:modules.pm.automations.tabs.analytics}}** tab.

## Who can use it

| Action | Roles in {{ui:modules.names.PM}} |
| --- | --- |
| See it | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}}, {{ui:admin.members.moduleRole.roles.MEMBER}} |

## What it is for

Use it now and then to find a rule that fails often, one that never runs, or one that runs far too much.

## What you see

| Part | What it shows |
| --- | --- |
| {{ui:modules.pm.automations.analytics.figures.heading}} | How many rules there are, how many are on or on hold, how often they ran, and the share that succeeded and failed |
| {{ui:modules.pm.automations.analytics.chart.title}} | The days, divided by how the executions ended |
| {{ui:modules.pm.automations.analytics.tables.top}} | The rules that ran most |
| {{ui:modules.pm.automations.analytics.tables.slowest}} | The rules that took longest |
| {{ui:modules.pm.automations.analytics.tables.reasons}} | Why rules failed or did nothing |

Skipped executions count neither as succeeded nor as failed.

## What you can do

Choose 7, 30 or 90 days with **{{ui:modules.pm.automations.analytics.window}}**.

## What happens next

Nothing changes on this page. To act on what you see, open the [rule](automations.md) or its [executions](automation-executions.md).

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| {{ui:modules.pm.automations.analytics.tables.empty}} | No rule ran in these days | Choose more days |
| {{ui:modules.pm.automations.analytics.truncated}} | There were more executions than the page reads | Choose fewer days |
| {{ui:modules.pm.automations.analytics.loadFailed}} | The figures could not be read | Reload the page |

## Related

- [{{ui:modules.pm.automations.title}}](automations.md)
- [{{ui:modules.pm.automations.log.title}}](automation-executions.md)
