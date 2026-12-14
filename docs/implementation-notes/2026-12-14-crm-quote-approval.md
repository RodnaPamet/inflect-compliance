# 2026-12-14 — CRM quotes: commercial approval and customer decisions (Inflect Business P06.2)

## Design

P06.1 froze each priced revision and gave it a content hash. P06.2 moves a
revision through its life only by recorded decisions, one row each:

```
            SUBMIT (within limits)
  DRAFT ──────────────────────────────► APPROVED ── PRESENT ──► PRESENTED ── ACCEPT ──► ACCEPTED
    │  ▲                                   ▲                        │
    │  │ RETURN (reason)                   │ APPROVE                └─ DECLINE (reason) ──► DECLINED
    │  │                                   │
    └──┴─ SUBMIT (above limits) ──► PENDING_APPROVAL

  any live status ── EXPIRE (server, once the last valid day has passed) ──► EXPIRED
  any live status ── a new revision ──► SUPERSEDED (P06.1, no decision)
```

`CrmQuoteDecision` records the action, the from and to status, the content
hash it was taken on, the policy read at submission, a reason code, a note,
the acceptance (method, the customer's time, signatory, reference), the
person and a command id with its fingerprint.

The usecase (`usecases/crm/quote-decisions.ts`) does everything in one
transaction after a conditional bump of the quote's version, which is the
lock repricing already takes: replay check, the caller's right (a seller who
may work the deal, or an approver who neither wrote the revision nor owns
the deal), integrity re-check, the hash the caller read, "is the current
revision", expiry, state, deal stage, the brake, then the decision row, the
revision's status, the account timeline and the audit row.

The database holds the same rules: the decision trigger compares the row
with the revision (quote, hash, status, order, expiry, author and deal owner
for an approval, current revision and time window for an acceptance), and
the replaced revision trigger refuses any status move other than
supersession unless the newest decision names it.

## Files

| File | Role |
| --- | --- |
| `prisma/schema/crm.prisma`, `enums.prisma`, `auth.prisma` | `CrmQuoteDecision`, two enums, approval settings columns |
| `prisma/migrations/20261214020000_crm_quote_decisions/` | Table, shape CHECK, decision trigger, replaced revision trigger, RLS with `module_visibility`, no DELETE for `app_user` |
| `src/lib/crm/quote-approval.ts` | Pure approval rule, closed vocabularies, acceptance time window |
| `src/lib/crm/quote-brake.ts` | `CRM_QUOTE_PRESENTATION_ACTIVE` |
| `src/lib/permissions.ts`, `src/lib/modules/crm/manifest.ts` | `crm.quotes_approve` |
| `src/app-layer/usecases/crm/policy.ts` | `quoteApprovalRefusal`, `assertMayApproveQuote` |
| `src/app-layer/usecases/crm/quote-decisions.ts` | The decision command and the decision panel |
| `src/app-layer/usecases/crm/quotes.ts`, `quote-settings.ts` | Panel on every read; approval limits in the settings |
| `src/app/api/t/[tenantSlug]/crm/quote-revisions/[revisionId]/decisions/route.ts` | The one decision route |

## Decisions

- **Within the limits, the submission is the approval.** The plan asks for
  approval above a threshold. Asking a second person to approve a list-price
  quote would train approvers to click through; the seller's submission is
  recorded with the policy it read, so the record still says why no
  approval was needed.
- **A discount AT the limit needs no approval.** "Above 10%" read literally;
  the unit test pins both sides of the boundary.
- **A separate key, not a role check.** `crm.quotes_approve` is OWNER and
  ADMIN by default and can be given to a sales manager through a custom
  role. It is in no API-key scope group: an approval is a person's act, and
  the usecase refuses a key even if a scope ever carried the key.
- **Neither the author nor the deal's owner.** The author is the obvious
  conflict; the deal's owner is paid on the deal, so approving a colleague's
  quote on one's own deal is the same conflict one step removed.
- **No approval at a private account.** A private account is its owner's
  alone, so no approver could see the revision; the submission is refused
  rather than left waiting for nobody.
- **An acceptance never moves the deal.** Winning the deal stays the
  seller's move on the board, so the pipeline's history keeps one source.
  P06.3 hands the accepted revision to finance; nothing here creates an
  invoice.
- **No acceptance after the last valid day.** The seller revises instead.
  The time window allows five minutes of clock skew ahead of now and before
  the revision.
- **Expiry is stamped by the first decision that meets it**, committed,
  then refused. There is no sweeper: P06.1 already reads expiry at display
  time, and a stamp is only needed once a decision would otherwise act on
  an expired offer.
- **The brake covers only presenting and accepting**, the two steps that
  reach a customer; approvals keep working while it is off.
