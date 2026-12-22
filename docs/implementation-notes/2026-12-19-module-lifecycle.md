# 2026-12-19 — The module subscription lifecycle pass (Inflect Business P12.2c)

## Design

The phase step reads "Handle trial expiry, grace, read-only suspension,
reactivation and controlled offboarding", and its recovery reads "Pause plan
changes and purges".

Most of that already happens without a job. A subscription's term is a pure
function of its stored dates and the clock (`termOfSubscription` in
`module-plans.ts`), and the gate reads it on every request, so a trial ends,
a grace runs out and a module turns read-only at the second the dates say,
whether anything runs or not. Reactivation is an `ACTIVATED` event through
the one writer, from any status. Two things the calendar cannot do:

1. **Tell anybody.** A trial that ends without warning reads as a fault.
2. **End a subscription nobody will pay.** A lapsed subscription is read-only
   forever unless something ends it, and an ended one is what opens the
   owner's exit window (P12.2a).

So one daily job, `module-subscription-lifecycle` (07:35 UTC), does both:

```
page every subscription (500 a page, 20 pages a step)
 ├─ 1. offboarding (paused by MODULE_PLAN_CHANGES_ACTIVE)
 │     LAPSED, unheld, 30 days past graceEndsAt
 │       → recordModuleBillingEvent(LIFECYCLE, ENDED,
 │                                  id lifecycle:ended:<sub>:v<version>)
 └─ 2. notices (not paused)
       per organization: moduleNoticesOf(subs, now, [CRM, ERP])
         → readModuleTermAudience(org, modules)   (released, granted, opted out?)
         → notifyModuleTermNotices                (OWNER/ADMIN, GENERAL bell, once)
```

Offboarding runs first, so an organization ended today is told it ended
today.

A notice is decided per MODULE, not per subscription, because the best
covering subscription decides a module's access: an ERP trial that ends while
a Business subscription is active is no news to anybody. While any covering
subscription is ACTIVE there is nothing to say. Otherwise the subscription
that keeps the module in full longest decides (trial ending within three
days, trial grace, payment grace), then a read-only one (suspended; read-only
with the day it will be ended; read-only until paid when a payment is held),
then the exit window (ended; export closing within seven days).

Each notice carries an ANCHOR, the stored date that names it (the trial's
end, the grace's end, the suspension's event time, the end, the export's
close), and the bell's dedupe key carries it. The job runs daily and most
notices are owed for weeks; the key makes each one ring once per person, and
a second suspension or a second failed payment, which moves the anchor, rings
again.

## Files

| File | Role |
| --- | --- |
| `src/lib/billing/module-lifecycle.ts` | Pure: the offboarding rule, its event time and id, and each module's notice |
| `src/app-layer/usecases/module-subscriptions.ts` | The job's page read and `offboardLapsedModuleSubscription`, through the one writer |
| `src/lib/server/module-grants.server.ts` | `readModuleTermAudience`: the workspaces a module was given, for the notices |
| `src/app-layer/notifications/module-lifecycle.ts` | The bells: words, dedupe key, who is told |
| `src/app-layer/jobs/module-subscription-lifecycle.ts` | The pass |
| `src/lib/notifications/stock-notifications.ts`, `messages/*.json` | Eight stock kinds, English and Bulgarian |

## Decisions

- **Nothing is purged.** Not at the end, and not when the exit window closes.
  An ended subscription keeps every record, and an `ACTIVATED` event brings
  the module back in full with all of them. Deleting a module's data is a
  retention decision with its own questions (what the law keeps, what the
  customer is owed), not something a billing date should trigger; the
  recovery step's "pause purges" is met by there being none to pause.
- **`LIFECYCLE` is the provider, and it is not the operator's.** The end is
  written through `recordModuleBillingEvent` like every other change, so the
  event log, the organization's lock, the stale rule, the hold rules and the
  audit row apply to it. Its own provider (declared with the enum in P12.1a)
  keeps it apart on the log and in the audit row (`by: 'lifecycle'`); the
  platform route's schema still accepts only `SANDBOX` and `OPERATOR`, so no
  caller can send one.
- **The event id names the subscription's version.** A second pass the same
  day reads an ENDED row and does nothing; a pass that read the row before
  another pass ended it sends the same id and is a duplicate. A later event
  that changed the subscription moves its version, so a new end is a new id.
- **The event time is never before the decision.** It is the latest of the
  due day, the start of today and the last event plus a millisecond: an end
  written late does not pretend it happened a month ago (which would shorten
  the exit window the owner was promised), and it is never older than the
  last event, which the stale rule would refuse.
- **Never automatically ended: a SUSPENDED subscription and a held payment.**
  A suspension is the operator's act and waits for the operator; a held
  payment may yet turn out paid (P12.2b), so ending it would be acting on a
  guess. Both are told they are read-only, with no end day.
- **The brake pauses offboarding, not notices.** Telling people what the
  calendar is already doing to them is not a plan change.
- **Who is told.** The ACTIVE owners and admins (at most 50 per workspace)
  of every live workspace the module was given: released to it, granted to
  the organization, grant not revoked. A workspace that switched the module
  off is still told about the export, which its opt-out does not close, and
  nothing else. The audience read lives in the gate file, which is the only
  reader of the grant and opt-out tables, and deliberately does not ask the
  term: the term is what the notice is about.
- **A `GENERAL` bell with no module.** A new notification type would need two
  deploys; the stock-kind machinery (P02.H) already re-reads a stored row in
  the reader's language. `sourceModule` stays NULL because the notice is
  about the organization's purchase, and must still show once the module is
  no longer held.
- **The job names no tenant.** Subscriptions belong to the organization, so
  its payload carries no `tenantId`; each bell write runs inside
  `runWithAuditContext` with the workspace it writes to.
