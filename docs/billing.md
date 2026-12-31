# Billing & entitlements

> **New to the codebase?** Start at [CONTRIBUTING.md](../CONTRIBUTING.md) — the developer onboarding guide.

> **Audience.** Operators choosing how to deploy the platform, and
> developers adding new gated features. The reference implementation
> lives at [`src/lib/billing/entitlements.ts`](../src/lib/billing/entitlements.ts).
>
> **Retention note.** Tenant cancellation and `BillingEvent`/`BillingAccount`
> retention have data-lifecycle implications (financial records have a regulatory
> floor; cancelled-tenant evidence retention is an open question). See
> [`docs/data-retention.md`](data-retention.md).

This document describes the **operating model** the codebase ships
with today. It is not a forward plan for future billing features.

---

## TL;DR

| Question | Answer |
|---|---|
| Is Stripe required to run the app? | No. |
| What happens with no Stripe configured? | Every tenant resolves to `ENTERPRISE`. All gated limits become unlimited. |
| What happens with Stripe configured? | Each tenant's effective plan is read from `BillingAccount.plan` and per-plan limits are enforced before mutations. |
| Where is the gate enforced? | Server-side, before the DB write. Not in the UI. |
| How does the platform decide which mode it is in? | One env var: `STRIPE_SECRET_KEY`. |

---

## The two modes

### `SAAS` mode

* Triggered when **`STRIPE_SECRET_KEY`** is set to a non-empty value.
* The deployment is treated as the hosted SaaS product.
* Each tenant's effective plan comes from the `BillingAccount` row
  written to by Stripe webhooks (`plan = FREE | TRIAL | PRO | ENTERPRISE`).
* A tenant **without** a `BillingAccount` row resolves to **`FREE`**
  — that is the safe default for a SaaS tenant who has not started a
  paid subscription.
* Per-plan limits (see below) are enforced at every gated mutation.

### `SELFHOSTED` mode

* Triggered when **`STRIPE_SECRET_KEY` is unset or empty**.
* The deployment is treated as on-prem / OSS.
* Every tenant resolves to **`ENTERPRISE`**, regardless of any
  `BillingAccount` row that may exist.
* Per-plan limits are **not enforced** — every gated resource is
  effectively unlimited.
* Self-hosted customers paid for the right to run the software; they
  did not buy a SaaS subscription, so the codebase declines to
  pretend otherwise.

The decision is **process-wide and read once at module load** in
[`entitlements.ts`](../src/lib/billing/entitlements.ts). There is no
runtime flip — restart the process to change modes.

```ts
// src/lib/billing/entitlements.ts (excerpt)
const BILLING_MODE: BillingMode = process.env.STRIPE_SECRET_KEY
    ? 'SAAS'
    : 'SELFHOSTED';
```

If you want the deterministic decision in code:

```ts
import { getBillingMode } from '@/lib/billing/entitlements';

if (getBillingMode() === 'SAAS') { /* … */ }
```

---

## Per-plan limits (SaaS mode)

The full limits table lives in `PLAN_LIMITS` in
[`entitlements.ts`](../src/lib/billing/entitlements.ts). Today it
gates one resource:

| Plan | `control` |
|---|---:|
| `FREE` | 10 |
| `TRIAL` | 100 |
| `PRO` | 100 |
| `ENTERPRISE` | unlimited |

`null` in the table means unlimited.

Notes on the choices:

* **`TRIAL` inherits `PRO`.** A paying-customer-on-trial gets the
  full working surface, not an artificially constrained one — the
  alternative is a UX cliff at the moment they enter billing details,
  which is exactly the wrong time for one.
* **`FREE` is "kick the tyres".** Ten controls is enough to map a
  couple of policy areas — far short of a full ISO 27001
  implementation, which is the upgrade trigger.
* **Status (CANCELED, PAST_DUE, …) is intentionally NOT factored
  in here.** The Stripe webhook handler is the source of truth for
  downgrade timing — it writes `plan` directly when a subscription
  ends. Adding a second branch in `getEffectivePlan` would race with
  the webhook and produce confusing user-facing failures.

---

## Where the gate runs

Gating happens **server-side at the mutation boundary**, immediately
after the per-resource RBAC assertion. Today, `createControl` is
gated:

```ts
// src/app-layer/usecases/control/mutations.ts
export async function createControl(ctx, data) {
    assertCanCreateControl(ctx);                    // RBAC
    await assertWithinLimit(ctx, 'control');         // GAP-18 plan gate
    // … create the control …
}
```

Every path that creates controls asks the same gate, with the number
it would create as `assertWithinLimit`'s third argument: a framework
install (a pack, several packs, a single template or a bulk install,
`usecases/framework/install.ts`) and installing controls from templates
(`usecases/control/mappings.ts`) count the controls that do not already
exist and refuse the whole install before any row is written (#5263).

The gate runs **before any write** so the DB never observes a row
that violated the plan. Read paths and UI rendering are NOT
considered the enforcement boundary — anything visible to the user
must be considered "advisory" until the server-side gate has run.

### Tier gating, as distinct from numeric limits

`assertWithinLimit` answers "how many of these may this tenant
have?". A second, simpler question — "is this tenant's plan high
enough to use this capability at all?" — is answered by reading
`getEffectivePlan(ctx)` directly and comparing tiers.

The AI feature gate is the one consumer today. It is **off by
default**: `AI_RISK_PLAN_REQUIRED` is empty unless an operator sets
it, and while it is empty the AI gate performs no plan resolution
and no DB read at all. When it IS set (`free` / `trial` / `pro` /
`enterprise`), `checkPlanEntitlement` in
`src/app-layer/ai/risk-assessment/feature-gate.ts` refuses any
tenant below that tier, and `enforceFeatureGate` surfaces the
refusal as a `403`.

Both modes carry through unchanged. Under `SELFHOSTED`,
`getEffectivePlan` returns `ENTERPRISE` without touching the DB, so
setting `AI_RISK_PLAN_REQUIRED` on a self-hosted deployment refuses
nobody. Under `SAAS`, the tier comes from `BillingAccount.plan`
(absent row → `FREE`), exactly as it does for the numeric limits.

The gate **fails closed**: if `AI_RISK_PLAN_REQUIRED` names no
recognised plan, or the plan cannot be resolved at all, the request
is refused rather than allowed. An entitlement check whose error
path is "allow" is not an entitlement check.

If you add another tier-gated capability, read
`getEffectivePlan(ctx)` through this module — do not re-derive a
plan from a `BillingAccount` query of your own.

### Feature entitlements

A capability that is simply in a plan or not is a `GatedFeature`
in `src/lib/billing/entitlements.ts`, read with
`isEntitledTo(ctx, feature)` (or the pure `planIncludes(plan,
feature)`), from the `PLAN_FEATURES` table beside `PLAN_LIMITS`.
The caller refuses with its own named reason.

There are two features. `hostedManagedAgents` is Managed Agents runs
hosted in Inflect's own Anthropic organisation (Steps 6b and 6c of
`docs/claude-managed-agents-design.md`), whose session-hours and
tokens Inflect pays for. **Only ENTERPRISE includes it** (owner
decision, 2026-12-26); on FREE, TRIAL and PRO every hosted run is
refused `managed_agents_hosted_not_entitled` and the workspace cannot
opt in. Every self-hosted tenant resolves to ENTERPRISE, so a
deployment without `STRIPE_SECRET_KEY` entitles every workspace: there
each workspace still needs its OWNER's opt-in, in person, and the
deployment's hosted workspace key. `codeExecution` is in PRO and
ENTERPRISE (owner decision D-CX-7). Changing a plan is a one-line diff
in `PLAN_FEATURES`.

### AI included in a module's plan

How many tokens a seat of CRM, ERP or PM includes a month is
`AI_TOKENS_A_SEAT` in `src/lib/billing/module-ai-allowance.ts`. **It
is `null` for all three: no module has a limit.** With a number, an
organization's amount is that number times the seats of its
subscription, over all its workspaces, and it starts anew on the 1st
of each month, UTC. There is never one without `STRIPE_SECRET_KEY`,
nor for an organization whose subscription names no number of seats.

What was used is read from the rows that agents' runs and the
module's questions to a model leave anyway
(`src/lib/agentic/module-ai-use.ts`); there is no counter. Where the
amount is used up, `moduleAiStanding` makes a new agent run on the
module's records and a new question refuse until the 1st. This is not
the workspace's own monthly budget for its agents, which its
administrators set and which holds beside it.

### Failure shape

When the gate trips, it throws `forbidden(...)` from
`@/lib/errors/types`. The HTTP wrapper surfaces this as **`403`**
with a body that includes:

```
plan_limit_exceeded: FREE plan allows 10 control(s); tenant currently has 10. Upgrade to add more.
```

The string contains the four pieces a client / billing UI needs to
render an upgrade CTA:

| Token | Meaning |
|---|---|
| `plan_limit_exceeded` | Stable error code, machine-grep-friendly |
| `FREE` | The plan that is currently in effect |
| `10 control(s)` | The limit + resource (singular/plural literal) |
| `tenant currently has 10` | The current count for that resource |

---

## Adding a new gated mutation (developer guide)

The entitlement layer is designed to make new gates a one-line
change at the call site plus a one-line change in the limits table.

**1.** Add the resource to the `GatedResource` union and the
`PLAN_LIMITS` table in
[`entitlements.ts`](../src/lib/billing/entitlements.ts):

```ts
export type GatedResource = 'control' | 'risk';     // ← add here
//                                       ^^^^^^

const PLAN_LIMITS: Record<Plan, Record<GatedResource, number | null>> = {
    FREE: { control: 10, risk: 25 },                 // ← add here
    TRIAL: { control: 100, risk: 250 },
    PRO: { control: 100, risk: 250 },
    ENTERPRISE: { control: null, risk: null },
};
```

**2.** Teach `getCurrentCount` how to count the new resource. The
`switch` is exhaustive — TypeScript will surface every site that
needs updating:

```ts
async function getCurrentCount(ctx, resource) {
    return runInTenantContext(ctx, async (db) => {
        if (resource === 'control') return db.control.count(/* … */);
        if (resource === 'risk')    return db.risk.count(/* … */);  // ← add
        const _exhaustive: never = resource;
        return _exhaustive;
    });
}
```

**3.** Call the gate at the create-site, AFTER the RBAC assertion
and BEFORE any DB write:

```ts
export async function createRisk(ctx, data) {
    assertCanCreateRisk(ctx);
    await assertWithinLimit(ctx, 'risk');           // ← add
    // … create the risk …
}
```

That's the entire surface. The gate inherits SaaS-vs-self-hosted
behaviour automatically — self-hosted is unlimited because
`getEffectivePlan` returns `ENTERPRISE` short-circuit, which then
returns `null` from `getLimit`, which short-circuits the count
query.

### What NOT to do

* **Do not gate in the UI.** The UI is welcome to render a CTA when
  the gate would trip (e.g. "8 / 10 controls used — upgrade?"), but
  the *enforcement* must live behind the API.
* **Do not introduce a second mode-detection mechanism.**
  Everything routes through `getBillingMode()` so the decision is
  visible in one place. If you find yourself reading
  `process.env.STRIPE_SECRET_KEY` somewhere else, prefer importing
  from this module.
* **Do not branch on `BillingStatus`** to decide if a limit
  applies. Status is the webhook handler's concern — the
  entitlement layer reads `plan` only.
* **Do not duplicate the limits table.** Tests and call sites read
  `PLAN_LIMITS` through `getLimit(plan, resource)`. Anywhere else
  re-encoding "FREE allows 10 controls" is a place that will silently
  drift.

---

## Operator runbook

### "How do I run this self-hosted with no enforcement?"

Don't set `STRIPE_SECRET_KEY` in your deployment env. The platform
detects the absence at boot and resolves every tenant to
`ENTERPRISE`. No additional configuration required.

### "How do I verify the platform is in self-hosted mode?"

Check the running process's env: `STRIPE_SECRET_KEY` should be
**unset or empty**. If it is, every tenant resolves to `ENTERPRISE`
and `assertWithinLimit` returns immediately without consulting
the DB. There is no separate "self-hosted feature flag".

### "We're self-hosted but want to enforce limits internally"

Out of scope for this iteration. The intentional model is binary:
SaaS *or* self-hosted-unlimited. If you need fine-grained quotas
in a self-hosted deployment, file an issue — that is a deliberate
new mode (e.g. "self-hosted-with-quotas") and would need its own
config surface, not a flag flip on the existing two.

### "A tenant has been downgraded but is still creating controls"

Check `BillingAccount.plan` for the tenant — that is the source of
truth. The webhook handler is responsible for moving the row from
`PRO` back to `FREE` when a subscription cancels. If the row is
still `PRO`, the webhook didn't fire or didn't apply (look at
`BillingEvent` for the trail).

### Setting a plan by hand

A tenant cannot set its own plan: in SaaS mode the plan decides
entitlements, so the workspace route that once let an OWNER set it was
removed (#5379, owner decision 2026-11-12). The platform operator sets a
plan by hand with `POST /api/admin/tenants/:slug/plan`, gated by
`PLATFORM_ADMIN_API_KEY`, through `setTenantPlanAsPlatform` in
`src/app-layer/usecases/tenant-lifecycle.ts`; the change is audited in the
tenant's own trail as its system user. A hand-made `BillingAccount` row
carries a `manual:<tenantId>` placeholder customer, which is replaced by a
real Stripe customer when the tenant first opens checkout or the portal,
keeping the plan the operator set.

### A customer that Stripe has no more

Checkout and the portal ask Stripe for the stored customer first (#6863).
One that was deleted in Stripe's dashboard is replaced by a new one. Deleting
it cancelled its subscriptions, so the stored one is written as ended (`FREE`,
`CANCELED`) with the replacement.

One that Stripe does not know at all was made with other keys, and may be
paying there. It is not replaced: the caller gets a 409 that sends them to
support, and one error line names the customer's id ("does not know the
customer a workspace stores"). Check `STRIPE_SECRET_KEY` first. Only when the
key is right and the customer is of no use (made with a test key, for
example), set the account's `stripeCustomerId` to `manual:<tenantId>`, and the
next checkout makes a real one.

### How the webhook applies a subscription event

`handleWebhookEvent` in [`src/lib/stripe.ts`](../src/lib/stripe.ts)
never writes the subscription a Stripe event carries. Stripe does not
deliver events in order and re-delivers late ones, so that snapshot can
be older than the state already stored. For `checkout.session.completed`,
`customer.subscription.created` / `.updated` / `.deleted` and
`invoice.payment_failed` / `.payment_succeeded`, the event only names
the subscription. The handler re-fetches it from Stripe and writes the
live answer. The order events arrive in therefore decides nothing, and
an invoice event's type sets no status of its own (#5316).

* An invoice names its subscription in
  `parent.subscription_details.subscription` (current API versions, and
  the only field the pinned SDK's types expose) or in the top-level
  `subscription` (older API versions), as an id or an expanded object.
  An invoice that names no subscription changes nothing.
* `BillingAccount` stores one `stripeSubscriptionId`. Every event but
  `checkout.session.completed` is applied only when the stored id is
  null or equals the subscription the event names. An event about any
  other subscription is recorded in `BillingEvent`, changes nothing, and
  logs one line ("concerned a non-current subscription"). A completed
  checkout of a plan is what sets a new subscription, so it is exempt.
* **No second checkout while a subscription runs** (#6854). `POST
  …/billing/checkout` asks Stripe about the stored subscription and answers
  409 while it is `active`, `trialing`, `past_due`, `unpaid` or `paused`:
  Stripe would charge both. The plan of a running one is changed in the
  customer portal, so the portal has to allow it: in Stripe, "Customers can
  switch plans", with the two configured prices as its choices. Where it is
  off, nobody can change a running plan by themselves.
  The same answer meets a workspace whose running plan the account does not
  store: Stripe is asked for the customer's subscriptions, so one that was just
  paid, its event still on the way, counts. It is written to the account as the
  checkout is refused, so the page shows the plan and "Manage billing" when it is
  loaded again.
* **Two running subscriptions of one customer.** They come about in two ways.
  Two checkouts opened before either was paid can both be completed: the second
  takes the first one's place in the account and logs one warning ("took the
  place of another stored subscription") with both ids. Or somebody makes a new
  one by hand in Stripe's dashboard before cancelling the old one: the account
  keeps the old one, and the new one's events are "non-current".
  Either way **the customer pays for both until somebody cancels one**, and
  nothing here does. Cancel the one that is not wanted in Stripe by hand, and
  refund what was paid for it.
  Which of the two is cancelled does not matter to the account. When the stored
  one ends, Stripe is asked for the customer's other subscriptions, and one that
  runs (the five statuses above) and names a workspace's plan is taken up in place
  of `FREE`, with its own plan, status and dates; one log line names both ("took
  up another that its customer is charged for"). Of several, the one that is paid
  for goes before one that is owed, then the higher plan, then the newest. A
  subscription of something else, and one whose first payment is still open, are
  not taken up; the latter is applied by the event of its payment.
* **Only a workspace's plan is applied** (#6852). A subscription names one
  by the price of one of its items, `STRIPE_PRICE_ID_PRO` or
  `STRIPE_PRICE_ID_ENTERPRISE`, or, at any other price, in `metadata.plan`
  (`PRO` or `ENTERPRISE`, which the product's own checkout has always
  written). The price comes first because the customer portal changes it and
  not the metadata (#6854). One that does neither is something else the
  customer pays for, or something this build does not know: its events, a
  completed checkout and its end included, are recorded, change nothing, and
  log one warning ("names no workspace plan") with the subscription's id. Such
  a subscription used to be read as PRO.
* A subscription whose first payment has not gone through (`incomplete`) gives
  no plan yet, and its end takes none away.
* The subscription an account already stores goes on at whatever price: at one
  that is not configured (made by hand in Stripe's dashboard, or replaced in
  this configuration since), its status, its dates and its end are written, and
  the plan stays the one the account holds. Its metadata is not asked again: it
  is its checkout's, and may be older than a change in the portal. To change
  such a plan, move the subscription to a configured price.
* The write itself is conditional on the `stripeSubscriptionId` read
  before the Stripe round trip (an `updateMany` naming that value, null
  included). If another event changed it in the meantime, typically a
  checkout committing a new subscription, the write matches no row,
  changes nothing and logs one line ("changed during the re-fetch"). The
  event is still recorded: the account already holds newer state, and a
  re-delivery would find it and change nothing either. A completed
  checkout of a plan that runs writes unconditionally, because it replaces
  whatever is stored, including a deletion that committed during its own re-fetch.

* A live status of `canceled` or `incomplete_expired`, or Stripe
  answering `resource_missing`, is written as a deletion: `status =
  CANCELED`, `plan = FREE`, `stripeSubscriptionId = null`, unless another plan
  of the customer's runs, which is taken up instead (above). The
  exception is an account that does not store that subscription: the
  event changes nothing (one log line, the event recorded). One that
  stores none never subscribed or already had the deletion applied, and
  its plan may be one an operator set with `changeTenantPlan`. One that
  stores another has bought a plan since, and a checkout that Stripe
  delivers again after its own subscription ended must not reset that
  plan to FREE while it is being paid for (#6854).
* Any other live status is written as it stands: the plan the
  subscription names (above), status mapped from Stripe's, period end and
  trial end from the subscription.
* If the re-fetch, or the question what else runs, fails for any other reason
  (network, rate limit, Stripe outage), nothing is written and the event is
  not recorded in `BillingEvent`. `/api/stripe/webhook` answers `503`, so
  Stripe delivers the event again, and the retry re-fetches.

Signature verification and the `BillingEvent.stripeEventId` idempotency
check run before any of this. `/api/stripe/webhook` answers:

* `400` when the signature does not verify;
* `503` when the live subscription could not be re-fetched;
* `500` for any other processing error (a database error, say), so
  Stripe delivers the event again rather than dropping it;
* `200` otherwise, including events it ignores.

The `BillingEvent` row is written only after the account write
succeeds, so an event that failed is not recorded and its re-delivery is
processed rather than skipped as a duplicate. A failure is logged with
the event id and type and the error's class and code, never the payload.

### How a card pays for modules

An organization pays CRM, ERP, Inflect Business and Islestone as a Stripe
customer of its own (`OrganizationBillingAccount`), never as one of its
workspaces. The customer an event names says which of the two it is about:
`/api/stripe/webhook` asks `applyModuleCardEvent`
([`usecases/module-card-payments.ts`](../src/app-layer/usecases/module-card-payments.ts))
first, and only what is no organization's goes to the workspace plans above.

**Nobody can pay by card yet.** `MODULE_PAID_CHECKOUT_ACTIVE` is off, and while
it is, `POST /api/org/:slug/module-plans/checkout` refuses before it looks for a
customer. The reading below has to run in every container before the first
customer exists.

* **An owner buys.** `POST /api/org/:slug/module-plans/checkout`
  (`{ offer, seats }`) answers the address of Stripe's payment page. Owners
  only; an admin's attempt is `ORG_AUTHZ_DENIED` on the organization's trail.
  `moduleCheckoutRefusal`
  ([`module-checkout.ts`](../src/lib/billing/module-checkout.ts)) says where
  nothing can be bought: not on sale, self-hosted, no price or no portal set
  here, a module not granted, paid by card already, a plan the operator gave.
  The page shows "Buy by card" by the same rule. Paused plan changes
  (`MODULE_PLAN_CHANGES_ACTIVE`) stop it too, because the payment would give
  nothing until they go on. Then Stripe is asked, so a payment whose event has
  not come yet is recorded and not made twice. A payment page lives for an hour,
  and opening one ends the customer's other open ones. Opening it writes nothing
  here but the customer's id.
* **An owner changes or cancels.** `POST /api/org/:slug/module-plans/portal`
  answers the address of Stripe's customer portal, with checkout off too: who
  pays must be able to stop. Its settings are the modules' own
  (`STRIPE_PORTAL_CONFIGURATION_ID_MODULES`), because the workspace plans'
  portal offers their prices. Without them no offer is sold by card.
* **VAT.** A price is before VAT (owner decision 859). The payment page asks for
  the address and the VAT number and has Stripe work the VAT out
  (`automatic_tax`). It adds VAT only for the countries in the account's tax
  registrations. **With none registered the page still opens and charges no
  VAT**, so see the runbook below before the switch.

* **A price for a seat.** Each offer has one monthly price in Stripe, whose
  quantity is the number of seats. Its id is set as
  `STRIPE_PRICE_ID_MODULE_CRM`, `_ERP`, `_BUSINESS` or `_PM`. One price set for
  two offers is nobody's. When a price is raised, the setting names the new one;
  who bought at the old one keeps it, and is still recognised: by the offer the
  subscription already pays for here, then by `metadata.offer`, which checkout
  writes. That works for a subscription with one item. One that names no module
  at all changes nothing and is named to the operator (below).
* **An event is a reason to look.** Whatever it says, every subscription of the
  customer is read from Stripe, and what they pay for together is written: two
  subscriptions of one offer give the seats of both, and a change of offer in the
  customer portal ends the old one and begins the new one. So the order in which
  events arrive decides nothing.

  | Stripe's status | Here |
  | --- | --- |
  | `active`, `trialing` | ACTIVE, with the seats bought |
  | `past_due`, `unpaid`, `paused`, one this build does not know | PAST_DUE: full use for 7 days from the first failure, then reading only. The seats stay as they were until it is paid, also through a change of plan. The 7 days belong to the debt. A change of plan that the card declines begins the new one with all of them; an owner who owed already has what is left, in whole days; and where the plan before it has ended, or a debt was never seen begin, there are none, and its modules are read only until it is paid |
  | `incomplete` | nothing yet: the first payment is open |
  | gone, `canceled`, `incomplete_expired` | ENDED, with 30 days to export |

* **What the operator decided stays.**
  - A plan given by hand (`OPERATOR`) has no Stripe subscription behind it. No
    card ends it, and none takes it over: an owner who changes to that plan in
    the portal pays for nothing, and the operator is told.
  - A suspension is neither lifted nor ended by a card. Only the seats move. A
    plan that shares a module and that a card begins (CRM changed to Inflect
    Business) is suspended from the start. To lift it, send `ACTIVATED` for the
    plan that is paid for and `ENDED` for the one left behind.
  - A plan ended by hand stays ended while the card goes on paying, and the
    operator is told every day, also when the owner changes the plan in the
    portal: it is the same subscription in Stripe. Cancel it there as well.
  - The number of seats of a plan paid by card is the card's. One given by hand
    lasts until Stripe is read again: change the quantity in Stripe.
  - To move a customer from card to invoice, cancel in Stripe first, and give the
    plan by hand once it has ended here.
* **Paid for nothing.** Each payment that gives nothing is logged with every event
  and every day, as "An organization pays Stripe for something it does not get",
  with the reason: `NAMES_NO_OFFER` (the price is no offer's), `NOT_SOLD`,
  `GIVEN_BY_HAND`, `ENDED_BY_HAND`, `NOT_GRANTED` (a payment grants no module, and
  the portal offers every customer the same plans), or `REFUSED` (a payment of a
  shared module is held). Settle it here or refund it in Stripe.
* **The audit edition.** An organization cannot move to it while a card pays for a
  module: cancel the plan in Stripe first. Stripe itself is asked, so a payment
  that gives nothing here counts too, and without its answer nobody moves.
* **A disputed payment.** No event about a dispute at the bank is listened for, so
  a customer who disputes a payment keeps the module until the subscription is
  cancelled in Stripe. Stripe writes to the account about each dispute: settle it
  there, and cancel the subscription where the money is not coming back.
* **The wrong key.** A customer that Stripe does not know at all is no customer
  who stopped paying: nothing is ended, and each reading fails until the key is
  right again.
* **The log.** Every change is a `STRIPE` event in `ModuleBillingEvent`, with
  Stripe's event id, the offer and the kind as its id and the time at which
  Stripe was read. The operator's read shows it
  (`GET /api/admin/organizations/:slug/module-subscriptions`).
* **Answers.** `503` when Stripe could not be read, `500` for any other failure,
  a pause of plan changes (`MODULE_PLAN_CHANGES_ACTIVE`) included. Nothing is
  written then, and Stripe sends the event again for up to three days.

* **Once a day** the lifecycle job (`module-subscription-lifecycle`, 07:35 UTC)
  reads every such customer from Stripe and records what is different, which is
  what no webhook brought. It warns when it finds something ("a card payment
  that no Stripe webhook had brought"): the endpoint in Stripe needs a look.
  When Stripe does not answer three times in a row it stops until the next day.
  Where nothing is different nothing is written.

### Turning on payment by card

Everything here is done by whoever runs the deployment, first in a Stripe
sandbox and then in the live account. What was read in Stripe's documentation is
as of 2026-12-31.

1. **Terms.** The terms of sale are approved, and say what a month is, when a
   change of seats is charged, and what happens to the data after the end.
2. **VAT.** In Stripe under Tax: the head office's address, "exclusive" as the
   default tax behaviour, the tax code for software as a service, and **a
   registration for every country where VAT is due**. Without the registration
   Stripe charges none and says nothing. Whoever keeps the books confirms the
   list, and the rule for companies elsewhere in the EU that give a VAT number.
3. **Products.** One product for each offer, each with one monthly price for a
   unit, by the quantity ("licensed", not metered). Two offers in one product
   cannot both be offered in the portal. Set the price ids as
   `STRIPE_PRICE_ID_MODULE_CRM`, `_ERP`, `_BUSINESS` and `_PM`; an offer that is
   not to be bought by card gets none. Islestone's (`_PM`) is set, and its product
   put into the portal, only once it is on sale (`SOLD_OFFERS`). A seat a month,
   before VAT (owner decisions 859 and 869): CRM EUR 12, ERP EUR 15, both together
   (`BUSINESS`) EUR 22, Islestone EUR 12.
4. **The portal.** A configuration of its own, through the API or a second one in
   the Dashboard, its id as `STRIPE_PORTAL_CONFIGURATION_ID_MODULES`:
   - change of quantity on, from 1 to 100,000; change of plan on between the
     products of step 3 and no others;
   - changes charged at once in proportion (`always_invoice`), so that seats are
     paid for on the day they are used;
   - a change during the free days goes on being free (`trial_update_behavior:
     continue_trial`): by default Stripe ends them and charges at once;
   - cancelling on, **at the end of the period**;
   - pausing off: a paused subscription is owed here, so its people would lose
     the module after 7 days;
   - billing address, VAT number, payment method and invoices on.
5. **The webhook** (`/api/stripe/webhook`) has to send
   `checkout.session.completed`, `customer.subscription.created`, `.updated`,
   `.deleted`, `.paused` and `.resumed`, `invoice.payment_succeeded` and
   `invoice.payment_failed`. The daily comparison finds what is missing, a day
   late.
6. **Emails.** In Stripe's settings: receipts, the mails about a card that
   failed or is about to expire, and **the reminder before a free trial ends**,
   which the card networks ask for because a plan bought during a trial is charged
   when its free days are over. Inflect sends none about a card.
   The free days are of the whole purchase: Inflect Business bought during a
   trial of CRM is charged when that trial ends, ERP with it. It can happen once
   for each organization, because CRM and ERP can each be tried once.
   Under Stripe's public business details, name the address of `SUPPORT_EMAIL`:
   it stands on every receipt.
7. **Walk it in the sandbox**, on a deployment with the sandbox's keys and
   checkout on: buy three seats with a VAT number and without one and read the
   VAT on the invoice (`not_collecting` as its reason means that a registration is
   missing); buy during a trial, read the free days on the page, change the plan
   and see that the first charge stays where it was; add a seat; in the portal
   change the card to a test card that Stripe accepts and then declines
   (`4000 0000 0000 0341`) and let a month pass; cancel, and let the period end,
   both with a test clock.
   After each step the modules page and
   `GET /api/admin/organizations/:slug/module-subscriptions` say the same as
   Stripe. No test in this repository has talked to Stripe itself.
8. **The release with all of this runs in every container**, `worker` included.
   An older one does not know a customer of an organization's: it acknowledges
   the event and does nothing.
9. **The switch**: `MODULE_PAID_CHECKOUT_ACTIVE` in a pull request of its own.

**Going back.** Switching it off stops new purchases. Who has bought goes on
being served, and can still change and cancel. **After a restored backup** a
customer made since the backup is unknown here, and pays for nothing: search the
log for "Stripe event for a customer that no workspace has", and in Stripe for
customers whose `metadata.organizationId` has no `OrganizationBillingAccount`.

### "We just added a new gated resource and limits aren't applying"

Three things to verify in order:
1. The resource is listed in `GatedResource` AND `PLAN_LIMITS`.
2. `getCurrentCount` has a `switch` arm that returns the actual
   count for the resource (not `0`, not `undefined`).
3. The create-site calls `await assertWithinLimit(ctx, '<resource>')`
   AFTER the RBAC `assert*` and BEFORE the DB write.

If all three are correct, the gate is firing — confirm with a
unit test that mocks `BillingAccount.findUnique` to return your
target plan and the resource count to the limit value.

---

## See also

* [`src/lib/billing/entitlements.ts`](../src/lib/billing/entitlements.ts) — the implementation.
* [`src/lib/stripe.ts`](../src/lib/stripe.ts) — Stripe wrapper used in SaaS mode for checkout / portal flows.
* [`tests/unit/billing/entitlements.test.ts`](../tests/unit/billing/entitlements.test.ts) — exhaustive test for the SaaS / self-hosted decision and the `assertWithinLimit` enforcement path.

## Billing as a sub-processor

Stripe is a sub-processor in **SaaS mode only** (`STRIPE_SECRET_KEY` set);
self-hosted mode never calls it. See the Stripe entry in
[`docs/sub-processors.md`](./sub-processors.md) for the data shared and
the legal basis.
