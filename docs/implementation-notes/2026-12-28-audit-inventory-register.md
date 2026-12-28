# 2026-12-28: The inventory register (Infleqt Audit 7a)

**Issue:** #6255, the first step of Phase 7 of `docs/infleqt-audit-roadmap.md`. It
reads what Phase 6 imported and added up, and records one thing of its own: the
balance in the accounts.

## Design

```
AuditDatasetItem (6d) ──▶ AuditInventoryReadRepository ──▶ items · facets · item
AuditDataset (6a) ──────▶        SELECT only           ──▶ readiness (column-uses.ts)

the auditor ──▶ audit-inventory-ledger ──▶ AuditInventoryLedgerBalance + …List   added, never changed
```

Nothing about an item is stored. The register is what the client's file says, so it
is as right as the summary, and a dataset that is not COMPLETE and READY has no
register: each statement asks that itself.

**What the data is enough for** is one pure function, `inventoryReadiness`, over the
chosen list and the audit's other datasets, judged for the list's own day. 7b to 7e
ask it before they work, and refuse with the same code the page shows. Whether a list
has values is asked of its items, never of its total: +500 and -500 add up to
nothing. A column that is in the file and blank on every row is missing: the import
counted the blank cells of each (`blankCells`), so it costs no read. `without` names
what an enough answer still leaves out: a valuation without a price checks only the
list's own arithmetic, and movements that begin later than 364 days before the list's
day cannot tell what was not issued for a year. Files that follow each other without a
gap count together there.

**The balance in the accounts** covers one list or several of one day and currency.
The totals are copied. A correction is another record, and the newest one that names
a list counts for it. A list is matched by its content hash, so the same file
imported again keeps its balance, and one balance never takes the two of them. The two tables take only INSERT, and a trigger
refuses an update for every role, but for the re-wrap of a key rotation.

**Rows that were removed** (6d) can come back. A dataset without its rows no longer
counts as "the same data", so the client's file can be imported again beside it.

## How a million items are searched

Two partial indexes, for items of stock lists only (`"latestUnitValue" IS NULL`):
`(tenantId, datasetId, itemCode COLLATE "C")` and `(tenantId, datasetId, value DESC
NULLS LAST, itemCode COLLATE "C")`.

| Read, 1,000,000 items | Time |
| --- | --- |
| A page by code, or by value | 2 to 5 ms |
| The 200th page by value | 13 to 22 ms |
| The beginning of a code, found or not | 1 to 4 ms |
| A part of a name, common, rare or absent | 520 to 640 ms |
| One product group, by code; by value | 490 ms; 5 to 7 ms |
| Items in several units (10 of them) | 125 ms |
| The number of items, of each look and of each group | 700 ms |
| One item | 1 ms |
| What the data is enough for, two such lists | 8 to 11 ms |

Through the repository as `app_user` with row security, beside a million items of
another dataset; PostgreSQL 16, 4 CPUs shared with other work, 256 MB of shared
buffers, parallel workers on. Without parallel workers a part of a name takes 1.5 to
1.7 s. In the minutes after an import, before the statistics know the list, an absent
name takes up to 3.1 s, a code by value 125 ms, and the counts 1.8 s. What the data
is enough for took 9 to 46 ms then, with sorting off for that read too.

The indexes take 65 and 74 MB for a million items and add 12 s to the 6 s in which a
summary writes them.

## Decisions

- **Byte order for codes, in its own index and not the primary key's.** The
  database's order differs between servers, and "begins with" cannot be a range in it.
- **A search is separate reads joined, not one `OR`.** In one `OR` neither the code
  nor the name finds its index. Each read carries all the columns shown, because an
  outer lookup by code was planned as a filter over the list until the statistics
  knew it.
- **Sorting is off where an index has what is asked in the order asked.** Before the
  statistics know a new list the planner expects one row of it, and sorts a million.
- **No trigram index for names.** It would be several times as large as both of these
  and every import would pay for it. Above 200,000 rows a name is searched only when
  the auditor asks for it, and after 15 s any read stops with `SEARCH_TOO_SLOW`.
- **By value a page is reached by counting, up to 10,000 items.** Many items are
  worth the same, and a cursor over value and code with NULLs last was more to get
  wrong than the 22 ms it saves.
- **The counts are a request of their own.** They read the whole list; a page does not.
- **Item lines and "elsewhere" are by the exact code.** What is not found is said to
  be not found by its code.
- **A code nobody finds is tried once more in the other alphabet's letters that look
  the same,** and the page says so. It is two more ranges of the code index, and each
  page decides it alone: a search that found something never gets there.
- **The two agree to the cent.** A line's value has up to 6 decimals and an account
  has 2, so a list of unit costs with 4 decimals never came to exactly nothing. The
  whole difference is stored and shown. With rows that have no value the page says
  "equal so far", and the audit trail records no agreement.
- **Each read of the page starts from nothing** (`keepPreviousData: false`). With the
  answer before it kept, another list's items and count stood under the new name, and
  "show more" went on from where the old question had ended.
- **The address holds the audit and the list also when nobody chose them.** A newer
  list would otherwise open from the same link.
- **The balance is typed as people type it.** `1,234` may be either in a file and is
  refused there. Money has no third decimal, so here it is a thousand, and the window
  shows what was understood before anything is saved.
- **The four procedures are shown without links**, because their pages do not exist.
- **The key from a balance's list to its dataset is checked at commit.** Deleting an
  audit deletes its datasets before its balances, and a key checked at once refused
  every deletion of an audit that has a balance.
