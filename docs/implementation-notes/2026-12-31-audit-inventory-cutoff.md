# 2026-12-31: A cut-off test (Infleqt Audit 7e, part 2)

**Issue:** #6259. The second of 7e's two pull requests (owner decision, 2026-12-30). The
first, a count on another day, is #6996.

## Design

```
audit-inventory-cutoff ─────────── list, read, make, set aside, check, conclude, review
   ├─ AuditInventoryCutoffSql (reads the client's data, SELECT only)
   ├─ AuditInventoryCutoffRepository (the one writer of the two tables)
   ├─ AuditInventoryJudgementRepository (the sign-offs, source CUTOFF)
   └─ lib/audit-inventory/cutoff.ts (the rules, pure)
```

**What is in the window is fixed when the test is made.** `AuditInventoryCutoffTest`
keeps the file it read (and its content hash), the period end, the window, and per way
and side the documents, their value and how many have no value. So "5 of 40 checked"
still reads the same after the client's rows are removed, and everybody works on the
same window. The window is 7 days each side by default, up to 31, or as far as a
count's day, up to 62 (owner decision, 2026-12-30).

**A document is a number, a way and a booking day.** The import has no supplier, so two
suppliers' documents under one number on one day are one document here; the page says
so, and "These are several documents" lets the auditor type only the part on the wrong
side. Lines with no number are counted and named, never put into a document.

**A check is added, never changed.** `AuditInventoryCutoffCheck` holds what the auditor
read off the paper (the day the goods moved, or that the paper was not produced) beside
what the file booked. The server reads `lineCount` and `bookedValue` from the file in the
same transaction; the request never carries them. A second check of a document is the
next ordinal, and the last one counts. The unique index is NULLS NOT DISTINCT, because a
document nobody booked has no booking day.

**The correction is worked out on every read.** `judgeCheck` and `cutoffFiguresOf` give,
per currency, the net and gross correction to the stock at the period end: plus when the
stock was too low (a receipt booked after the goods came, an issue booked before they
left), minus when too high. An error of no known value is counted apart, never as a zero.
Nothing of it is stored.

**From the paper to the file.** "Add a document" looks for a number in the file first
(`cutoffDocumentsOfNumberSql`, at most 20 bookings). One that is there is checked where it
was booked (`DOCUMENT_IN_FILE` otherwise). One that is not is `NOT_BOOKED`, with the
amount the auditor types.

**What the count noted.** When the test names a count, the last receipt and issue noted
at its places are looked up in the file and shown as booked on a day or not in it.
Missing numbers are listed only for a way whose numbers are mostly whole and in one run,
as a question.

**Conclusion and review** use the sign-off table with a new source, `CUTOFF`, and a
`cutoffTestId` column: the migration widens the source CHECK and adds the shape CHECK, as
7c's did. A conclusion stands on the digest of the test and all its checks; one more check
makes it out of date.

## Decisions

- **Two tables of its own, not the run's.** A run's results are written once when it is
  made; a cut-off test is filled document by document over days, by several people.
- **The test outlives the rows.** Its figures are read from the test and its checks only;
  the documents list, the paper search and the last documents say the rows were removed.
- **The documents table opens a document on one click.** Selection is off on it: there is
  nothing to do with several documents at once.
- **The page never says a cut-off is right.** It counts errors and adds them up; whether
  they matter is the auditor's (decision 201).
