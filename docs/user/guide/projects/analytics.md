---
route: /t/[tenantSlug]/pm/analytics
---

# {{ui:modules.pm.analytics.title}}

This page measures how work moves through your teams: how much is done, how long it takes, and how long it waits.

## Where to find it

In the {{ui:modules.names.PM}} sidebar, click **{{ui:modules.pm.nav.analytics}}**. It opens the dashboard you looked at last in this browser, or the default one.

## Who can use it

| Action | Roles in {{ui:modules.names.PM}} |
| --- | --- |
| See the figures and keep your own dashboards | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}}, {{ui:admin.members.moduleRole.roles.MEMBER}}, {{ui:admin.members.moduleRole.roles.VIEWER}} |
| Share a dashboard | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}}, {{ui:admin.members.moduleRole.roles.MEMBER}} |
| See how long work waited on other people, and the totals | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}} |

## What it is for

Use it to find out where work gets stuck and what a team can really take on. It does not compare people: no figure is grouped by who did the work. Only the time work waited on somebody names people and firms, and there everyone but an Owner or Admin sees their own row alone.

## What you see

**{{ui:modules.pm.analytics.dashboards.defaultName}}** covers the last twelve weeks:

| Part | What it shows |
| --- | --- |
| {{ui:modules.pm.analytics.dashboards.types.COUNTS}} | What is open and at work now, and what was done and created |
| {{ui:modules.pm.analytics.dashboards.types.THROUGHPUT}} | How many items were done each week |
| {{ui:modules.pm.analytics.dashboards.types.CYCLE_TIME}} | How long an item took from its first start to done, in working days |
| {{ui:modules.pm.analytics.dashboards.types.LEAD_TIME}} | How long it took from the day it was created |
| {{ui:modules.pm.analytics.dashboards.types.CUMULATIVE_FLOW}} | How many items were waiting, at work and done at the end of each day. A band that grows wider is where work piles up |
| {{ui:modules.pm.analytics.dashboards.types.BURN_UP}} | How much there was to do, and how much was done |
| {{ui:modules.pm.analytics.dashboards.types.TIME_WAITING}} | How long open work waited on somebody, or on a [firm](../projects-settings/firms.md). A firm's row holds the items that named the firm itself. Those that named one of its people stand in that person's row |

Items that came from another tool with an import count from what happens to them afterwards.

## What you can do

- **Read a chart as text.** Click **{{ui:modules.pm.analytics.chart.showTable}}**.
- **Make it your own.** Click **{{ui:modules.pm.analytics.dashboards.customise}}**. You get a personal copy that opens ready to change.
- **Start from nothing.** Click **{{ui:modules.pm.analytics.dashboards.new}}** and give it a name.
- **Open another dashboard.** Choose it in the menu at the top. It lists your own and the shared ones.

How to change a dashboard is in [One dashboard](dashboard.md).

## What happens next

Nothing here is stored. Each figure is worked out when you open the page, from the record of what happened to the items. If somebody reopens an old item, a past week can show another number.

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| {{ui:modules.pm.analytics.chart.empty}} | Nothing was done or moved in this time | Choose a longer time or fewer filters |
| A chart that says there are too many items | It would have to read more than it can | Narrow the filters or the time |
| {{ui:modules.pm.analytics.chart.failed}} | One figure could not be read. The others are right | Reload the page |

## Related

- [One dashboard](dashboard.md)
- [{{ui:modules.pm.workload.title}}](workload.md)
- [One project's status](project-status.md)
