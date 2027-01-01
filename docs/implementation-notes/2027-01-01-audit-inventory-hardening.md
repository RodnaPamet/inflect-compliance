# 2027-01-01 — The inventory work holds by hand-worked examples and at a million items (Infleqt Audit 7H)

**Commit:** see the pull request for 7H (#6261).

## Design

7H asks four things of Phase 7. Most were already true, proved suite by suite as each
procedure was built; 7H adds what no suite held, and measures what nothing had measured.

| Asked | Already held | Added |
| --- | --- | --- |
| Every calculation against hand-worked examples | the design's worked examples in each procedure's unit and integration suites, and plain reference walks (`tests/helpers/inventory-*-reference.ts`) set against the SQL | a surplus through the movements (140 counted, 135 at the list's day, +15 worth +30), beside a shortage in the figures; the same through the database, with the projection it gives |
| A missing column makes a procedure unavailable with a reason, never a zero | readiness and each refusal, in separate suites on different data | `audit-inventory-unavailable.test.ts`: on the same data, the page's reason and the procedure's refusal are one code, for the column left out and for it blank on every row; and the warning that a blank movement type cannot tell an adjustment from a sale, in the ageing and the comparison |
| The sample is reproducible | a value draw drawn again by hand from the raw file | a random draw from its seed, and a count of version 1 from its one start, each drawn again by hand from the raw file |
| The pages hold at a million items | the register, the draw, the count results and the valuation, each measured once by hand, with no script kept | `tests/inventory-volume/volume.test.ts`, `npm run test:inventory-volume`: every page and calculation timed, repeatable |

### The defect the measurement found

At 100,000 items and 200,000 movements, a slow-moving calculation from the movements took
120 s: 20 times the data of the 5,000-item run took 250 times as long. At a million it would
have passed the 180 s statement limit and been refused by name, `CALCULATION_TOO_LONG`.

The calculation was not the slow part. `movementFacts`, the read that decides the warnings
before it, took 119 s of the 120. It runs before `prepare`, so with the planner's ordinary
settings. Its CTEs are materialized, the planner takes each for one row, and it chose nested
loops: every movement line scanned the whole list (7,825 × 99,900 in one part, 809 × 50,757
in another). The read now runs with nested loops and merge joins off, as the calculation
after it does, and puts them back after. 1.6 s for the whole act at 100,000 items.

## Measured

PostgreSQL 16, 4 CPUs shared with other work, `work_mem` 64 MB for a calculation. Each act
through its usecase as a member of the firm under row security, from the call to the answer.
A stock list at 31.12.2025 in five places and twenty groups, every thousandth item with
nothing on hand, and two movements of each item from 1 January 2025 to 31 January 2026, three
lines to a document.

| Act, 1,000,000 items and 2,000,000 movements | Time |
| --- | --- |
| Importing the stock list, with its summaries | 133 s |
| Importing the movements, with its summaries (`PARTIAL`: 2,000,000 item-months, so no table of months) | 267 s |
| What the data is enough for | 31 ms |
| The register: a page by code, by value, the beginning of a code, one group by value | 10 to 17 ms |
| The register: items with nothing on hand | 55 ms |
| The register: the counts of each look and group | 582 ms |
| The register: one item | 18 ms |
| A valuation over every item, from the list's own arithmetic | 6.2 s |
| A slow-moving calculation over every item and movement | 15.2 s (about 12 s of it the one statement) |
| A count drawn at random, 200 items | 3.3 s |
| The results of that count, with every number entered | 34 ms |
| The count brought back to the list's day through the movements | 277 ms |
| A cut-off test, 7 days each side (about 75,000 lines in the window) | 436 ms |
| The cut-off test: a page of documents, the next page, one document by number | 90 to 119 ms |
| A finding raised from 20 items of the register | 48 ms |
| What was raised in the audit | 13 ms |
| A page of any calculation's results | 12 to 24 ms |

At 100,000 items every act took under 1 s but the slow-moving calculation (1.6 s) and the
imports (12 and 25 s). A calculation may take 180 s when it reads more than 200,000 rows
(`LARGE_CALCULATION_TIMEOUT_MS`); the largest here takes a tenth of that. The valuation against
a price list and purchases was measured in 7c (`2026-12-29-audit-inventory-valuation.md`,
65 to 73 s) and is not repeated.

## Files

| File | Role |
| --- | --- |
| `src/app-layer/repositories/AuditInventoryReadRepository.ts` | `movementFacts` with nested loops and merge joins off |
| `tests/inventory-volume/volume.test.ts` | The measurement, run by hand (`JEST_INVENTORY_VOLUME=1`) |
| `tests/integration/audit-inventory-unavailable.test.ts` | The page and the procedure, one code on the same data |
| `tests/integration/audit-inventory-draw-repeated.test.ts` | A random draw and a count of version 1 drawn again from the raw file |
| `tests/unit/audit-inventory/count-comparison.test.ts`, `tests/integration/audit-inventory-comparison.test.ts` | A surplus worked by hand |
| `tests/integration/audit-inventory-ageing.test.ts` | The blank movement type warned of |
| `jest.config.js`, `package.json`, `tests/guardrails/coverage-gate-population.test.ts` | The opt-in, as the stress suite's |

## Decisions

- **A test run by hand, not a script.** The measurement needs the test world and the real
  loader, which a script outside `tests/` cannot import. It follows the stress suite: left out
  of the `node` project unless `JEST_INVENTORY_VOLUME=1`, and named in the coverage guardrail's
  list of what is not Jest's, with why.
- **Not in CI.** It takes many minutes and judges time on a shared machine, so a failure would
  say as much about the runner as about the code. It fails only on a page over 2 s or a
  calculation refused, and the figures are read by a person.
- **Times, not plans.** The PM module's perf run also reads each plan. Here the one defect was
  found by time, and its plan read from `auto_explain`; a plan check is worth adding when a
  second such defect appears.
- **Pointed at, not repeated.** Where a suite already held a worked example, 7H adds none. A
  second draw is refused without a reason by the draw suite; 7H does not repeat that either.
