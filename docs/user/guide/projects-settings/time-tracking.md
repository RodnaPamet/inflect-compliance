---
route: /t/[tenantSlug]/admin/pm/time-tracking
---

# Time tracking settings

This page says whether people's weeks of time are approved, who hears of a submitted one, and what an hour costs.

## Where to find it

On the {{ui:modules.names.PM}} home page, click **{{ui:modules.pm.workItems.myWork.settings}}**. On the {{ui:modules.pm.settings.sections.timeTracking.title}} card, click **{{ui:modules.pm.settings.sections.timeTracking.open}}**.

## Who can use it

| Action | Roles in {{ui:modules.names.PM}} |
| --- | --- |
| Change the settings and the rates | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}} |

A {{ui:admin.members.moduleRole.roles.MEMBER}} and a {{ui:admin.members.moduleRole.roles.VIEWER}} see neither rates nor amounts, here or anywhere else in the module.

## What it is for

Use it when recorded time ends up on a bill or in a report that somebody answers for. If your team records time only for itself, leave everything as it is.

## What you see

**{{ui:modules.pm.settings.timeTracking.timesheets}}:** whether weeks are approved, and who is told.

**{{ui:modules.pm.settings.timeTracking.rates}}:** the currency, the workspace's rate and the rates of single members, each with the date it began.

## What you can do

**Ask for approval.** Turn on **{{ui:modules.pm.settings.timeTracking.approvalRequired}}**. Members then submit each week, and an Owner or Admin other than the member approves or returns it under [{{ui:modules.pm.time.timesheets.title}}](../projects/timesheets.md).

**Choose who is told.** Under **{{ui:modules.pm.settings.timeTracking.whoIsTold}}**, leave **{{ui:modules.pm.settings.timeTracking.everyApprover}}** or choose a [recipient list](recipient-lists.md).

**Set rates.**

1. Choose the **{{ui:modules.pm.settings.timeTracking.currency}}**. It cannot be changed once there is a rate.
2. Give the workspace a rate, with the date it starts.
3. Choose a member to give that person another rate.
4. A project can have a rate of its own. Set it under **{{ui:modules.pm.settings.projects.time}}** in the [project settings](projects.md).

For each entry Inflect takes the project's rate, else the member's, else the workspace's, as it was on the day of the entry.

## What happens next

A new rate counts from its date. An approved week keeps the rates it was approved with. Amounts appear in the [{{ui:modules.pm.time.totals.title}}](../projects/time-totals.md) of those who may see rates.

If you turn approval off, the weeks that are already submitted still have to be decided.

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| {{ui:modules.pm.time.rates.currencyFirst}} | A rate needs a currency | Choose one |
| {{ui:modules.pm.settings.timeTracking.currencyFixed}} | There are rates in this currency | Nothing, unless you can remove every rate |
| {{ui:modules.pm.settings.timeTracking.listArchived}} | Nobody hears of submitted weeks through the list | Choose another |
| {{ui:modules.pm.settings.timeTracking.noRate}} | Time counts, and has no amount | Set a rate |

## Related

- [{{ui:modules.pm.time.timesheets.title}}](../projects/timesheets.md)
- [{{ui:modules.pm.time.totals.title}}](../projects/time-totals.md)
