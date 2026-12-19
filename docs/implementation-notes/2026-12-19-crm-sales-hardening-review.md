# 2026-12-19 — CRM sales reports, follow-up rules and rule templates hardening review (Inflect Business P11.H)

**Commit:** see the pull request that adds this note.

## Design

P11.H asks for an independent check of P11.1 to P11.3 (the sales metric
dictionary and its report, the idle-deal follow-up rule on the automation
backbone, the organization's rule templates, and CRM's tools on the one agent
engine) and an attempt to disprove its gate: the fixture drills into €9,450
open and €20,500 won on the board; the separate €4,800 case contributes no
cash by acceptance alone; one eligible idle period creates one follow-up. Its
challenge applies a shared template to two workspaces, removes one
workspace's grant mid-run, then replays an old rule revision after the
template changed.

`tests/integration/crm-sales-review.test.ts` runs it through the real
usecases, jobs and routes with row-level security live, on three workspaces:
ALONE (an explicit organization granted CRM only, so GRC, Audit and ERP are
off), TWIN (the same organization, a workspace that switches CRM off between
a sweep and its dispatch, then back on) and LEGACY (an organization never
granted CRM). Events are captured from the bus and dispatched by the real
dispatcher, as the queue would; nothing is sent anywhere.

| Check | Where | What holds |
| --- | --- | --- |
| The gate | ALONE | five deals on the default pipeline: open 3 deals, €9,450.00, the drill-down's titles and amounts summing to it; closed 2, won 2, €20,500.00, win rate 100%; the export carries the same three rows; both figures rebuilt from the stage history alone; a second seller sees their own private deal added to the open figure and nobody else does |
| €4,800 by acceptance | ALONE | the accepted revision in another pipeline counts as accepted value (€4,800.00, none late) and in no deal figure of the default pipeline; naming its pipeline shows it open, with no close and no win rate. Outstanding invoices read AVAILABLE with nothing issued; once finance hands it off and records an invoice number, UNAVAILABLE `BALANCE_NOT_OBSERVED` with one issued and no outstanding or settled cash: neither an acceptance nor an invoice reference is cash |
| Across workspaces | ALONE, TWIN | another workspace's pipeline is 404 `CRM_PIPELINE_NOT_FOUND` through the usecase, the records, the export and the route with a key; another workspace's owner as the owner filter gives zero; CRM search and the CSV export carry none of its deals; its own report shows its own win only |
| Time zones | ALONE | a win closed at 22:30 UTC on 14 June counts on 15 June in Sofia, on 14 June in UTC, and on the day of the zone asked in the drill-down; no zone reads Sofia; a zone that does not exist is 400 `CRM_METRIC_TIME_ZONE` |
| Reopening and a late correction | ALONE | a win 40 days ago, corrected today back to its stage with a note: the win leaves the earlier day (closed 0), today counts one reopening and one correction; won again, today counts the close and the earlier day stays empty. The dictionary says so (`reopening`, `lateEvents`) |
| The challenge | ALONE, TWIN | one organization template applied in both workspaces (CREATE, a paused rule each, the template's values); ALONE scopes its rule to one pipeline and shortens the cooldown. Two sweeps of each workspace at once emit four events under four run ids. TWIN switches CRM off; every event is dispatched at once, one of ALONE's twice (two workers): 4 executions, 2 failed, 1 duplicate skipped. ALONE: one follow-up task for the seller and one firing, the second sweep's event `ALREADY_FIRED`. TWIN: both executions FAILED `MODULE_NOT_HELD`, no firing, no CRM task, its sweep finds nothing, the job pauses, a context built before the switch is 404 `MODULE_NOT_GRANTED`. The follow-up wakes nothing (no idle event, the deal untouched, the next sweep quiet). Every run id reconciles across the run row, the event's data and stable key, the execution's result, the firing and the `CRM_AUTOMATION_RULE_FIRED` audit row (the first finding below). The scoped dashboard's open-task figure moves by one for everybody and for the seller, by none for the other seller, and the open value is unchanged |
| An old revision replayed | ALONE | an event queued under revision 2; template version 2 applied (UPDATE, the title changed, the local cooldown and pipeline KEPT, revision 3): the old event is `REVISION_SUPERSEDED` and makes nothing; a fresh sweep follows up under the new title. The rollback (REVERT to version 1) keeps the local override and makes revision 4; the old event and a replay of revision 3's are both `REVISION_SUPERSEDED`. TWIN, back on, follows its waiting deal up once |
| A stale trigger | ALONE | a deal edited between the sweep and the dispatch is `NO_LONGER_IDLE`; the edit starts a new idle period, so the next sweep emits nothing |
| Templates twice | ALONE | applied and rolled back twice: two rules, each made paused and each ARCHIVED under `CRM (archived <id>): …`, the name free again, an archived rule refused any change (409 `CRM_AUTOMATION_RULE_ARCHIVED`), four acts in order |
| Destructive overwrite | ALONE | a template named like a rule the workspace made by hand: preview says the name is taken, apply is 409 `CRM_AUTOMATION_RULE_NAME_TAKEN`, the hand-made rule unchanged, no act |
| Secrets and addresses | organization | a key-shaped string, an e-mail address and a telephone number are each refused on writing and on versioning (400 `CRM_RULE_TEMPLATE_SECRET`, rule ids only); nothing stored (the second finding below) |
| Another workspace's ids | ALONE | the twin's rule is 404 on read, revise, status and preview; its act's id given to apply or rollback is 409 `CRM_STALE_VERSION`; its pipeline in a preview, a rule or a revision is 404 `CRM_PIPELINE_NOT_FOUND`; both rules unchanged |
| Stale permissions | ALONE | a manager demoted to READER between a sweep and its dispatch: refused the rules, the templates and apply (403 `CRM_TEAM_MANAGE_REQUIRED`); the queued event FAILED `AUTHOR_NOT_AUTHORISED`, no firing; the next sweep records `AUTHOR_NOT_AUTHORISED`; restored, the rule follows up again |
| The recovery | ALONE | with `CRM_AUTOMATION_ACTIVE` off a sweep records BRAKE and emits nothing, and a queued event makes nothing; every rule paused, a sweep finds nothing; open and won rebuilt from the stage history equal the report; a balance read 30 hours ago reads UNAVAILABLE `BALANCE_STALE`, a fresh one AVAILABLE with €4,800.00 outstanding; the account, the deal, the deal's tasks and the follow-up still read |
| Boundaries | repository | every P11 route method on disk equals the walk and the manifest; every P11 route method and page is REFUSE in all three legacy profiles, the organization's pages and APIs N/A REFUSE REFUSE; one Next config; no P11 file imports ERP, writes a grant or an opt-out, names video or a URL, and only browser code calls `fetch`. No CRM tool, builder tool or agent template exists where CRM is not held; with CRM, the three CRM read tools, builder tools and templates are CRM's, and every proposal action names its module |
| CRM not held | LEGACY | all 15 P11 route methods and CRM search are 404 with a key; the organization's five template usecases are 404 `MODULE_NOT_HELD`; 16 P11 usecases refuse a real and a forged context with `MODULE_NOT_GRANTED`; no P11 row; the sweep job pauses `MODULE_NOT_HELD` and sweeps nothing |
| CRM alone, a workspace key | ALONE | GRC controls and audits are 404 (200 in LEGACY); ERP jobs are not admitted. The key walk below |

The key walk, one workspace key holding every scope, over the 15 P11 route
methods: the three report routes answer (200); every rule and template route,
reads included, is 403 `CRM_AUTOMATION_NEEDS_A_PERSON` with one
`AUTHZ_DENIED` row each, and the rule the walk aimed at is unchanged.

## Findings

**Defect 1, fixed: a run's events named a run no row carried.** The sweep
put the sweep's clock reading in each event's stable key as its "run id" and
wrote the run row afterwards under an id of its own. Every rule swept in one
call shared the reading, nothing in an event's data named the run, and no
execution, firing or audit row could be traced to the run that caused it, so
"reconcile run IDs" had nothing to reconcile. A run that threw after
emitting left no row at all. The run's id is now chosen before anything is
emitted (`randomUUID`), is the run row's own id, and is named by every event
(`runId` in its data and stable key), the execution's result, the firing's
result and the `CRM_AUTOMATION_RULE_FIRED` audit row; a run that stops part
way is recorded with what it sent (`truncated`), and a failure to record that
is logged rather than thrown over the first.

**Defect 2, fixed: a template could carry a person's address to every
workspace.** A template's text was refused only by the egress scanner's
rules, which look for keys, tokens and connection strings and not for an
address. A task title naming a customer's e-mail address or telephone number
therefore travelled to every workspace of the organization and into every
follow-up task. The template's own rules (`templatePersonAddressRuleIds` in
`src/lib/crm/rule-templates.ts`) now refuse both, on writing and on
versioning, beside the scanner's, reporting rule ids only.

**Defect 3, fixed on main meanwhile: a hold that lost a race could answer
500.** Found while running every CRM suite, not in P11's code: P08's review
case of four holds racing for one host failed once in two runs. Each hold
inserted its booking and the exclusion constraint `CrmBooking_host_no_overlap`
made the losers wait on the winner's uncommitted row; two losers waiting on
each other were aborted as a deadlock, which reached the caller as an
unclassified write conflict instead of 409 `CRM_BOOKING_SLOT_TAKEN`. The same
defect was reported from another pull request's integration shard (#6567) and
fixed on main by #6569 while this review ran: a hold and a customer's move take
one advisory lock per workspace and host (`lockHostBookingsInTx`) before the
lapsed-hold expiry and the insert, so the second writer reads the first's
committed booking and is refused by name. This review keeps its own fix out and
adds the crowded race to the bookings suite as the regression case for #6569's.

Checked and not a defect: two sweeps or two workers on one idle period make
one follow-up (the firing's unique key); an old revision's event is refused
after any change, an apply or a rollback; a follow-up wakes no rule; a
withdrawn grant stops the run when it acts, not only when it was planned; a
rollback never deletes or overwrites what a workspace wrote; the figures are
the stage history's.

## Files

| File | Role |
| --- | --- |
| `tests/integration/crm-sales-review.test.ts` | The review suite above, with the regression tests for both findings |
| `src/app-layer/usecases/crm/automation-sweep.ts` | The run's id chosen first, the run row written with it, a partial run recorded |
| `src/lib/crm/automation-rules.ts`, `src/app-layer/automation/event-contracts.ts` | The idle event's data names `runId` |
| `src/app-layer/usecases/crm/automation-firings.ts` | The firing's result and audit row name the run |
| `src/lib/crm/rule-templates.ts`, `src/app-layer/usecases/crm/rule-templates.ts` | The address rules beside the scanner's |
| `tests/unit/crm/idle-deal-event-data.test.ts`, `tests/unit/crm/rule-templates.test.ts` | Unit cases for both rules |
| `tests/integration/crm-bookings.test.ts` | The crowded race: every loser refused by name (the regression case for #6569's lock) |
| `CLAUDE.md` | The idle-rule and template paragraphs name both rules; the bookings paragraph names the host lock |

## Decisions

- **Mutation-checked.** With the run row written under an id of its own, the
  challenge's reconciliation fails (no run row carries the events' run ids);
  without the address rules, the secrets case is accepted; without the host
  lock, the bookings suite's crowded race (ten holds at once over five
  overlapping starts, three rounds) fails on its first round with an
  unclassified refusal.
- **A random id, not the clock.** Two sweeps of one workspace at the same
  moment are a real race (the dispatcher enqueues per workspace and a manual
  run can coincide), and each must keep its own run.
- **An address rule of the template's own, not the scanner's.** The egress
  scanner decides what an agent may send out; widening it to addresses would
  change every agent's egress at once. A template is narrower: configuration
  with no person in it.
- **Residual risks, for the owner.** The module is read when the action
  runs, and the follow-up is written in a later transaction: a grant withdrawn
  in that gap still lets that one follow-up commit (the next is refused). A
  follow-up's due day is read in Europe/Sofia, CRM's default zone. A late
  correction restates the closed day it moves, by design, and says so in the
  dictionary. If writing the run row fails after a full emit, the events name
  a run no row carries; it is logged. Only the synthetic invoice and balance
  fixtures exist: a real accounting connection is a sub-processor step.
- **Verdict BLOCKED on production proof.** Every local check passes. CRM is
  not switched on for any production workspace, so the proof by direct URL
  and API key waits for the rollout, which stays off.
