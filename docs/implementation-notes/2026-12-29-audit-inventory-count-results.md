# 2026-12-29: The results of a stock count (Infleqt Audit 7b-2)

**Issue:** #6256, the second of two pull requests (decision 198). The first is
`2026-12-28-audit-inventory-count-day.md`.

## Design

```
audit-inventory-count-results ─ read, decide, conclude, review ─┐
audit-inventory-count-evidence ─ attach, take off ──────────────┼─▶ AuditInventoryJudgementRepository
audit-inventory-count-export ─── the Excel file ────────────────┘   the only writer of three tables
        │
        └─ services/audit-inventory-count-results.readResults ─▶ lib/audit-inventory/results.ts (pure)
```

**Nothing that is worked out is stored.** The differences, the projection and the upper
limit are made of the lines and entries each time they are read. A person adds a
decision, a conclusion or a review, and each is a new record; triggers refuse a change
for every role and let through the re-wrap of a key rotation. Evidence is attached and
taken off again, and is an ordinary Evidence record under its own keys.

**One sign:** a correction to the books. Minus is a shortage, or books that are too high.

**A decision** speaks of one difference. It stands while the difference is still that
number, so a later count or a corrected day puts it out of date by itself, and no job or
flag has to notice.

**A conclusion** carries `standsOn`, a SHA-256 over the ids of every line, entry, record
of a place and decision, and the version of the rules. Records are never changed, so
their ids say what there was. The page sends the one it read; anything added since
refuses the conclusion (`RESULTS_CHANGED`). The digest is read before the results it goes
with, so what is added between the two refuses too. Signing takes the audit's row alone,
and counting shares it: a number is under a conclusion or after it.

**A review** names the conclusion it read, comes from another person with
`audits.manage`, and is refused for a conclusion that is out of date. A CHECK holds the
two people apart.

## The upper limit

By value only. The step of the draw times the factor for no errors; for each error "too
high" in a drawn line, largest share first, the step times the growth of the factor times
the share; and the errors of what was taken for certain. `factors.ts` has the Poisson
factors for up to 100 errors, made by `scripts/audit-inventory-factors.ts` and held by a
test that adds the chances up from the other end.

## The page

`counts/[countId]/results/` is one tab, read from `GET …/results`. An act answers with the
whole view, so what is on the screen is what the server had when it answered.

- **What the person looks at is what is sent.** A decision sends the difference the form
  was opened on, a conclusion the digest of the results on the screen, a review the number
  of the conclusion that was read. A refusal that says the page is old reads it again and
  keeps what was typed.
- **The register and an item** say what the counts that stand found, by `judgeStoredLines`,
  the same rules on a few lines of several counts. A page of the register is fifty items,
  so it reads at most fifty items' lines.
- **Cents on the page, every decimal in the file.** What is worked out has up to six.
- **A file too large for one request** has a purpose of its own (`INVENTORY_COUNT_EVIDENCE`)
  and is attached in the transaction that records it. The rules of attaching are asked
  when it starts and again when it is saved.
- **One primary button:** to count, while a line has no answer; after that to conclude, or
  to review. A page whose work is done has none.

## Files

| File | Role |
| --- | --- |
| `src/lib/audit-inventory/results.ts` | One line, the whole, and the verdict, in whole millionths |
| `src/lib/audit-inventory/result-groups.ts` | The lines that ask for something, the largest difference first |
| `src/app/t/[tenantSlug]/(app)/audits/inventory/counts/[countId]/results/` | The tab: the figures, the lines, one line beside them, the conclusion, the evidence |
| `src/lib/audit-inventory/factors.ts` | The factors, generated |
| `src/lib/audit-inventory/draw-recipe.ts` | Moved from the page: the Excel file gives the same steps |
| `src/app-layer/services/audit-inventory-sign-off.ts` | The digest, and which conclusion and review count |
| `src/app-layer/services/audit-inventory-hold.ts` | Holds a count, shared or alone; from the first part |
| `src/app-layer/services/audit-inventory-count-summary.ts` | What a list says of a count, its conclusion with it |
| `src/lib/edition/party-names.ts` | The names of the client and the firm for a document |
| `tests/helpers/inventory-results-reference.ts` | The same rules in fractions, for 600 random counts |

## Measured

A count of 1,000 lines with two numbers each, the most a count holds: the results 0.2 s
and 1.3 MB before compression, a decision or a conclusion 0.25 s with its answer, the
Excel file 0.7 s and 250 KB. PostgreSQL 16, 4 CPUs shared with other work.

## Decisions

- **A route of its own, `GET …/results`.** The design listed none. The count page's own
  answer has no entries, and most visits do not need them.
- **The verdict looks at each direction.** The design compares "the projected error alone"
  with the misstatement. A shortage of 40,000 and a surplus of 40,000 are 0 together, and
  that is no reason to accept either.
- **What was never drawn from is in the upper limit whole.** When the largest items used
  up the number of lines asked for, nobody looked at the rest. Without its value the
  sentence "enough" would be false.
- **A line that could not be counted takes no decision.** It is a whole error until it is
  checked another way, which is an entry. A decision would be a way to explain away goods
  nobody saw.
- **Items without a comparison hold the projection back, by name.** Leaving one out would
  give a figure that says something about a sample nobody drew.
- **A conclusion can be given on an unfinished count.** Nothing is blocked (4.6); the audit
  row says how many lines had no answer.
- **Evidence is no part of what a conclusion stands on.** A signed sheet scanned a week
  later changes no number.
- **Attaching needs no key of its own.** The same evidence on the same thing is one record
  by a unique index that treats "the whole count" as a value.
- **A file attached to a count can be downloaded by a reader of files that belong to
  something** (`linkedHolder`), as one linked to an evidence request can. The Auditor role
  is such a reader, and it is the role that does the count.
- **The counting page learned nothing new.** It can be opened on one line (`?find=`), by the
  code or the name that is on its card anyway.
- **The sentence is about the figures after decisions.** The figures before stand beside
  them. A sentence for each would be two answers to one question.
- **"Not reviewed" is said plainly, with who can do it.** A firm of one person reads that it
  stays so and stops nothing.
- **Only the columns of a count are there.** `source` names what a row is about; the runs
  (7c) and the cut-off tests (7e) add their own columns and widen the named CHECKs.
- **The printed sheet had no name of the audit firm** for anybody who is not a member of
  its organization, because row security hides an organization from the rest. Both
  documents now read the two names with the owning client, and nothing else.
