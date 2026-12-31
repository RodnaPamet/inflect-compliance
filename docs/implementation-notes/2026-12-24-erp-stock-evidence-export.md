# 2026-12-24 — ERP stock evidence export for an auditor (Inflect Business P26.3)

**Commit:** see the pull request that adds this note.

## Design

An export is a manifest and five CSV files over one company's warehouses and
one period. `docs/inflect-business/audit-evidence-format.md` is the format, and
it is written for a reader who has none of our code.

```
open (pins value entry and ledger cutoffs) ─▶ parts, resumable ─▶ files stored, manifest hashed
      ─▶ PREPARED ─▶ another person approves the manifest's hash ─▶ released ─▶ withdrawn (hash kept)
```

- **Opening** is refused while something in the period waits for a cost, a
  value or a posting. It pins the last value entry and the last journal, so
  what is booked later never changes the set.
- **Building** writes parts of rows, each once, for up to 20 seconds a call.
  The page calls again until it is done, and a stopped build goes on where it
  was. Before the files are stored, everything is read again and tied out.
- **Approval** names the manifest's SHA-256. The stored files are read back and
  hashed first, and again at each download.
- **A later export of the same period and warehouses is a new revision.** Its
  manifest says what changed, in rows and in the value entries behind them.
- **Withdrawing** stops the downloads and keeps every hash and row.

ERP never calls Audit and is never called by it. A person downloads the files
and hands them over. The approval of an export does not touch the books, and
closing a month does not wait for one.

## Files

| File | Role |
| --- | --- |
| `src/lib/erp/costing/export/` | The format: columns, cells, controls, manifest, comparison, and `verify.ts`, the receiver's check |
| `src/app-layer/usecases/erp/costing/exports*.ts` | Opening, building, approving, withdrawing, reading |
| `scripts/erp-stock-export-scale.ts` | The size measurement |
| `docs/inflect-business/audit-evidence-format.md` | The published format |

## Decisions

- **The day a change is booked on decides its period.** That is how the files
  tie to the ledger. A row that happened earlier carries `late`.
- **Revenue is the order's, not an invoice's.** ERP keeps no link from an
  invoice to an order line. The format says so in `price_basis`.
- **Extra columns were added to the first sample**, so that the files tie
  without ERP: `opening_value`, `value_change`, `booked_on`, `late`,
  `value_entry`, `total_cost`. A receiver may ask for others: that is a new
  version of the format.
- **The parts are working copies.** They go when the set is done. Files, hashes
  and the export row stay.
- **An empty set is refused.** It would prove nothing.

## Limits

- No receiver has read a set. Infleqt Audit imports a client's stock lists (issue 6255) and has not been given one.
- A file is held in memory by the S3 storage provider while it is sent, and one
  file holds up to 2 GB.
- After a crash between storing the files and recording them, stored objects can
  be left that no record names. Files of a rejected export stay too.
- An item renamed during a build can carry both names in one set.
