# 2026-12-31 — A finding or a request from inventory exceptions (Infleqt Audit 7f, part 1)

**Commit:** see the pull request for #6260, part 1.

## Design

The auditor ticks 1 to 50 exceptions of one count or one calculation in its results table and
presses **Raise a finding** or **Ask the client**. A window proposes the text; on save one act
makes one finding, or one draft request, and links every exception to it.

```
results table ── batch act ──> FollowUpDialog ── POST /audits/inventory/follow-ups
                                                     │
              raiseInventoryFollowUp (one transaction, the count's or run's hold)
                ├─ read each exception again (a line with a difference / a found row)
                ├─ a turn per exception, then: replay? already raised (live, same kind)?
                ├─ createFindingInTx  |  createEvidenceRequestInTx (draft, caller requests)
                ├─ AuditInventoryExceptionLinkRepository.add (the links)
                └─ INVENTORY_FOLLOW_UP_RAISED (ids and a count)
```

`AuditInventoryExceptionLink` is one row per exception and act: the audit, the source (`COUNT_LINE`
or `RESULT`; `ITEM`, `LEDGER` and `CUTOFF` are declared for part 2), the exception's keys, the
item code for the register, and exactly one of the finding and the request. It is added and
never changed (`audit_inventory_added_only`), and cascades with the audit, the finding and the
request. Whether a link still holds is read, not stored: a finding in the bin, or a cancelled
request, holds nothing.

The pages read `GET …/follow-ups?auditId=` once to mark the rows raised before, and the finding's
panel and the request's page read it by `findingId` / `requestId` for the way back, in the audit
edition only.

## Files

| File | Role |
| --- | --- |
| `prisma/schema/audit-inventory.prisma`, migration `20270406100000_audit_inventory_exception_links` | The table, its CHECKs, the added-only trigger and its row policies |
| `src/lib/audit-inventory/follow-ups.ts` | Pure: what can be raised, the keys, the limits |
| `src/app-layer/repositories/AuditInventoryExceptionLinkRepository.ts` | The one writer, and the reads by exception, act, target and audit |
| `src/app-layer/usecases/audit-inventory-follow-ups.ts` | Raise and list |
| `src/app-layer/usecases/finding.ts` | `createFindingInTx`, the body of `createFinding`, so both write a finding the same way |
| `src/app/api/t/[tenantSlug]/audits/inventory/follow-ups/route.ts` | POST under `audits.fieldwork`, GET under `audits.view` |
| `src/app/t/…/audits/inventory/_components/follow-ups.tsx` | The window, the batch acts, the marks |
| `src/components/audits/FromInventory.tsx` | The way back on a finding and a request |

## Decisions

- **One finding per act, not one per item.** Fifty items of one kind are one matter for the
  file; the items are listed in the description, and the links say which they were.
- **The title names no item.** It is read in the list of findings and by the External
  auditor; the items go in the description, which is encrypted. The request's text names the
  items and never how they were chosen: the sample, the method and the threshold are the
  firm's.
- **The proposed text is the page's, from its own words.** The server checks and writes; it
  proposes nothing, so there is no second route and the text is in the person's language.
- **How serious a finding is has no default.** The window refuses to save without it.
- **A request is a draft whose form opens next.** Whom to ask and when it is due are named
  there, under every rule the request already has; this step adds none of its own.
- **Raised once of each kind.** A finding and a request about the same item are allowed,
  because asking the client often follows a finding; a second finding is not, while the first
  stands. A finding moved to the bin, or a request cancelled, frees its items.
- **The exceptions are read again in the transaction**, under the count's or the run's own
  hold, so a set-aside count or a closed audit refuses, and a line that no longer differs is
  `NOT_AN_EXCEPTION`. Two acts at once take turns per exception, in a fixed order.
- **The table is named for what it is, a link.** A model whose name says "follow-up" reads
  as a task of its own to the module task rule; this row is not work for anybody, it records
  where an exception went. The routes and the pages keep the word, which is what people do.
- **Part 2 needs no migration.** The source column already admits the register's items, the
  difference to the accounts and the cut-off test's documents.
