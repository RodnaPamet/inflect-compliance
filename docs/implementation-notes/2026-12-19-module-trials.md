# 2026-12-19 — An organization owner starts a module trial (Inflect Business P12.2d)

## Design

The phase step reads "Exercise the existing checkout, events and portal in
sandbox mode". The open decision U07 (what belongs in the paid plan) has a
safe default: "Use configurable sandbox plans. Keep paid checkout disabled
until terms are approved." So this step gives the organization's owner the
one purchase that needs no terms, a trial, and leaves every paid path off.

Until now only the platform operator could write a module subscription
(`/api/admin/organizations/:slug/module-subscriptions`, the platform key). The
owner's trial is a second CALLER of the same one writer, never a second
writer:

```
POST /api/org/:slug/module-plans/trials   (canManageModules: org admin tier)
  └─ startModuleTrialAsOwner(ctx, { offer, commandId })
       1. ORG_OWNER only            → 403 + ORG_AUTHZ_DENIED row
       2. event owner-trial:<org>:<commandId> already recorded?
            another org/offer/kind  → 409 MODULE_TRIAL_COMMAND_REUSED
            same                    → re-send at the recorded time (replay)
       3. moduleTrialRefusal(facts) → 403 / 409 with a named reason
       4. recordModuleBillingEvent(SANDBOX, TRIAL_STARTED, actor = owner)
            ID_REUSED (double click) → re-read, re-send at the recorded time
            any outcome but APPLIED  → 409 MODULE_TRIAL_NOT_STARTED

GET /api/org/:slug/module-plans          (canManageModules)
  └─ readModulePlansForOrganization: billing mode, paidCheckout OFF,
     trial length, granted modules, each offer's term and the refusal an
     owner would meet, canStartTrials
```

The refusal order is the pure `moduleTrialRefusal`
(`src/lib/billing/module-trial.ts`): an Audit edition is not offered modules;
a self-hosted deployment needs no plan; every module of the offer must be
granted to the organization (a trial makes a grant eligible, never grants);
and no subscription, in any state, may already exist on an offer that shares
a module.

## Files

| File | Role |
| --- | --- |
| `src/lib/billing/module-trial.ts` | Pure refusal rule, in order |
| `src/lib/billing/module-checkout-brake.ts` | `MODULE_PAID_CHECKOUT_ACTIVE = false` |
| `src/app-layer/usecases/module-subscriptions.ts` | Plans read, owner's trial command, the writer's actor |
| `src/lib/server/module-grants.server.ts` | `readOrganizationGrantedModules` |
| `src/app/api/org/[orgSlug]/module-plans/route.ts` | GET plans |
| `src/app/api/org/[orgSlug]/module-plans/trials/route.ts` | POST trial, strict body |
| `tests/guards/module-subscription-single-seam.test.ts` | The trial route is the command's only caller; owner check before the writer |
| `tests/integration/module-trials.test.ts` | Owner only, replays, races, refusals, nothing written on refusal |

## Decisions

- **A module is tried once, whichever offer carried it.** Refusing only the
  same offer would let an owner try CRM, then Business, and get CRM for two
  trials. Any subscription on an offer sharing a module refuses, including an
  ENDED one.
- **The trial is the owner's, not the org admin's.** Both hold
  `canManageModules` and both read the plans; starting a trial commits the
  organization to a term that later lapses to read-only, which is an owner's
  act. The refusal is audited.
- **A double click is a replay, not a conflict.** Two sends of one command
  carry different clocks, so the writer's fingerprint differs and it answers
  `MODULE_BILLING_EVENT_ID_REUSED`. The command catches exactly that, re-reads
  the recorded event, and re-sends at its time, which the writer answers as a
  duplicate of the first.
- **A loser is told why.** Two commands for one offer at once: one starts,
  and the writer refuses the other under its lock with its own code (a trial
  already used, or an event older than the winner's). The command asks the
  refusal rule again and answers `MODULE_TRIAL_ALREADY_USED`, the sentence an
  owner can act on, rather than the writer's bookkeeping.
- **No seat count.** A trial's seats are unlimited (null), as the operator's
  sandbox trial was; named seats apply once a paid plan states them.
- **Paid checkout is off by a source constant.** There is no price, no
  provider and no Stripe mapping. Turning it on is a reviewed diff after U07.
- **Residual: two commands for overlapping offers at the same moment.** The
  refusal is read before the writer's organization lock, so a CRM command and
  a Business command sent in the same instant may both start. The writer's
  planner still refuses a second trial of the SAME offer under its lock. The
  race needs two deliberate commands by the owner within one request's time,
  and costs one extra trial term; closing it needs the rule inside the
  writer's lock, which is P12.H's to weigh.
