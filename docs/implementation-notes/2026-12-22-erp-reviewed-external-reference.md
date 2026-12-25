# 2026-12-22 — A confirmed external hold records its document reference

**Commit:** see the commit that adds this note.

## Design

ERP binds each source revision to the issuer in force on its day. A source
bound to the external issuer can be held: a late entry in a closed period, or
an external result that did not resolve. A reviewer then confirms or voids it,
and it becomes `REVIEWED`. That was final, so the document the external issuer
wrote could never be named (the residual risk in
`2026-12-22-erp-accounting-hardening-review.md`).

One later result may now be recorded on such a binding. It is the same call as
before (`recordErpExternalResult`, the external-result route), by the same
people (`accounting_manage`), naming the version read.

| Binding | A later ISSUED result |
| --- | --- |
| External, held, then confirmed, no reference | recorded; stays `REVIEWED`, next version |
| The same, reference already recorded | the same reference replays; another is 409 `ERP_EXTERNAL_RESULT_DIFFERS` |
| External, held, not yet reviewed | 409 `ERP_SOURCE_STATE` |
| Voided | 409 `ERP_SOURCE_STATE` |
| Issued by ERP | 409 `ERP_SOURCE_NOT_EXTERNAL` |

The guard trigger admits exactly that move: the reference from empty to a
value, the version by one, and no other column. It also refuses a review that
carries a reference itself, so the reference always comes from this call.

## Files

| File | Role |
| --- | --- |
| `prisma/migrations/20261225110000_erp_reviewed_external_reference/` | the guard's one new move (function body only) |
| `src/lib/erp/routing.ts` | `takesReferenceAfterReview`, the pure rule |
| `src/app-layer/usecases/erp/routing.ts` | `recordErpExternalResult` |

## Decisions

- **The status stays `REVIEWED`.** `EXTERNAL_CONFIRMED` would lose who
  reviewed the hold and what they decided.
- **The rules about two issuers needed no change.** A confirmed external hold
  already counted as issued outside (`correctsExternalDocument`, in the usecase
  and in the trigger) and already counted as settled for the check on earlier
  revisions. With a reference it still does, so ERP's correction of it takes
  the second approver where the workspace asks for one.
- **An unresolved result is not accepted after the review.** The reviewer has
  already decided the hold.
- **A reference is written once.** A wrong one is not corrected in place; a
  later source revision is.
