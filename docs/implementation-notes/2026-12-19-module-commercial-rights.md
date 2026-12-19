# 2026-12-19 — Module commercial rights per organization (Inflect Business P12.1a)

## Design

An organization's commercial right to each module offer is a row per
organization and offer (`OrganizationModuleSubscription`), moved only by
billing events, each logged once with its outcome (`ModuleBillingEvent`).

```
billing event ──► recordModuleBillingEvent (one writer, platform key)
                    │  duplicate? (provider + provider event id)
                    │  org advisory lock ─► read subscription
                    │  planModuleBillingEvent (pure)
                    │  write subscription (APPLIED / IGNORED)
                    └─ log the event with its outcome, same transaction
subscriptions ──► commercialTermsOf (pure) ──► FULL / READ_ONLY / NONE per module
```

The term is one of three separate decisions (evidence E31): commercial
eligibility, the workspace's activation (grant and opt-out) and the person's
role. This deploy records the right and reports the term; nothing reads it
for access yet. P12.1b makes the reader intersect it with the grant and the
opt-out, and makes READ_ONLY stop writes.

## Files

| File | Role |
| --- | --- |
| `prisma/schema/modules.prisma`, `enums.prisma`, `auth.prisma` | The two models, five enums, the org audit action |
| `prisma/migrations/20261220100000_module_subscriptions/` | Tables, CHECKs, the forward-only and written-once triggers, grants |
| `src/lib/billing/module-plans.ts` | Offers, the sandbox catalogue, a subscription's term, a module's term |
| `src/lib/billing/module-subscription-transitions.ts` | What one event does to a subscription |
| `src/lib/billing/module-plan-brake.ts` | The brake on plan changes |
| `src/app-layer/usecases/module-subscriptions.ts` | The one writer and the operator's read |
| `src/app/api/admin/organizations/[slug]/module-subscriptions/route.ts` | The platform operator's route |
| `src/app/org/[orgSlug]/(app)/audit/AuditLogTable.tsx`, `messages/*.json` | The org audit row as words |

## Decisions

- **Order is the event's.** Providers deliver late, twice and out of order.
  A subscription records the latest event it has seen; an event no later is
  STALE. An event that changes nothing (IGNORED) still moves `lastEventAt`,
  so a later "payment succeeded" on an active subscription stops an older
  "payment failed" from applying after it. The trigger holds the same rule.
- **A duplicate is the provider and its event id.** The same id with the same
  content replays the first outcome; with other content (including another
  organization) it is refused and nothing is written. Refused and stale
  events are logged too, so a redelivery answers the same.
- **The log can be applied again.** Each event row keeps what the planner
  read: the facts, the outcome and the version it wrote. `seatsStated` says
  whether the event named its seats, because a NULL count means "unlimited"
  when stated and "keep the subscription's seats" when not; a CHECK keeps an
  unstated count NULL. Folding the log through the planner in the order it
  was received therefore gives the stored subscriptions again.
- **The brake refuses before recording**, unlike a refusal, so the event is
  not marked refused for good and its redelivery applies once released.
- **Hosted versus self-hosted** is the existing billing mode. Self-hosted, a
  module with no subscription is FULL (the deployment is licensed as a
  whole); the grant and opt-out still decide.
- **Seats add up** across the subscriptions giving full use; any subscription
  with no count makes the module unlimited. Seat reservation is P12.1c.
- **A lapsed trial stays read-only** until an event ends or pays it; the
  lifecycle sweep that ends it after an offboarding period is P12.2. Reading
  only is the safe side of a missing sweep.
- **No `STRIPE` caller.** U07 (the paid plan) is open; its safe default is
  sandbox plans with paid checkout off. The enum value exists so the event
  log needs no migration when checkout is built.
- **An audit-edition organization is refused**, as a module grant is (U16's
  proposed answer).
