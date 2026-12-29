# 2026-12-29: A new random start in each step of a draw by value (Infleqt Audit 7b)

**Issue:** #6220. **Decision:** 203.

## The problem

Version 1 of the draw by value had one random start S and took S, S + J, S + 2J and so on.
In a list that repeats with the same value as the step J, for example the same four items
for each shop, every hit falls on the same item of the four. The sample is then all of one
kind, and the upper limit, which counts on hits that do not depend on each other, promises
more than it holds: in the example of the tests, books too high by exactly the tolerable
misstatement pass with no error found in three draws of four, where 5% is what 95% allows.
A warning on the page asked a person to notice such a list.

## Version 2

The interval J, the units taken for certain and the rounds stay as they were. What is left
is cut, in the order of the file, into steps of J: step k from kJ (not in it) to (k + 1)J.
Each step has one hit, at kJ + s(k):

    s(k) = SHA-256(seed, LF, k) read as one whole number, modulo the cents in J, plus 1 cent

The seed is 32 characters of hex from the server's secure source, kept with the count and
shown and printed; k is written in decimal and counted from 0; the text is UTF-8. A hit
draws the first unit whose running total reaches it. A hit past the end draws nothing.

This is the cell method of monetary-unit sampling. Checked against what is known of it:

- **The remainder is even enough.** All 256 bits are used. The largest J the database can
  hold has fewer than 2^80 cents, so no cent is likelier than another by more than one
  part in 2^170.
- **The expected number of hits on a unit is its value divided by J**, wherever it stands,
  also in the last step, which is shorter than J: a hit there that lies past the end is
  what keeps the rate the same. So the projection, J times the share of the error for each
  hit, is unbiased.
- **"The chance of an item is in proportion to its value" is not exact any more.** An item
  across the border of two steps can be hit twice, so the chance of being drawn at all is a
  little below its value divided by J. The page now says that every cent of value had the
  same chance, which is exact.
- **Two hits are two sample units.** One line to count, and in the projection and the upper
  limit it stands for both steps: in the limit it is two errors of the same share. A unit
  is worth less than J, so it touches two steps at most.
- **The Poisson factors hold for every order of the list.** Hits in different steps do not
  depend on each other. For no error found, the chance is the product of (1 - e/J) over the
  steps, never above exp(-E/J), whatever part e of the error E lies in which step.

## Files

| File | What |
| --- | --- |
| `prisma/migrations/20270328100000_audit_inventory_random_starts` | `secondHitAt` on a line; what a count of each version keeps |
| `AuditInventoryReadRepository.drawByValue` | One statement for both: from a seed, or from the start of a version 1 count |
| `lib/audit-inventory/draw-recipe.ts` | The steps that repeat a draw, by the version of the count |
| `lib/audit-inventory/results.ts` | A drawn line has 1 or 2 hits |
| `tests/helpers/inventory-draw-reference.ts` | Both versions again, plainly, for the SQL to be held to |

## Decisions

- **No choice is offered.** New counts by value are version 2. A stored count keeps
  `methodVersion` 1, its start, its recipe, its warning and its figures.
- **`startAt` is kept in both**: in version 2 it is the hit in step 0. Everything that asks
  "was anything left to chance" goes on asking it, the recipe names it as a check of the
  first step, and a container of the release before reads a version 2 count without
  breaking. Until it is replaced, that container gives a line drawn twice the weight of one
  step and shows the recipe of version 1.
- **The double hit is a column**, not worked out from the seed when it is read: the figures
  of a count must not need the draw to be made again.
- **The limit of 1,000 counts lines**, as before, since a line is what somebody counts. The
  number in `SAMPLE_TOO_LARGE` is the exact number of lines. The estimate before the draw
  counts steps, which is never fewer.
- **The version of the results' rules is not raised.** The figures of every count that
  exists stay the same to the last digit, and raising it would mark every conclusion as
  given under other rules.
- **One statement, two hash joins.** A running total says in which step a unit begins and in
  which it ends; the hits of those two steps are looked up by number. No loop over steps.
- **The draws at random and without a list stay version 1.**

## Measured

One million items, one statement, seconds, on the machine the tests run on (the limit is 30):

| Draw | Before | Version 2 |
| --- | --- | --- |
| Step 20,000,000 | 10.0 to 11.7 | 9.7 to 10.5 |
| 500 lines asked for | 10.5 to 13.0 | 9.9 to 13.4 |
| Step 500,000, 18,000 lines | 8.2 to 9.0 | 10.0 to 10.1 |
| Step 100,000, 90,000 lines | 8.1 to 8.9 | 10.5 to 11.2 |
