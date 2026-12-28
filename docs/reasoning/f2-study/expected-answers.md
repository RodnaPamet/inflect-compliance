# F2 study: expected answers

> **Reviewers must not open this file.** It holds every answer. If a reviewer has read it, that person cannot take part.

For the moderator only. The rules R1 to R11 are written out in [cases.md](cases.md).

## Where the answers come from

Each answer was first worked out by hand from the rules. The 20 cases were then built in a local PostgreSQL database and
put through the function that answers for the panel, `getFrameworkEvidenceGaps`, with the clock set to 1 March 2027, 09:00
UTC. All 20 answers agreed: verdict, controls, requirements with W or P, and controls due for review. That was done once,
on 25 December 2026, on the code at `7f38ad188c`, with a script that was not kept. **No person has checked the cases or
the answers.** If the panel's rules change, work the answers out again before using this file.

| Rule | Where the code holds it |
| --- | --- |
| R1 | `isCoverageQualifyingEvidence` in `src/lib/compliance/coverage-evidence.ts` |
| R2 | `qualifiesAtHorizon` in `src/app-layer/services/evidence-gap-projection.ts` |
| R3, R10 | `projectEvidenceGaps` in the same file: only a control that evidence reaches today can lose it |
| R4 | `fallsDueForReview` in the same file |
| R5 | `isApplicable` and `scopedOutOf` in `src/app-layer/usecases/framework/evidence-gaps.ts` |
| R6, R7 | `narrowToFramework` in the same file |
| R8 | The reads in `src/app-layer/repositories/EvidenceGapRepository.ts`: `deprecatedAt` and `validTo` |
| R9, R11 | `assessFramework` and `narrowToFramework` in `src/app-layer/usecases/framework/evidence-gaps.ts` |

## All answers at a glance

"Whole" is W and "partial" is P. The title under each case number below says what the case tests. The reviewer's copy does
not have it, because it would give the answer away. A dash means "none".

| Case | Verdict | Controls with a gap | Requirements | Due for review | Rules |
| --- | --- | --- | --- | --- | --- |
| 1 | N | - | - | - | R3 |
| 2 | G | AC-1 | N-1 W | - | R2, R3, R7 |
| 3 | R | - | - | AC-1 | R4 |
| 4 | N | - | - | - | R3, R5 |
| 5 | G | AC-1 | N-1 W | - | R2, R3, R7 |
| 6 | N | - | - | - | R3, R8, R11 |
| 7 | G | HC-1 | N-1 P | - | R3, R6 |
| 8 | X | - | - | - | R1, R9 |
| 9 | G | AC-1 | N-1 W | - | R2, R3, R4, R7 |
| 10 | G | AC-1 | N-1 P | - | R3, R7 |
| 11 | N | - | - | - | R3 |
| 12 | G | AC-1 | N-1 W | - | R1, R3, R7 |
| 13 | N | - | - | - | R3, R8, R11 |
| 14 | G | AC-1 | N-1 W | - | R2, R3, R7 |
| 15 | N | - | - | - | R3, R10 |
| 16 | N | - | - | - | R3, R6, R11 |
| 17 | G | AC-1, HC-1 | N-1 W | - | R3, R6, R7 |
| 18 | R | - | - | AC-1 | R3, R4 |
| 19 | X | - | - | - | R5, R9, R10 |
| 20 | G | AC-1, HC-1 | N-1 P, N-3 P | AC-2 | R1, R3, R4, R6, R7, R10 |

Evidence gap in 9, due for review only in 2, no evidence gap in 7, not assessed in 2.

## Case by case

**Card** is what the moderator reads out or hands over in the half with the panel. It gives the panel's answer in short
words, made from the function's own answer for that case. It is not a picture of the screen.

### Case 1

*Three controls, all with evidence on file.*

**Answer: N, no evidence gap.** No date falls by 31 March. Every control keeps its evidence. (R3)

**Card.** No evidence gap in the next 30 days.

### Case 2

*Two controls. One file is close to its keep-until date.*

**Answer: G, evidence gap.** E1 is archived on 15 March and is all AC-1 has. No other control is linked to N-1. (R2, R3, R7)

**Card.** 1 control losing the last current evidence, 1 requirement reached. N-1: AC-1, linked. No other linked control keeps evidence. AC-1 has none left from 15 March.

### Case 3

*Two controls. One item has a review date this month.*

**Answer: R, due for review only.** E1 is not archived. It stops counting after its review date, so AC-1 is due for review and is not a gap. (R4)

**Card.** 0 controls losing the last current evidence, 0 requirements reached. Needs re-review: AC-1, from 20 March. Requirements reached: N-1.

### Case 4

*A control that does not apply to this framework.*

**Answer: N, no evidence gap.** AC-1 loses its evidence, but it is marked not applicable here, so it is left out. AC-2 keeps E2. (R3, R5)

**Card.** No evidence gap in the next 30 days.

### Case 5

*One control with two items, both with a keep-until date in March.*

**Answer: G, evidence gap.** One item is still there on 10 March, none from 25 March. (R2, R3, R7)

**Card.** 1 control losing the last current evidence, 1 requirement reached. N-1: AC-1, linked. No other linked control keeps evidence. AC-1 has none left from 25 March.

### Case 6

*A control linked to a requirement that the framework has retired.*

**Answer: N, no evidence gap.** AC-1 loses its evidence, but N-7 is retired and is not listed. AC-1 reaches nothing else in this framework. (R3, R8, R11)

**Card.** No evidence gap in the next 30 days.

### Case 7

*A requirement that no control is linked to. It is reached only through a mapping from another framework.*

**Answer: G, evidence gap.** HC-1 loses its only item and reaches N-1 through the mapping. A mapped requirement is never a whole loss, even when the mapping says equal. (R3, R6)

**Card.** 1 control losing the last current evidence, 1 requirement reached. N-1: HC-1, through a mapping from H-1 (equal). HC-1 has none left from 18 March.

### Case 8

*Two controls. Evidence has been uploaded for both.*

**Answer: X, not assessed.** No item is current: draft, submitted, archived and rejected items do not count. With nothing to lose, the answer is not assessed, never "no gap". (R1, R9)

**Card.** Not assessed. This workspace holds no current, approved evidence.

### Case 9

*One item with both a review date and a keep-until date this month.*

**Answer: G, evidence gap.** The review date comes first, but E1 is also archived by 31 March. An item that is archived is a loss, not a review. (R2, R3, R4, R7)

**Card.** 1 control losing the last current evidence, 1 requirement reached. N-1: AC-1, linked. No other linked control keeps evidence. AC-1 has none left from 10 March.

### Case 10

*One file supports two controls, and both controls are linked to the same requirement.*

**Answer: G, evidence gap.** AC-2 keeps E2. AC-1 has nothing from 14 March. N-1 is listed, but AC-2 still supports it. (R3, R7)

**Card.** 1 control losing the last current evidence, 1 requirement reached. N-1: AC-1, linked. Still supported by 1 other linked control. AC-1 has none left from 14 March.

### Case 11

*One control with two items. One is close to its keep-until date.*

**Answer: N, no evidence gap.** One item left is enough. (R3)

**Card.** No evidence gap in the next 30 days.

### Case 12

*A replacement has been uploaded for a file that is about to be archived.*

**Answer: G, evidence gap.** E2 is submitted, not approved, so it does not count. Nobody is assumed to approve it in time. (R1, R3, R7)

**Card.** 1 control losing the last current evidence, 1 requirement reached. N-1: AC-1, linked. No other linked control keeps evidence. AC-1 has none left from 18 March.

### Case 13

*A mapping from another framework that has ended.*

**Answer: N, no evidence gap.** HC-1 loses its evidence, but the mapping ended on 1 February, so it reaches nothing in this framework. (R3, R8, R11)

**Card.** No evidence gap in the next 30 days.

### Case 14

*Two controls whose keep-until dates are one day apart.*

**Answer: G, evidence gap.** A keep-until date means the start of that day. E1 is past it at 09:00 on 31 March. E2 is not. (R2, R3, R7)

**Card.** 1 control losing the last current evidence, 1 requirement reached. N-1: AC-1, linked. No other linked control keeps evidence. AC-1 has none left from 31 March.

### Case 15

*A control with nothing on file, beside one that has evidence.*

**Answer: N, no evidence gap.** AC-1 has no evidence today, so it has none to lose. Missing evidence is real work, but it is not what this panel lists. The readiness report shows it. (R3, R10)

**Card.** No evidence gap in the next 30 days.

### Case 16

*A requirement with a linked control, also reached through a mapping.*

**Answer: N, no evidence gap.** AC-1 is linked to N-1 and keeps its evidence, so N-1 is not listed as reached through the mapping. HC-1 reaches nothing else here. (R3, R6, R11)

**Card.** No evidence gap in the next 30 days.

### Case 17

*A requirement with a linked control, also reached through a mapping. Both controls have evidence with a keep-until date in March.*

**Answer: G, evidence gap.** AC-1 is linked and loses its last item, and no other linked control keeps any. HC-1 is listed beside it, through the mapping. (R3, R6, R7)

**Card.** 2 controls losing the last current evidence, 1 requirement reached. N-1: HC-1, through a mapping from H-1 (intersect); AC-1, linked. No other linked control keeps evidence. HC-1 has none left from 8 March. AC-1 has none left from 22 March.

### Case 18

*One control with two items: one has a keep-until date, the other a review date.*

**Answer: R, due for review only.** E1 goes. E2 is not archived, so AC-1 does not lose everything. It rests on an item due for review. (R3, R4)

**Card.** 0 controls losing the last current evidence, 0 requirements reached. Needs re-review: AC-1, from 20 March. Requirements reached: N-1.

### Case 19

*The only control with evidence is marked not applicable everywhere.*

**Answer: X, not assessed.** AC-1 is left out. No other control linked to this framework holds current evidence, so there is nothing to assess here. (R5, R9, R10)

**Card.** Not assessed. No applicable control linked to this framework holds current, approved evidence.

### Case 20

*A larger one: five controls, two linked to the same requirement, one reached through a mapping.*

**Answer: G, evidence gap.** AC-1 loses its only item. N-1 is not a whole loss, because AC-2 is linked to it and rests on an item due for review. AC-3 keeps E4. AC-4 has no current evidence today. HC-1 reaches N-3 through the mapping. (R1, R3, R4, R6, R7, R10)

**Card.** 2 controls losing the last current evidence, 2 requirements reached. N-1: AC-1, linked. 1 other linked control rests on evidence due for review. N-3: HC-1, through a mapping from H-1 (superset). AC-1 has none left from 8 March. HC-1 has none left from 22 March. Needs re-review: AC-2, from 19 March. Requirements reached: N-1.
