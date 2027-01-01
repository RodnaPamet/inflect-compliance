# 2027-01-01 — A finding or a request from the register, the accounts and the cut-off test (Infleqt Audit 7f, part 2)

**Commit:** see the pull request for 7f part 2 (#6260).

## Design

Part 1 (`2026-12-31-audit-inventory-follow-ups.md`) let the auditor raise lines of a test
count and rows of a calculation as one finding or one draft request. Part 2 gives the same act
to the three surfaces left, through the same route, usecase, link table and dialog:

| Source | Raised when, read again on the server | One exception is | Stored on the link |
| --- | --- | --- | --- |
| `ITEM` | the item shows a look of the register (`looksOf`) | an item of one stock list | `datasetId`, `itemCode` |
| `LEDGER` | the lists do not agree with the balance to the cent, or rows have no value (`isRaisableBalance`) | one balance record | `ledgerBalanceId` |
| `CUTOFF` | the document's LAST check is an error (`judgeCheck(...).isError`) | a document: number, way, booked day | `cutoffCheckId` of the check read, `docNo` |

- **Holds.** The register and the accounts take the audit's shared lock (`holdAudit`) and refuse
  a completed or cancelled audit. A cut-off test takes its own hold, `holdCutoffTest`, moved from
  the cut-off usecase into `services/audit-inventory-hold.ts` beside the count's and the run's,
  so both usecases hold a test the same way (`CUTOFF_SET_ASIDE`, `AUDIT_CLOSED`).
- **A cut-off document is one exception, whichever check names it.** A link stores the check its
  raise read, and is found again by the check's test, way and booked day plus the link's own
  `docNo`. A later check of the same document is the same exception, so it is still held.
- **The register's looks are worked out in one place for the page and the act.** `looksOf`
  (`lib/audit-inventory/register.ts`) repeats the four `LOOK` conditions of
  `AuditInventoryReadRepository`, and every register item now carries its `looks`; the act reads
  the items by code (`itemsOfCodes`, one statement for up to 50) and asks `looksOf` of each.
- **The way back** names each source with its audit (`FollowUpSource.auditId`), because the
  register and the accounts are opened by audit. A stock list deleted since is named, not linked.

## Files

| File | Role |
| --- | --- |
| `prisma/migrations/20270407100000_audit_inventory_exception_link_sources/` | Two foreign keys with their indexes, and the check's `(tenantId, id)` key they refer to |
| `src/lib/audit-inventory/follow-ups.ts` | Five sources, their keys, `isRaisableItem`, `isRaisableBalance`, `isRaisableCheck` |
| `src/lib/audit-inventory/register.ts` | `looksOf`, and `looks` on every register item |
| `src/app-layer/usecases/audit-inventory-follow-ups.ts` | The three sources read, judged and linked; their way back |
| `src/app-layer/services/audit-inventory-hold.ts` | `holdCutoffTest` (moved) and `holdAudit` |
| `src/app-layer/repositories/AuditInventoryExceptionLinkRepository.ts` | Keys and columns for the new sources |
| `…/inventory/_components/follow-ups.tsx` | The register's, the accounts' and the cut-off test's acts, marks and dialog |
| `…/inventory/InventoryClient.tsx`, `_components/AgreementPanel.tsx`, `cut-off/[testId]/CutoffClient.tsx` | The pages |
| `src/components/audits/FromInventory.tsx` | The way back to every source |

## Decisions

- **Part 1 said part 2 needs no migration; it needs a small one.** The columns were added in part
  1. The two foreign keys were not, because the check had no `(tenantId, id)` key to refer to.
  Each link now goes with the balance or check it names, as part 1's links go with their line or
  result. The check's table is bounded per test, so its new unique index is built at once.
- **No foreign key from an item's link to its stock list.** An imported file can be deleted
  once its work is done. The link keeps the item's code, as a calculation's results do, and the
  way back says the list was deleted.
- **The register marks an item raised from any of the audit's work** (`ofItem`), because the
  same item comes back from a count, a valuation and the register. Raising again is refused only
  on the same source and kind, as in part 1.
- **The accounts raise one balance at a time, the latest only.** An earlier balance was
  corrected by the later one, so there is nothing left to raise of it; a new balance record is a
  new matter, raised again.
- **Documents nobody booked** have the two buttons above their list rather than ticks: the list
  is short, and every error on it not raised that way is raised together.
- **The finding's `sourceRef` names the record by id** (`list:`, `balance:`, `cutoff:`), never
  an item or a document number, and the audit row names ids and a count only, as in part 1.
