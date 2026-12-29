---
route: /t/[tenantSlug]/pm/analytics/dashboards/[dashboardId]
---

# One dashboard

This page is a dashboard that you or a colleague put together from the figures under [{{ui:modules.pm.analytics.title}}](analytics.md).

## Where to find it

In the {{ui:modules.names.PM}} sidebar, click **{{ui:modules.pm.nav.analytics}}**, then choose the dashboard in the menu at the top.

## Who can use it

| Action | Roles in {{ui:modules.names.PM}} |
| --- | --- |
| See a shared dashboard | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}}, {{ui:admin.members.moduleRole.roles.MEMBER}}, {{ui:admin.members.moduleRole.roles.VIEWER}} |
| Keep up to 50 dashboards of your own | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}}, {{ui:admin.members.moduleRole.roles.MEMBER}}, {{ui:admin.members.moduleRole.roles.VIEWER}} |
| Share one | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}}, {{ui:admin.members.moduleRole.roles.MEMBER}} |
| Delete somebody else's shared one | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}} |

Only the person who made a dashboard can change it. Anybody can copy it.

## What it is for

Use it to keep the figures you look at every week on one page: one team, one project, the current cycle.

## What you see

The dashboard's widgets. Each one says which work and which time it covers.

## What you can do

**Change it.** Click **{{ui:modules.pm.analytics.dashboards.edit}}**. Then you can:

- **{{ui:modules.pm.analytics.dashboards.addWidget}}:** choose the figure, the time and the work it covers. **{{ui:modules.pm.analytics.dashboards.picker.fromView}}** takes the filters of a saved view. A dashboard holds at most 24 widgets;
- drag a widget to move it, and pull its corner to change its size;
- do the same without dragging: choose the arrows button on the widget. The arrow keys then move it, Shift with an arrow key changes its size, Space puts it down and Escape puts it back. There is a button for each step too. On a phone, widgets stand one below the other and have no place to change;
- **{{ui:modules.pm.analytics.dashboards.widgetSettings}}** or **{{ui:modules.pm.analytics.dashboards.removeWidget}}** on a widget;
- **{{ui:modules.pm.analytics.dashboards.rename}}:** choose **{{ui:modules.pm.analytics.dashboards.personal}}** or **{{ui:modules.pm.analytics.dashboards.shared}}**.

Click **{{ui:modules.pm.analytics.dashboards.done}}** when you finish. Each change is saved as you make it.

**Copy it.** Click **{{ui:modules.pm.analytics.dashboards.duplicate}}**. The copy is yours.

**Delete it.** Click **{{ui:modules.pm.analytics.dashboards.edit}}**, then **{{ui:modules.pm.analytics.dashboards.delete}}**. The work behind it is not touched.

**Ask when work will finish.** Add a **{{ui:modules.pm.analytics.dashboards.types.FORECAST}}** widget. It gives three dates instead of one, by which the open work is 50, 85 and 95 percent likely to be done, worked out from how much was finished in the past weeks. It needs at least 20 finished items.

## What happens next

A shared dashboard stays when the person who made it leaves the workspace. Personal ones are deleted with their owner's membership.

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| {{ui:modules.pm.analytics.dashboards.emptyTitle}} | It is new, or everything was removed | {{ui:modules.pm.analytics.dashboards.emptyEditor}} |
| {{ui:modules.pm.analytics.dashboards.changedElsewhere}} | You changed it in another window | Make your change again |
| {{ui:modules.pm.analytics.dashboards.notFound}} | It was deleted, or it is not shared with you | Ask the person who made it to share it |
| {{ui:modules.pm.analytics.dashboards.widget.unreadable}} | The widget's settings are too old | Open **{{ui:modules.pm.analytics.dashboards.widgetSettings}}** |

## Related

- [{{ui:modules.pm.analytics.title}}](analytics.md)
- [{{ui:modules.pm.nav.views}}](views.md)
