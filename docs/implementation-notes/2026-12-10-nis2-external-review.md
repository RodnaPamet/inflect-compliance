# 2026-12-10 — External NIS2 assessment: the assessor's review and the score

Step 3 of epic #6286 (issue #6289). Step 2b drafted a verdict for each of the
116 gap questions from a client's evidence. This step lets an administrator
confirm or override each draft, scores the assessment from what stands, and
lists external assessments in the gap-assessment history.

## Design

```
PUT …/external/:id/evaluation/items/:questionId/review     (admin.manage)
  reviewNis2ExternalVerdict
    admin · note sanitised · OVERRIDE needs a note
    → assessment in this tenant (404)
    → the latest run is not live (EVALUATION_IN_PROGRESS)
    → the latest FINISHED run (COMPLETED or PARTIAL) holds the question
    → ACCEPT: finalVerdict = the draft (NOT_ASSESSED cannot be accepted)
      OVERRIDE: finalVerdict ≠ the draft, note required
    → one item row updated, audit row NIS2_EXTERNAL_VERDICT_REVIEWED

GET …/external/:id/evaluation
  run          the latest run, any status (progress, a live run's state)
  items        the latest FINISHED run's items, each with its review
  readiness    score + gaps + confirmed/answered, from scoreExternalItems

GET …/audits/nis2-gap
  history      the workspace's own assessments (unchanged)
  external     one row per external assessment with a finished run
```

The score reuses `scoreNis2Assessment` with the owner's mapping (decision of
2026-12-10): MET → YES, PARTIAL → PARTIALLY, NOT_MET and NO_EVIDENCE → NO,
NOT_ASSESSED unscored. A verdict's effective value is the assessor's
`finalVerdict` when reviewed, the draft otherwise. The score reads
"provisional" until every scored question is confirmed.

## Files

| File | Role |
| --- | --- |
| `prisma/migrations/20261210220000_nis2_external_evaluation_review/` | Five review columns on the item, four CHECKs |
| `src/app-layer/usecases/nis2-external-review.ts` | The review write, the score, the history rows |
| `src/app-layer/usecases/nis2-external-evaluation.ts` | The view reads the latest finished run and adds reviews + readiness |
| `src/app/api/…/evaluation/items/[questionId]/review/route.ts` | PUT, a literal `requirePermission('admin.manage')` |
| `src/app/api/…/audits/nis2-gap/route.ts` | GET adds `external` |
| `ExternalEvaluationPanel.tsx` | Filters, score strip, review form, re-evaluate confirmation |
| `Nis2GapLifecycleClient.tsx` | History table merges external rows, labelled External |

## Decisions

- **The review is stored on the draft's own row, held whole by CHECKs.**
  Decision, final verdict, reviewer and time are null together; ACCEPTED
  equals the draft; OVERRIDDEN differs from it and carries a note. A
  second table would have needed its own join for every read of a verdict,
  and a review belongs to exactly one drafted verdict.
- **A failed newer run does not hide the reviewed one.** The view reads its
  items from the latest COMPLETED or PARTIAL run, and still reports the
  latest run of any status so its progress or failure shows. When the two
  differ the panel says the verdicts come from an earlier run.
- **No review while a run is live.** The run's items are being written; a
  review taken then would land on a run about to be superseded.
- **Re-evaluating asks first when reviews exist.** A new run drafts afresh
  and its verdicts start unreviewed; the earlier run's reviews stay on its
  rows, but they are no longer the ones the page shows.
- **"No evidence" scores as Not met** (owner decision). An absent document
  is a gap the client must close, not a question to skip.
- **External assessments are in the history table only.** The trend, the
  headline score and "latest" still come from the workspace's own
  assessments (owner decision): a client's evidence is not this
  workspace's posture.
- **`reviewedById` has no foreign key**, as `startedById` has none: the row
  is a record of who decided, and must survive that person's erasure as an
  id.
- **The note is encrypted** (`reviewNote` in the manifest) and sanitised; it
  is never put in the audit row.
