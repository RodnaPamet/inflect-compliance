# Automation rules and their events

"When this happens, do that": how the module's rules hear a change, what they may do and what stops them. For whoever adds an event or an action. **Build on these parts; never write a second outbox, dispatcher or executor.** The decisions are [ADR 0019](adr/0019-automation-rules.md) and owner decision 811 of the module map, which keeps this engine beside the Platform's own ([Automation Events & Rule Dispatch](../automation-events.md)) and apart from it.

## Where the code is

| What | Where |
|---|---|
| The catalogue: each event's entity and where its work item is | `src/lib/pm/automation/events.ts` |
| One typed payload an event | `src/lib/pm/automation/event-contracts.ts` |
| The fields a trigger's filter may name | `src/lib/pm/automation/event-fields.ts`, `src/lib/pm/automation/filters.ts` |
| An action's settings and the keys it needs | `src/lib/pm/automation/action-config.ts`, `src/lib/pm/automation/action-keys.ts` |
| A schedule: a date with an offset, or a repeat | `src/lib/pm/automation/schedule.ts` |
| Recording an event in the change's transaction | `src/app-layer/usecases/pm/automation-events.ts` |
| Handling it: limits, depth, holds, the Next and Otherwise rules | `src/app-layer/usecases/pm/automation-engine.ts` |
| What an execution may do | `src/app-layer/usecases/pm/automation-context.ts`, `src/app-layer/usecases/pm/automation-actions.ts` |
| Making, testing and archiving rules; the log | `src/app-layer/usecases/pm/automation-rule.ts`, `src/app-layer/usecases/pm/automation-execution.ts` |
| Date and recurring triggers | `src/app-layer/usecases/pm/automation-schedule.ts` |
| Tables | `prisma/schema/pm-automation.prisma`: `AutomationEvent` (the outbox), `PmAutomationRule`, `PmAutomationExecution`, `TenantAutomationSettings`, `TenantAutomationUsage`, `AutomationReviewStepAddition` |
| Pages | `/pm/automations`, `/pm/automations/executions`, `/pm/automations/analytics`; `src/components/pm/automations/` |

A rule's action settings are encrypted as one document. Its name, its description and the execution rows are plain and hold no content.

## From a change to an execution

1. **The event is written in the transaction of the change it describes**, to the module's outbox. A change and its event commit together or not at all.
2. **Only where something listens**: a rule, or a [webhook](webhooks.md), that is On, the workspace's or the event's own project's; a [private project's](work-items.md#private-projects) events are heard by its own alone. A workspace with neither writes no row.
3. **After the commit** `pm-automation-event-dispatch` handles it: webhooks first, then the rules, by priority and then age. At most 500 are read for one event and 100 run; the rest are recorded `LIMIT_REACHED`.
4. **One execution is one row** for a rule and an event, written before the rule acts, so an event handled twice acts once. The outbox row is deleted when its rules have been asked. One whose handling fails ten times, or that is older than a day, is given up.
5. **A Next rule** follows a success and **an Otherwise rule** follows conditions that failed, through `pm-automation-rule-chain-dispatch`, with the rule's delay.

A payload holds ids, enum values, field names and counts: never a title, a text or a value. Who did it, the workspace and the time are stamped by the recorder, never given by the use case.

## Whom an execution acts as

The workspace's system user, with its action's keys, the two reads every action needs, what its conditions name, and nothing else. What it does depends on nobody who made the rule: their leaving or losing a role changes nothing. (The exception is **Hand to an agent**: the agent works with the rights of whoever saved the rule last, and the rule is put on hold once that person may no longer hand work over.) An execution is not a person: it mentions nobody, sets no estimate and answers no question.

In the audit trail the actor is the system user, and every entry an execution causes carries `via: automation` with the rule's and the execution's id. An item's Activity names the rule.

## Events

Forty names (`AUTOMATION_EVENTS`): sixteen about a work item, one each for a comment on an item and a cycle's end, three for a review round, two for an intake request, six for a checklist record, seven for a page, and four that a rule's own schedule drives (`WORK_ITEM_DUE`, `CYCLE_STARTED`, `MILESTONE_DUE`, `RULE_SCHEDULE_FIRED`). A reserved name is refused when a rule is saved (`TRIGGER_RESERVED`).

A rule on an event with no work item may not test conditions on an item or change one (`CONDITIONS_NEED_ITEM`, `ACTION_NEEDS_ITEM`). A cycle belongs to a team, not to a project, so a project's rule may not name a cycle's start or end (`TRIGGER_WORKSPACE_ONLY`).

**To add one:** its line in the catalogue, its payload in the contracts (the build fails when the two disagree), its filterable fields, its public name for webhooks, and the recording in the use case, inside its transaction. `tests/guards/pm-automation-events.test.ts` then fails when a name is recorded nowhere, or when an audited change of an item, a comment, a page, a cycle or a request neither records its event nor says why it has none.

An item's event is keyed by the version the transaction leaves the item at, read under the row's lock.

## Triggers on a date and recurring rules

- **A date**: an item or a milestone due, or a cycle started, up to 365 days before or after. Fired at 00:20 in `NOTIFICATIONS_TZ` (`pm-automation-date-sweep`), once for an entity and its date, with the night before made up. A date that moves fires again. Closed items, archived projects and completed cycles fire nothing.
- **A repeat**: every day, every working day, some weekdays, or one day a month, at a quarter hour, read in the working calendar of the rule's team, or of the workspace. A time a clock change skips is the next quarter hour; one that comes twice is the first. It names no item. At most 50 are On in a workspace (`RECURRING_LIMIT`).
- **A fire names its rule** and runs that rule alone. No webhook hears it.
- **Spread over the hours**: a sweep takes four fifths of the workspace's own hourly limits and leaves the rest for later hours.

## Actions

| Action | What it does | Key it acts with |
|---|---|---|
| Notify | The rule's own words, at most 280 characters, with `{key}`, `{title}` and `{state}`, to named people, recipient lists and the item's own people, and to at most five [Slack channels](chat.md) | none |
| Create a work item | One open item for a rule and a source at a time | `pm_work_items.create`, `pm_projects.view` |
| Set a field | As a person's change would | `pm_work_items.edit` |
| Assign | | `pm_work_items.assign` |
| Add a comment | At most 2,000 characters | `pm_work_items.comment` |
| Add a review step | After the steps the item's review has, or in a first round. Once for a rule and a round, so a person who removes the step does not get it back | `pm_work_items.edit` |
| Call webhook | Queues one delivery of a webhook of Settings, which need not listen for the event | none |
| Hand to an agent | Gives the item to an agent, for a person who may do so | asked of that person each time |

Every action goes through the use case a person's page calls, so field sets, the Done check, versions, notices and bells apply. A refusal is recorded with the use case's own code and is not tried again.

**Saving asks the saver for the keys**, so a rule never lends its maker a right they do not have: a missing one is 403 `ACTION_KEY_MISSING`. Naming a webhook or a chat channel asks for `pm_integrations.manage`. Turning on a rule somebody else made asks the same.

## Loops and limits

| Bound | Value | What happens |
|---|---|---|
| Depth, across Next rules and the events a rule's writes cause | 5 | Skipped, `DEPTH_LIMIT` |
| The same rule on the same entity in one cascade | once | Skipped, `REVISIT` |
| A Next or Otherwise rule that leads back | none | The save is refused, `RULE_WOULD_CYCLE` |
| Executions an hour | 5,000 a workspace, 500 a rule; an Admin may lower both | Skipped, `LIMIT_REACHED`, and one bell an hour to those who manage rules |
| Work items handed to an agent an hour | 60 a workspace, 20 a rule, within the limits above; fixed, since each starts a run that is paid for | Skipped, `AGENT_LIMIT_REACHED`, and one bell an hour to those who manage rules |
| One execution's time | 15 minutes, or the rule's own | Ended as timed out by `pm-automation-sweep` |
| An execution never begun | 30 minutes | Failed, `NEVER_STARTED` |
| Failures in a row | 10 | The rule is put on hold |

A rule is put on hold as well when its project is archived or something it names is gone (`SETTING_GONE`). Turning it on clears the hold.

## Keys, tests and the log

`pm_automations.view` (Owners, Admins, Members) reads rules, the log and the analytics; `pm_automations.manage` (Owners, Admins) does the rest, as a signed-in person.

- **Test** reads an item named by its key as the person asking, and writes nothing.
- **Run now** and **Run again** write an execution that names the person; the action still acts as the automation.
- **The log** keeps 90 days (`pm-automation-purge`, nightly). It is read again every 15 seconds while it is open.
- **Analytics** covers 7, 30 or 90 days, from at most 5,000 executions.
- **The flow view** (`?view=flow`) draws the rules the filters leave, with a solid arrow to a Next rule and a dashed one to an Otherwise rule. It is a view: no layout is stored. React Flow has one door in the module, `src/components/pm/automations/AutomationFlowBuilder.tsx`, and its attribution stays visible.

## Do not

- write a `PmAutomationExecution` outside the engine; cancel and the two runs by hand are the only routes that touch one;
- record an event outside the change's transaction;
- put a title, a text or a value into an event, an execution or an audit entry;
- change an item through a repository from an action;
- give an execution a key its action does not need, or let anything a rule does count as a person's act.
