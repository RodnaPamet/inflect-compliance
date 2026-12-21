# 2026-12-19 — A module payment nobody can confirm (Inflect Business P12.2b)

## Design

The phase's recovery steps say to "reconcile uncertain events before enabling
new writes", and its hardening regression leaves one ERP payment in an unknown
state and expects that no module reopens, that the payment stays held for a
restricted reconciliation, and that CRM stays usable.

A provider (today the sandbox; later the paid checkout) reports a payment it
could not confirm as `PAYMENT_UNCERTAIN`. The one writer records it like any
other event, and the planner sets `paymentHeldSince` on the subscription to
the event's time. The hold changes no status, so nobody loses or gains
anything at that moment. While it stands:

```
event would give more (raises)          → REFUSED PAYMENT_HELD, logged
event gives less or changes nothing     → applies, hold kept
operator's PAYMENT_SUCCEEDED / _FAILED   → applies as usual, hold cleared
```

"Gives more" is one predicate, `raises`: the subscription becomes ACTIVE
from another status, or its seats rise (NULL is unlimited). It is applied
after the ordinary plan, so every kind, present and future, is judged by its
effect rather than by its name.

A hold is about the payment's modules, not only its row. An organization may
hold CRM, ERP and Business subscriptions side by side, and the best covering
row decides each module's term, so a Business trial started while ERP's
payment is held would reopen ERP through another row. The writer therefore
counts, under the organization's lock, the other subscriptions whose offer
shares a module with the event's offer and hold a payment, and passes it to
the planner as `heldOnSharedModule`. While true, the offer may not be created
and may not give more (`PAYMENT_HELD_FOR_MODULE`), unless the event is the
operator's payment result.

The trigger `organization_module_subscription_forward_only` gains the same
lines for any writer that is not the usecase, and a CHECK keeps a hold no
later than the newest event.

## Files

| File | Role |
| --- | --- |
| `prisma/schema/modules.prisma` | `paymentHeldSince` on the subscription |
| `prisma/migrations/20261220120000_module_payment_hold/` | The column, the CHECK, the trigger's hold rules |
| `src/lib/billing/module-subscription-transitions.ts` | `PAYMENT_UNCERTAIN`, `raises`, the hold and the shared-module rule |
| `src/app-layer/usecases/module-subscriptions.ts` | Reads and writes the hold, counts held offers sharing a module, audits the hold |
| `tests/unit/billing/module-subscription-transitions.test.ts` | Every rule of the hold, pure |
| `tests/integration/module-payment-hold.test.ts` | The P12.H regression against the real database, and the log folded through the planner |

## Decisions

- **The event kind was declared in P12.1a.** Adding an enum value in a later
  deploy would let a container running the previous build meet a row it
  cannot read during a rolling deploy. P12.1a had not shipped, so its
  migration and schema declare `PAYMENT_UNCERTAIN` with no writer, and this
  change adds only a nullable column.
- **The hold never takes anything away.** An uncertain payment is not a
  failed one: a module in full use stays in full use, and a failed payment
  (`PAYMENT_FAILED`) is still how a provider starts the grace. Only raising is
  stopped, which is what "no module reopens" and "reconcile before enabling
  new writes" ask.
- **Only the operator reconciles, and only with a payment result.** A
  provider's later success is refused like any other raise: the provider has
  already been unable to say once. The operator's ACTIVATED is refused too, so
  a reconciliation is always recorded as what was found (paid or failed),
  never as a fresh purchase that hides the question.
- **A reconciliation that changes nothing else is still APPLIED**, because the
  hold moved; the log then shows exactly when the doubt ended.
- **The shared-module rule spares the operator's payment result.** Without
  that exception, a held Business payment and a held ERP payment would each
  refuse the other's success, and neither could be reconciled.
- **Offers that share no module are untouched.** CRM's subscription keeps
  changing beside a held ERP, as "CRM remains usable" asks, and as the rule
  that changing one module never moves another implies.
