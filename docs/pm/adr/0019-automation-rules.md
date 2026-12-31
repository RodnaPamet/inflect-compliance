# 0019 — Automation rules

> **Status: historical record, kept as a decision record of the PM module.**
>
> - **From:** Islestone, `docs/adr/0019-automation-rules.md` at commit `6c37e76` (2026-12-18). The text below is Islestone's, unchanged but for what is marked "Left out". [How to read these records](../README.md#how-to-read-a-citation).
> - **Here:** **Holds** (decision 811 keeps this engine beside the Platform's automation). As built: [automation-events.md](../automation-events.md).
> - **No longer applies:** names: `AutomationRule` is `PmAutomationRule`, `AutomationExecution` is `PmAutomationExecution`. The action "Hand to an agent" was added after it.

Status: Accepted (owner decisions 612 to 634, 2026-12-11): one trigger, its conditions and one action per rule, with a Next rule and an Otherwise rule (612); a rule of the workspace or one project, built by Owners and Admins, read by Members (616); **every execution acts as the workspace's system user with its action's keys alone** (617, a departure from the recommendation; ADR 0003 amended by 630); one person predicate; checklist records and pages among the events (618, a departure); a condition on the event and one on the item as it is now (619); date triggers and recurring rules (620, a departure; 5.1d); depth 5 across Next rules and caused events, and the revisit refusal (621); 5,000 executions an hour a workspace and 500 a rule, an Admin lowering both (622); no automatic retry, a hold after ten failures in a row, a watchdog (623); Notify with the rule's own words (624); one signed webhook attempt (625; 5.1d); one open created item per rule and source (626); "Add review step" (627; 5.1d); a 90-day execution log (628); four pull requests (629).

## Context

Roadmap 5.1 asks for rules that react to what happens in a workspace ("when an item moves to In review, assign the lead"), with conditions, actions, loop protection and an execution log. inflect-compliance has a tested automation engine: an in-process bus, a BullMQ dispatcher, typed events, a filter DSL, an executor, chained rules and a watchdog. The porting map is `docs/porting/maps/5.1.md`; its open questions 1 to 18 were decided by the owner as decisions 612 to 629, and its follow-ups as decisions 630 to 634.

- **Verified** (inflect-compliance at `5528464fc54a8681956f3b9ce23ca9c075f0420e`). Its rules run as the real membership of a named person (its 2026-08-12 actor-authority fix); its loop limit is depth 10 on chained rules only, an action's own writes starting again at 0; it retries webhooks; it has no recurring trigger.
- **Verified** (Islestone at `d969cfe`). `emitAutomationEvent` was a no-op stub with seven call sites, two of them enqueueing inside a transaction; `buildSystemContext` gives role ADMIN and ADMIN's whole permission set by default; `RequestContext` had no automation field and three actor types.
- Paca (Apache-2.0, at `5913718b6aaa81815085f1805dd764dbc5f55cce`) was read for its builder's lessons; no code is taken (decision 614).

## Decision

1. **A rule** (decisions 612 and 616). One trigger (an event, with a filter over the event's own fields), optional conditions, and one action. After a success its Next rule runs; after its conditions fail its Otherwise rule runs, each after an optional delay. A rule belongs to the workspace or to one project; a project rule acts only on its own project's events and creates items only in it. A save that would lead a chain back to the rule is refused (`RULE_WOULD_CYCLE`). Rules are archived, never deleted.
2. **Who builds, who reads** (decision 616). `automations.manage` (Owners, Admins) builds, changes, turns on and off, archives, cancels an execution and runs one again; `automations.view` (Owners, Admins, Members) reads the rules and the execution log; Viewers and Guests hold neither. Building is a signed-in person's act: never an API key, a job, an automation or an agent (`NOT_A_PERSON`). A save asks the saver for the action's own keys (`ACTION_KEY_MISSING`), so a rule never reaches what its builder could not.
3. **What an execution acts as** (decision 617, a departure from the recommendation; ADR 0003 §4 as amended by decision 630). The workspace's system user, `actorType: 'AUTOMATION'`, with `ctx.automation` naming the rule, the execution, the cascade's root and its depth, and `appPermissions` holding only the reads it needs and its action's keys (`AUTOMATION_ACTION_KEYS`). Every audit entry it writes carries `via: 'automation'`, `ruleId` and `executionId`. A rule's creator and last editor are actor stamps only: a rule is never held because a person left (decision 631 rings the builders instead). Every action goes through the usecase a person would call, so field sets, the Done check, versions, change notices, audit and bells apply.
4. **One person predicate.** `actsAsPerson` (`src/app-layer/policies/person-only.policies.ts`) refuses an API key, an automation, any actor type but `USER` and the workspace's system user; every person-only rule (a review response, time, time off, health, a mention recorded as one's own, a rule's authoring) asks it, and a guard holds every `…AsPerson` predicate to it. An automation's comment records no mention.
5. **Events** (decision 618, a departure; the map's "The event contract"). A catalogue of work-item, comment, review-round, cycle, intake, checklist-record and page events; ids and enums only, never a title, text or value. An event emitted inside a transaction is recorded in the transaction's collector and dispatched after the commit; a rollback dispatches nothing. Each carries a stable key naming a version (`<id>:v<version>`), so a repeated dispatch writes nothing twice. "Page edited" fires at most once per person and page in ten minutes (decision 634). The 5.3 events are reserved: a save naming one is refused until its part ships. (Date triggers were reserved until 5.1d emitted them; 5.4's `CHAT_MESSAGE_RECEIVED` was removed by decision 713, built in 5.4b: no rule fires on chat messages.)
6. **Conditions** (decision 619). The trigger's filter reads the event (an operator set over its fields); a rule's conditions read the work item as it is now through the list's own filter grammar, under the system user's visibility. A rule whose event has no item may have no conditions.
7. **Loops** (decision 621). One depth across Next rules and every event an execution's writes cause: an execution past depth 5 is Skipped `DEPTH_LIMIT`, and a rule that would run again for the same entity under the same root is Skipped `REVISIT`. Each refusal is a row.
8. **Limits** (decision 622). Per workspace 5,000 executions an hour and per rule 500, both lowerable by an Admin; past either, the execution is Skipped "Limit reached" and the ACTIVE holders of `automations.manage` get one bell a scope and hour (`AUTOMATION_LIMIT_REACHED`, bell only). One event runs at most 100 rules; the rest are recorded as limited. Within these, rules hand at most 20 work items an hour to an agent per rule and 60 per workspace, which nobody sets (launch gate H7): past either, the execution is Skipped `AGENT_LIMIT_REACHED`, with one bell of its own a scope and hour.
9. **Failures** (decision 623). No automatic retry: an action's refusal is a Failed execution with its code; a person may run one execution again from the log; ten failures in a row, or a setting the rule names that is gone, or its project archived, put the rule on hold with one bell (`AUTOMATION_RULE_HELD`, bell only); turning it on again clears the hold. The watchdog times out an execution running past its rule's timeout (15 minutes by default) and fails one never started after 30 minutes.
10. **Actions in 5.1a.** Notify (members, recipient lists resolved at send time, the assignee, the person waited on, the watchers or the creator; an `AUTOMATION_NOTICE` bell with the rule's own words, plain text, at most 280 characters, and email by preference, decision 624), Create work item (from a template or the rule's fields; no second item while this rule's open item for the same source exists, held by `AutomationCreatedWorkItem` under an advisory lock, decision 626), Set field, Assign and Add comment. Call webhook (decision 625) and Add review step (decision 627) are 5.1d's. Since 5.4b (decision 710) Notify may also name up to five of the workspace's chat channels (`chatChannelIds`), a target on the same action: its save asks the saver for `integrations.manage`, and after its bells commit the execution queues one post a channel, carrying the rule's words and the work item's key, title, status, assignee's name, due date, project key and link (`docs/chat.md`, "Chat channels").
11. **The log** (decision 628). Every execution is a row (`AutomationExecution`), kept 90 days and purged nightly with a counts-only audit entry. Only the engine writes an execution's status, but cancel and run again, each audited.
12. **What an automation never does.** It never acts as a person or records a person's act; never builds, changes or turns on a rule; never starts an agent run (6.3 decides that action's accountable person); never reads or sends an item's description, a comment's text or a field's value in an event, a log row or a notice beyond the rule's own words.

## Consequences

- No rule stops because its creator left, and nobody stands accountable for what a rule does beyond whoever turned it on; the audit trail names the rule and the execution for every change.
- A rule can do no more than its action's keys, whatever the builder holds; a builder who lost a key no longer saves the rule, but the rule keeps running until someone turns it off.
- A rule answering another's writes stops at the first revisit; a deliberate chain stops at depth 5.
- An execution refused by a limit is not run later: the work it would have done is not done.
- Notices carry text a builder wrote; it is sanitised plain text and never an item's content.

## What would change this decision

- 6.3's agent-run action, which must name an accountable person for what an agent started by a rule does.
- 5.2's delivery log, which may move the webhook action onto its retries (decision 625). Done by decision 659: 5.1d's "Call webhook" queues a delivery on 5.2c's engine (decision 754).
- Billing (8.1), which may tie the execution limits to a plan.
- A workspace that needs rules built by project editors (decision 616's option B).

## References

- `docs/porting/maps/5.1.md` (decisions 612 to 634, and "Rules no decision names (5.1a, as built)").
- ADR 0003 §4 (amended), ADR 0006 ("Automation words of sub-phase 5.1"), ADR 0009 §10.
- `docs/automation-events.md`.
- inflect-compliance at `5528464fc54a8681956f3b9ce23ca9c075f0420e`: `src/app-layer/automation/`, `docs/automation-events.md`.
