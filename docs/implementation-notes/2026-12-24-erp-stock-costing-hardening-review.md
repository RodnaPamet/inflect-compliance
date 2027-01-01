# 2026-12-24 — ERP stock costing and Audit export hardening review (Inflect Business P26.H)

**Commit:** see the pull request that adds this note.

## Design

P26.H checks P26.1 to P26.3: valuing stock, the month close and SAF-T figures
read from it, and the export handed to an auditor. The same session built and
reviewed it, so it is not an independent reviewer. Three readings of the code
by readers who had not written the part they read come closest.

The suites run the real usecases, route handlers and database triggers with
row-level security live:

- `erp-stock-costing-review.test.ts`: the release gate, the failure exercise,
  the recovery, and the separation from every tax filing.
- `erp-stock-costing-routes.test.ts`: every stock value route, read from disk.
- `erp-stock-{costing,costing-steps,costing-reads,close,export}.test.ts` and
  `erp-costing-tables-isolation.test.ts`: each part, its interruptions and its
  tables.

The company holds ERP alone, in an organization with the EXPLICIT module
policy: no CRM, no GRC, no Audit. Companies, items and prices are made up,
files are stored on local disk, and no live service is used.

## Checks

| Check | Result |
| --- | --- |
| Release gate: ten at 60.00, four sent | 240.00 of cost of sales, 360.00 of stock, six on hand. The ledger agrees |
| An auditor counts five | One short, on the auditor's side. Nothing in the books or the set changes. Only a correction approved by a second person takes the unit out, and the next revision says 300.00 |
| Weighted average against oldest first, with rising prices | Oldest first gives a lower cost of sales and a higher stock, by the amounts worked out on paper |
| A customer's return | Comes back at what it left at, not at the present average |
| Failure: six units at 60.00 released as 360.00, then 30.00 of freight, Audit off | The first set keeps its 360.00 and its hash, byte for byte. Prepared, the freight changes no value. Approved and valued, the stock is 390.00, and the next approved revision names the freight and the 30.00. Every figure of the month's close agrees with nothing asked of Audit |
| The first attempt: a revision made while the freight still waits | It says nothing changed. The retry after the approval is refused until that one is closed, and is then the revision that explains it |
| Late freight where part was sold | 20.00 on ten received with six left is 12.00 of stock and 8.00 of cost of sales |
| An export interrupted | The same command gives the first export again. A stopped build goes on and gives the files it would have given at once. Two builders at once make each part once and one set of files |
| A set that is not whole: a file or a row missing, a figure changed, a manifest cut short or without one of its files | `verifyStockExport` refuses each, from the bytes alone |
| A stored file altered before approval or download | Refused both times, and nobody is given it |
| Recovery: both brakes on | Valuing, posting, new exports and approvals stop with a 409. The disputed set is withdrawn, its hashes stay, and a versioned correction replaces it once the books agree. The month does not close over stock with no value |
| Something edited after an export was opened | Not in it. It is in the next revision |
| НАП: SAF-T stock file, N-18 annex, this export | Separate formats, keys, people and histories. Making one leaves every table of the others as it was, and no code is shared |
| Twenty-eight route files, thirty-one methods, by role | A reader reads. READER and AUDITOR change nothing. A clerk prepares and approves nothing. Each refusal leaves an `AUTHZ_DENIED` row |
| An agent's key, however wide | Changes nothing |
| A role changed or a membership ended | Refused at the next request |
| Another workspace's ids | 404 on every route |
| ERP off, never granted, or a legacy workspace | 404 on every route, signed in or by key |
| Jobs, rules, agent tools, search | None reaches a stock value usecase |
| Legacy routes | The access baseline widens for nobody |
| No second app, foreign module read, accidental grant or video feature | None. The module boundary checks pass and CRM's code is untouched |
| Both pages with every tab and sheet, Bulgarian, 1280 and 360 px, as a controller; valuing in English as the owner | No sideways scroll and no missing text. Two small faults, findings 9 and 10 |

### Size

`scripts/erp-stock-export-scale.ts`, one million items, on a cloud machine with
four cores: 7,000,000 rows in five files, about 713 MB. Writing took 26
seconds, checking again 16, comparing with a second revision 11, the whole run
62, at a peak of 174 MB of memory.

That is the exporter alone. The queries that read the rows, the inserts of the
parts and sending to S3 were not measured, and nobody on the receiving side has
read a set. **No scale is claimed.**

Valuing was measured on 2026-12-25, on generated movements of 20 items, half
receipts and half sales, in a new database:

| Movements | Average cost | Oldest first |
| --- | --- | --- |
| 3,000 | 7 s | 11 s |
| 12,000 | 32 s | 46 s |

Before that day a page grew slower with every page, and one read could run for
minutes. A run reads and checks rows it wrote moments ago, and Postgres still
plans for an almost empty table: it read the whole workspace again for every
row. `storeValuing` now discards the connection's old plans, and the reads and
the batch trigger that meet such rows look each one up by its own id. Keep that
form when changing them; a plain join is faster only once the table has been
analysed.

### Mutation checks

Each rule was broken on purpose, alone, and the named suite failed.

| Broken rule | Caught by |
| --- | --- |
| Half a cent rounds up | unit `stock-costing*` |
| A class's policy goes before the general one | unit `stock-costing*` |
| A customer's return comes back at what it left at | `erp-stock-costing` |
| A file's hash equals the manifest's | unit `stock-export*` |
| The tables add up to one another | unit `stock-export*` |
| Stock with no value holds the close | `erp-stock-close` |
| Goods not billed are read apart from stock | `erp-stock-close` |
| An approval names the content that was read | `erp-stock-export` |
| Stored files are read back before an approval | `erp-stock-export` |
| A lost answer deletes no recorded file | `erp-stock-export` |
| Nobody reverses what stock posted | `erp-stock-costing` |
| The brake stops valuing | `erp-stock-costing-review` |

## Findings

Each has a test that failed before its fix, unless it says otherwise.

1. **Undoing a receipt and then reversing its bill stopped every later run
   (high).** The bill's clearing went back twice and the entry did not balance.
2. **A reversed bill for opening goods used up their place**, so the bill that
   replaced it found nothing to clear.
3. **A class policy approved before a general one never took effect.** The
   later revision number won. The narrower policy now wins from its first day,
   in the run and in the trigger.
4. **The same rule applied a class policy before its first day.** Fixed with 3.
5. **A lost answer to the last step of a build deleted the files of a finished
   export (high).** The build now asks what was recorded before it removes
   anything.
6. **Rejecting an export while its files were written answered with the wrong
   refusal.** It now says the export was closed.
7. **An item renamed during a build can carry both names in one set.** Written
   down as a limit of the format: `sku` identifies an item, a name is a label.
8. **Cells a spreadsheet can still run.** A name with `=` after a semicolon, or
   after a space, passes unchanged, as only a leading sign is guarded. Written
   down as a limit: read the files as comma separated text.
9. **The month check said "do not agree yet" when nothing differed** and only
   records waited. It now says what waits.
10. **A line of links sat out of line** in an item's sheet.

Two lists in older tests did not know the new schema file and routes, and were
corrected.

## Residual risks

1. **No accountant has confirmed the rules.** The questions are in the review
   pack given with this phase.
2. **No receiver has read a set.** Infleqt Audit imports a client's stock lists (issue 6255) and has not been given one.
3. **Production proof not done.** ERP is unreleased there.
4. **Size**: see above. Reading a month's figures over a long history was not
   timed.
5. **A value that is too large waits for ever.** No screen resolves it.
6. **An API key can read stock values and changes none.** It needs the books'
   read scope, or every scope. Every write is a person's.
7. **Stored objects can be left behind** after a crash between storing files
   and recording them.
8. **Goods received without an order** cannot be settled from the page.

## Verdict

**BLOCKED** on what lies outside this change: an accountant's review, a
receiver that reads a set, and production proof. Every check that runs without
them passes.

```bash
npx jest tests/integration/erp-stock-costing-review.test.ts --selectProjects node -i
npx jest tests/integration/erp-stock-costing tests/integration/erp-stock-export \
  tests/integration/erp-stock-close tests/integration/erp-costing-tables --selectProjects node -i
npx jest tests/unit/erp --selectProjects node
npx jest tests/rendered/erp-stock-value-screens.test.tsx tests/rendered/erp-stock-check-screens.test.tsx
node --max-old-space-size=256 --import tsx scripts/erp-stock-export-scale.ts 1000000
```

The screens were read in a development server and not by an E2E spec.
