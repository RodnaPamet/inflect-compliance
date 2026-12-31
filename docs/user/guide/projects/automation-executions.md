---
route: /t/[tenantSlug]/pm/automations/executions
---

# {{ui:modules.pm.automations.log.title}}

This page lists every time a rule ran, or decided not to.

## Where to find it

In the {{ui:modules.names.PM}} sidebar, click **{{ui:modules.pm.nav.automations}}**, then the **{{ui:modules.pm.automations.tabs.executions}}** tab.

## Who can use it

| Action | Roles in {{ui:modules.names.PM}} |
| --- | --- |
| Read the log | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}}, {{ui:admin.members.moduleRole.roles.MEMBER}} |
| Cancel an execution, or run one again | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}} |

## What it is for

Use it when a rule did something you did not expect, or did nothing when you expected it to.

## What you see

The newest first: when, which rule, and how it ended, with the reason when it did not act. The list looks for new ones every 15 seconds.

| Status | What it means |
| --- | --- |
| {{ui:modules.pm.automations.executionStatus.SUCCEEDED}} | The rule did its action |
| {{ui:modules.pm.automations.executionStatus.SKIPPED}} | It did nothing, for the reason shown. Often this is right |
| {{ui:modules.pm.automations.executionStatus.FAILED}} | The action was refused or went wrong |
| {{ui:modules.pm.automations.executionStatus.TIMED_OUT}} | It took too long |
| {{ui:modules.pm.automations.executionStatus.PENDING}} and {{ui:modules.pm.automations.executionStatus.RUNNING}} | It waits, or is at work |
| {{ui:modules.pm.automations.executionStatus.CANCELLED}} | Somebody stopped it |

## What you can do

- **Filter** by status or rule.
- **Open one.** You see what caused it, the work item, the times, and the other rules that ran because of it.
- **{{ui:modules.pm.automations.execution.runAgain}}** when the cause of a failure is fixed.
- **{{ui:modules.pm.automations.execution.cancel}}** before it has ended.

## What happens next

Running a rule again adds a new line that names you as its cause. The action is still Automation's. Lines are deleted after 90 days.

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| {{ui:modules.pm.automations.log.empty}} | No rule is on, or nothing has started one | Check the rule's status, then test it |
| {{ui:modules.pm.automations.log.emptyFiltered}} | Your filters hide them all | Clear a filter |
| {{ui:modules.pm.automations.reason.CONDITIONS_NOT_MET}} | The item was not one the rule is meant for | Nothing, or change the rule's conditions |
| {{ui:modules.pm.automations.reason.LIMIT_REACHED}} | Rules ran too often in the last hour | Find the rule that runs too often and narrow it |
| {{ui:modules.pm.automations.reason.AGENT_LIMIT_REACHED}} | Within the hour, this rule or all rules together handed over as many items as rules may | Hand the item to the agent yourself, or narrow the rule |
| {{ui:modules.pm.automations.reason.PERSON_WITHOUT_SEAT}} | Somebody the rule names has no seat in {{ui:modules.names.PM}} | Run it again once they have one, or name somebody else in the rule |
| {{ui:modules.pm.automations.execution.itemHidden}} | The execution is about an item you may not see | Nothing |

## Related

- [{{ui:modules.pm.automations.title}}](automations.md)
- [{{ui:modules.pm.automations.analytics.title}}](automation-analytics.md)
