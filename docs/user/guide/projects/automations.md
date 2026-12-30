---
route: /t/[tenantSlug]/pm/automations
---

# {{ui:modules.pm.automations.title}}

A rule does one thing by itself when something happens to the work. This page lists the rules and is where you make them.

## Where to find it

In the {{ui:modules.names.PM}} sidebar, click **{{ui:modules.pm.nav.automations}}**. The tabs at the top lead to the [{{ui:modules.pm.automations.tabs.executions}}](automation-executions.md) and the [{{ui:modules.pm.automations.tabs.analytics}}](automation-analytics.md).

## Who can use it

| Action | Roles in {{ui:modules.names.PM}} |
| --- | --- |
| See the rules, and test one | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}}, {{ui:admin.members.moduleRole.roles.MEMBER}} |
| Make, change, turn on or off, run and archive rules | {{ui:admin.members.moduleRole.roles.OWNER}}, {{ui:admin.members.moduleRole.roles.ADMIN}} |

A {{ui:admin.members.moduleRole.roles.VIEWER}} does not see this page. You can save a rule only if you could do yourself what it does.

## What it is for

Use rules for the small steps people forget: tell somebody, assign a new item, add a comment, ask for a review, make the monthly item. A rule acts as **Automation**, never as you or a colleague, and the item's activity names the rule.

## What you see

Each rule with what starts it, what it does, its project, who made it, its status and its last execution. **{{ui:modules.pm.automations.view.list}}** and **{{ui:modules.pm.automations.view.flow}}** switch between a table and a drawing that shows which rule follows which.

| Status | What it means |
| --- | --- |
| {{ui:modules.pm.automations.status.DRAFT}} | It is saved and does nothing |
| {{ui:modules.pm.automations.status.ENABLED}} | It acts |
| {{ui:modules.pm.automations.status.DISABLED}} | Somebody turned it off |
| {{ui:modules.pm.automations.status.held}} | Inflect stopped it. Open it to read why |

## What you can do

**Start from a template.** Click **{{ui:modules.pm.automations.templatesButton}}** and choose one. It fills in the form, and you change what you like before you save.

**Make a rule.** Click **{{ui:modules.pm.automations.newRule}}** and fill in:

1. **{{ui:modules.pm.automations.builder.name}}** and, if the rule is for one project only, **{{ui:modules.pm.automations.builder.scope}}**. The project cannot be changed later. A rule of the whole workspace does not hear what happens in a private project, so make such a rule for that project.
2. **{{ui:modules.pm.automations.builder.when}}:** what starts it. That can be a change, a date such as two days before an item is due, or a schedule such as every Monday. **{{ui:modules.pm.automations.builder.filter}}** narrows it.
3. **{{ui:modules.pm.automations.builder.if}}:** what must be true of the work item, chosen like the filters of a list.
4. **{{ui:modules.pm.automations.builder.then}}:** one action.
5. **{{ui:modules.pm.automations.builder.after}}:** another rule to run when this one succeeds, or when its conditions are not met.
6. **{{ui:modules.pm.automations.builder.status}}:** {{ui:modules.pm.automations.status.DRAFT}} or {{ui:modules.pm.automations.status.ENABLED}}.

**Try it first.** Open the rule, give the key of a work item under **{{ui:modules.pm.automations.tools.heading}}** and click **{{ui:modules.pm.automations.tools.test}}**. You read what the rule would do. Nothing is changed. **{{ui:modules.pm.automations.tools.runNow}}** does it for real.

**Turn it on or off, change it or archive it** from the same panel.

| Action | What it does |
| --- | --- |
| {{ui:modules.pm.automations.actions.NOTIFY}} | Sends your words to people, to recipient lists or, when Slack is connected, to channels |
| {{ui:modules.pm.automations.actions.CREATE_WORK_ITEM}} | Makes an item, from a template if you like |
| {{ui:modules.pm.automations.actions.SET_FIELD}} and {{ui:modules.pm.automations.actions.ASSIGN}} | Change the item |
| {{ui:modules.pm.automations.actions.ADD_COMMENT}} | Writes a comment that mentions nobody |
| {{ui:modules.pm.automations.actions.ADD_REVIEW_STEP}} | Asks people to sign the item off |
| {{ui:modules.pm.automations.actions.WEBHOOK}} | Tells another system, through a webhook an administrator set up |
| {{ui:modules.pm.automations.actions.HAND_TO_AGENT}} | Gives the item to an AI agent, which works with the rights of whoever last saved the rule or turned it on |

## What happens next

A rule acts moments after the change, or on its day. A rule for a date is checked shortly after midnight. Each time is recorded in the [{{ui:modules.pm.automations.tabs.executions}}](automation-executions.md), also when the rule decided to do nothing.

A rule that fails ten times in a row is put on hold, and so is one whose project is archived or that names something that is gone. Somebody has to turn it on again. Rules cannot run in a circle.

## Empty and error states

| What you see | What it means | What to do |
| --- | --- | --- |
| {{ui:modules.pm.automations.emptyManage}} | Nobody has made a rule | Start with a template |
| {{ui:modules.pm.automations.emptyFiltered}} | Your filters hide them all | Clear a filter |
| {{ui:modules.pm.automations.builder.stillNeeded}} | The form is not complete. The missing parts are listed | Fill them in |
| {{ui:modules.pm.automations.hold.REPEATED_FAILURES}} | The rule could not do its work | Read the reason in its last executions |
| {{ui:modules.pm.automations.hold.SETTING_GONE}} | Something was deleted | Choose something else in the rule |
| {{ui:modules.pm.automations.reason.PERSON_WITHOUT_SEAT}} | The rule names somebody who has no seat in {{ui:modules.names.PM}} | Give them a seat, or name somebody else. Then turn the rule on again if it is on hold |

## Related

- [{{ui:modules.pm.automations.log.title}}](automation-executions.md)
- [{{ui:modules.pm.automations.analytics.title}}](automation-analytics.md)
- [{{ui:modules.pm.workItems.list.title}}](work-items.md)
