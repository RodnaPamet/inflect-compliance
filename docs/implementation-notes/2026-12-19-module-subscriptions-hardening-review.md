# 2026-12-19 — Module subscriptions, seats and offboarding hardening review (Inflect Business P12.H)

**Commit:** see the pull request that adds this note.

## Design

P12.H asks for an independent check of P12.1 to P12.3: onboarding by module,
the commercial term read by the module gate (read-only suspension), named
seats, the owner's export, the payment hold, the lifecycle job, owner trials,
the Modules and plans page, the module choice at workspace creation and the
records and agent-usage sections. It also asks for an attempt to disprove the
release gate:

- only one invitation claims the last seat;
- changing one module never grants another;
- a purchased module works at once under the chosen agent engine and task list;
- suspended writes stop;
- a permitted owner can recover data without reopening disabled module routes.

The challenge is to downgrade Business to CRM only, replay an old upgrade
afterwards, test an explicit empty tenant under self-hosted defaults, and
leave one ERP payment in an unknown state.

`tests/integration/module-subscriptions-review.test.ts` runs the review
through the real usecases, the gate and the route handlers, with an API key
holding every scope, and with row-level security live. It uses one
organization per case, all synthetic:

| Name | Set-up |
| --- | --- |
| BIZ | granted CRM and ERP, with its own GRC plan |
| SEAT | CRM bought by the seat |
| CRMONLY | granted CRM alone |
| BUY | granted CRM, nothing bought, with an engine chosen |
| SUSP | suspended |
| CLOSED | ended long ago |
| REVOKE | ERP bought, then the grant is withdrawn |
| EMPTY | an explicit organization with no grant |
| SELF | self-hosted, granted CRM alone |
| NOORG | a workspace with no organization |
| FIRM | an audit firm |

No real provider is involved. The events are the SANDBOX and OPERATOR
providers', and paid checkout stays off (U07).

Each case that changes a subscription ends the same way. It folds the
organization's billing event log through the planner, in the order the writer
applied it, and compares three things: the outcome of every event, the stored
subscriptions with their versions, and the terms with the access the gate
reads now. The terms are filtered by the organization's live grants, because
a term never grants.

| Check | Where | What holds |
| --- | --- | --- |
| The last seat | SEAT | CRM bought for 3 seats, 2 assigned. Three rounds of 8 concurrent invitations each: exactly 1 succeeds, 7 are 409 `MODULE_SEATS_EXHAUSTED`, no refused invitation leaves a row, and 3 seats stay live. The last winner redeems, and all 3 seats are CLAIMED. A member with no seat reads `unseated: ['CRM']`. Three rounds of an invitation racing an assignment for one seat: one succeeds each time |
| One module never grants another | CRMONLY | Six events on BUSINESS, ERP and CRM: a trial, an ERP purchase, a suspension, an ERP seat change, a CRM purchase and the end of Business. After each, the access is exactly what the CRM term gives, and the grant and opt-out rows are byte-for-byte unchanged. ERP is ACTIVE with 9 seats and still not held: the ERP route is 404 `MODULE_NOT_GRANTED` and the ERP job is `MODULE_NOT_HELD`. The owner's ERP trial is refused `MODULE_TRIAL_NOT_GRANTED` |
| A purchase works at once | BUY | The workspace is granted CRM but has bought nothing, so it holds nothing, has no CRM tools and gets 404. After ACTIVATED, the next context holds CRM with its keys, its agent tools (`crm_list_deals`, `crm_get_sales_metrics`) and a CRM task in the one task list. The chosen engine row (TOOL_RUNNER) is unchanged. After ENDED, the tools, keys and task-list entry go, and the task row stays. After re-ACTIVATED, the same task is back. The engine row is still unchanged |
| Business downgraded to CRM | BIZ | Business, then CRM bought on its own, then Business ended with a 60-day window. ERP is refused at the route (404) and at the page (refusal target); its keys are all false and its jobs pause. CRM answers: GET 200, POST 201, its jobs run, and CRM search finds what was written under Business. The ERP export standing is open to the owner, while an ADMIN gets 403. No ERP route reopens |
| Replays after the downgrade | BIZ | The old upgrade, delivered again, is a duplicate with the first answer. Under a new id it is STALE `OLDER_THAN_LAST_EVENT`. A late ERP activation that happened before the downgrade is STALE `OLDER_THAN_SHARED_OFFER_EVENT` with no subscription. A provider's ERP trial is REFUSED `TRIAL_ALREADY_USED`. The owner's ERP trial is `MODULE_TRIAL_ALREADY_USED`. No ERP row, no ERP access, and ERP jobs paused (the finding below) |
| One payment left unknown | BIZ | The first `PAYMENT_UNCERTAIN` is APPLIED, and the hold is stamped at its time. The retry gets the same answer, `duplicate: true`, with one row. BUSINESS ACTIVATED is REFUSED `PAYMENT_HELD`. ERP ACTIVATED is REFUSED `PAYMENT_HELD_FOR_MODULE`. The sandbox's PAYMENT_SUCCEEDED is IGNORED `ENDED_NEEDS_ACTIVATION`, with the hold kept. CRM stays usable (POST 201). The operator's PAYMENT_SUCCEEDED clears the hold; Business stays ENDED and ERP stays 404. The trail of first attempt, refusals and recovery is compared row by row |
| GRC and Audit plans | BIZ, FIRM | The workspace's `BillingAccount` (PRO) is unchanged by every module event, and GRC controls answer 200. An audit firm's event is 409 `MODULE_NOT_OFFERED_TO_EDITION`, and nothing is recorded |
| Suspended writes stop | SUSP | A route write is 403 `MODULE_READ_ONLY`, and so is a usecase write. Reads answer 200 and the account is listed. The CRM job is `MODULE_READ_ONLY`. A payment restores writes |
| Recovery without reopening | CLOSED | Ended with a 90-day window: the owner's export is open and the CRM route is 404. Bought again and ended with a window that closed 23 days ago: the standing is `MODULE_EXPORT_WINDOW_CLOSED` and the route is still 404. The account row is kept, because nothing is purged |
| Self-hosted defaults | EMPTY, SELF, NOORG | EMPTY holds nothing, and still nothing after a Business subscription. Its owner's trial is `MODULE_TRIAL_SELF_HOSTED`. Creating a workspace that chooses CRM is 409 `MODULE_NOT_GRANTED_TO_ORGANIZATION` and writes no row; a workspace created without a choice holds nothing. SELF holds CRM in full and never ERP. NOORG holds nothing |
| The brake | SEAT, CRMONLY | With `MODULE_PLAN_CHANGES_ACTIVE` off, an event is 409 `MODULE_PLAN_CHANGES_PAUSED` and nothing is recorded, and a trial is refused. Access reads go on. With the brake back on, the same event id applies |
| A withdrawn grant | REVOKE | ERP active, then the grant withdrawn: the access, the job and the route stop at once. A failed payment in its grace (term FULL) and then a payment (ACTIVE) give nothing back. Only a new grant restores ERP |
| Boundaries | repository | One Next config. The phase's 39 source files import no ERP code, write no grant or opt-out, call out from no server code, name no URL and no video |

## Findings

**Defect, fixed: a module could be started again through another offer after
a downgrade.** The planner judged an event that creates a subscription only
against its own offer's row. Once Business had ended, two kinds of event
created an ERP subscription and reopened ERP:

- a provider's (or the operator's) ERP `TRIAL_STARTED`. ERP had been tried, as
  part of Business, and the owner's own trial already refused this
  (`moduleTrialRefusal`), but the billing route did not;
- a late ERP `ACTIVATED` that happened before the downgrade. The ERP offer had
  no row, so nothing was "older than the last event".

Now `billingContextOf` reads the rows of every offer that shares a module with
the event's offer, and `planModuleBillingEvent` applies three rules, in this
order:

1. A raise is refused `PAYMENT_HELD_FOR_MODULE` while a sharing offer holds a
   payment. This was already the rule; it is still asked first.
2. A trial of an offer sharing a module with any subscription is
   `TRIAL_ALREADY_USED`.
3. A creating event no later than the sharing offers' latest event is
   `STALE OLDER_THAN_SHARED_OFFER_EVENT`.

An offer with its own row is still judged by its own events alone.

Both halves were mutation-checked. Without the stale rule, the late
activation is APPLIED and reopens ERP. Without the trial rule, the trial is
APPLIED. The suite fails in each case, and the planner's unit tests pin each
rule (six new cases).

**Held first time:** every other check in the table.

## Files

| File | Role |
| --- | --- |
| `src/lib/billing/module-subscription-transitions.ts` | `billingContextOf`, and the shared-offer rules in `planModuleBillingEvent` |
| `src/app-layer/usecases/module-subscriptions.ts` | The writer reads the sharing offers' rows inside its lock and passes them to the planner |
| `tests/unit/billing/module-subscription-transitions.test.ts` | Six cases for the shared-offer rules |
| `tests/integration/module-payment-hold.test.ts` | Its log fold uses `billingContextOf`, as the writer does |
| `tests/integration/module-subscriptions-review.test.ts` | The review suite |

## Decisions

- **A module is tried once, whatever the offer.** A trial of CRM after a
  Business trial is refused, as the owner's own command already refused it.
  The billing route now agrees with it.
- **An offer with no row of its own is judged against the newest event of the
  offers it shares a module with.** "Before the downgrade" is a fact about the
  module, not about the offer that happens to carry it.
- **While a Business payment is held, CRM raises wait too** (more CRM seats, a
  CRM reactivation), because Business covered CRM. CRM stays usable
  throughout; only the raise waits for the operator.
- **Verdict BLOCKED, as for every earlier phase:** every gate passes locally,
  and production proof is not possible while CRM and ERP are unset in
  production and paid checkout is off (U07).
