# 2027-01-02 — The minimum insurable income by activity and group

**Commit:** see the pull request that adds this note.

## Design

An employer's payroll profile has always carried one floor for each
occupational group, typed by a person from the budget act. The amounts are now
in `src/lib/erp/payroll/insurance-floors.ts`: annex 1's 86 rows for
January to July 2026, August to December 2026 and 2027, and the КИД-2025 codes
of each row. The form shows the amount beside each group and fills them in when
asked; what is stored stays what a person entered.

## Decisions

- **The row is the annex's own number, not a division.** The checker's column
  `C123` is that number, the one declaration 1 asks for in field 12.3. Codes
  come from the published 2027 table, and the checker's 2026 row names are the
  same rows.
- **A code can have several rows** (35.40, 52, 86.10, 93.12, 08.11). Where they
  differ the form shows a range and leaves that group to the person, and a
  typed floor is held to the lowest.
- **`FLOOR_BELOW_PUBLISHED` stops a proposal for any month, and a calculation
  from 2027 only.** 2026's rule sets, hashes and results do not move.
- **The offered amount is never under the minimum wage**, which most amounts of
  January to July 2026 were.
- **Not covered:** employers the minimum does not apply to (budget enterprises,
  managers of a condominium) have no way to say so, and the half rate of
  enterprises of people with disabilities is not held. Enter the published
  amount or keep them out of the run until that is built.
- No accountant has reviewed the 2027 table, which is from a secondary source.
