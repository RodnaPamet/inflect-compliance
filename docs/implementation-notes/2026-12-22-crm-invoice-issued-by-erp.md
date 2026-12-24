# 2026-12-22 — CRM's finance queue marked by the invoice ERP issued

## Design

```
ERP, one transaction                 ERP's job                    CRM's job
issue or void the invoice      ->    erp-crm-request-answer  ->   crm-invoice-issued
  + ModuleOutboxEvent (ERP)            reads its document           lock the number and the intent
                                       copies it into               link, review, hold or fact
                                       crm-invoice-issued/1         once per ERP document
```

An outbox event names a consumer of its own module only (D16), so ERP tells
itself first. Its job reads the document as it stands and enqueues CRM's job
with a copy in a contract CRM publishes. The registry runs that job only while
the workspace holds CRM. No key, table or read crosses, and nothing after the
ERP commit can undo the issue.

The request is matched by its own reference: `sourceRef` of a routed
`CRM_INVOICE_REQUEST` is CRM's invoice intent id. A reference naming no intent
of the workspace marks nothing.

| Intent when the answer arrives | What it becomes |
| --- | --- |
| Queued or held, same currency and gross | LINKED, issuer `ERP`, ERP's number and day |
| Queued, other figures | HELD, `ERP_FIGURES_DIFFER` |
| Handed off or linked | IN_REVIEW, `ISSUED_BY_ERP`; the earlier number and issuer stay |
| Being issued, in review, or held with other figures | Unchanged; the audit row says so |

A void records the VOIDED fact on the linked invoice. The answer states the
document as it stands, so the two answers may arrive in either order.

## Files

| File | Role |
| --- | --- |
| `src/lib/modules/crm/contract/invoice-issued.ts` | The contract: shape, digest, parse |
| `src/lib/modules/erp/events.ts`, `jobs.ts` | ERP's first outbox event and its job |
| `src/app-layer/usecases/erp/request-answers.ts` | Append the event; read the document; hand the copy over |
| `src/app-layer/usecases/crm/invoice-issued.ts` | Apply one answer to the intent |
| `src/app-layer/usecases/crm/invoice-links.ts` | Finance's decision on an ERP invoice in review |
| `prisma/migrations/20261225120000_crm_invoice_issued_by_erp/` | The third issuer and link source, and the steps the triggers admit |

## Decisions

- **At most once is a key, not a check of the state.** The link (or the hold's
  history row) carries the command id `erp-issued/<documentId>`, unique per
  workspace and outside the alphabet a caller's command id is held to. It is
  asked under the intent's row lock. The same document told with other content
  is refused.
- **Other figures hold the entry rather than link it.** Linking would say the
  accepted quote was invoiced as accepted; leaving it queued would let finance
  issue a second invoice. The hold reason is CRM's own and no request can name
  it.
- **Confirming ERP's invoice does not move the issuer.** An entry finance
  handed off keeps MANUAL, which is fixed for good; the effective reference is
  ERP's. An invoice issued through an accounting connection stays, so ERP's
  can only be dismissed there.
- **A credit note is not told.** A partial credit has no counterpart in CRM's
  invoice dimensions, and a full one is not a void.
- **An answer CRM could not take is not replayed.** A workspace that did not
  hold CRM when the answer ran, and an entry being issued or in review then,
  keep what they had. For the second the audit row names the document.
- **Forward only.** The migration widens CHECKs and two trigger functions and
  touches no row. An older build reading an ERP-issued entry shows it linked
  with the number and its issuer as not chosen yet.
