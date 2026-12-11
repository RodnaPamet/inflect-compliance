# 2026-12-11 — External NIS2 assessment: the spreadsheet and the opt-in tasks

Step 4 of epic #6286 (issue #6290). Steps 2 and 3 draft and confirm a verdict
for each of the 116 gap questions from a client's evidence. This step produces
the deliverable: a spreadsheet that states the level of compliance, names the
gaps and proposes remediation steps. An administrator may also track a gap as
a task in this workspace.

## Design

```
GET  …/external/:id/export                               (audits.view)
  exportNis2ExternalAssessment(ctx, id, reportWording(exporterLocale(req)))
    → getNis2ExternalEvaluation (read access, the latest FINISHED run)
    → no finished run or no items: 409 NO_FINISHED_EVALUATION
    → four sheets, writeXlsx, audit NIS2_EXTERNAL_ASSESSMENT_EXPORTED

POST …/external/:id/evaluation/items/:questionId/task     (admin.manage)
  createNis2ExternalGapTask
    admin · the question has a verdict in the finished run (404)
    → the verdict is confirmed (VERDICT_NOT_CONFIRMED)
    → its final verdict is a gap: PARTIAL, NOT_MET, NO_EVIDENCE (NOT_A_GAP)
    → a task already made for it: returned, nothing made (200)
    → createTask (CONTROL_GAP, source AUDIT, severity = criticality,
      priority and due date from the gap's priority tier), marker
      { source: NIS2_EXTERNAL_GAP, assessmentId, questionId } in metadataJson
    → audit NIS2_EXTERNAL_GAP_TASK_CREATED (201)
```

The sheets:

| Sheet | Rows |
| --- | --- |
| Summary | score, provisional or final, scored and confirmed counts, gaps, gaps with fine exposure, files read; then the score per domain |
| Assessment | one per question: domain, id, requirement, legal basis, criticality, final verdict, status (AI draft / confirmed / overridden), the draft's verdict where an override changed it, rationale, gap, assessor note, sources |
| Gaps & remediation | the gaps ranked by `prioritizedExternalGaps`, with tier, fine exposure and numbered remediation steps |
| Evidence index | every file: read status and reason, passages, the questions citing it, the citation count |

## Files

| File | Role |
| --- | --- |
| `src/lib/xlsx/write-xlsx.ts` | A minimal OOXML writer on jszip: several sheets, frozen bold header, widths, wrap; inline strings only |
| `src/app-layer/usecases/nis2-external-export.ts` | The workbook and the opt-in task |
| `src/app-layer/usecases/nis2-external-review.ts` | `prioritizedExternalGaps`: the self-assessment's ranking over the final verdicts |
| `src/app-layer/usecases/nis2-external-evaluation.ts` | Each item carries `gapTask`, read by its marker |
| `…/external/[assessmentId]/export/route.ts` | The download |
| `…/evaluation/items/[questionId]/task/route.ts` | The task |
| `ExternalEvaluationPanel.tsx` | "Download spreadsheet"; the task section in the question's sheet |
| `messages/*.json` | `workspaceText.reports.nis2External` (the spreadsheet, en/bg), panel strings |

## Decisions

- **Spreadsheet by default, tasks as opt-in** (owner decision, 2026-12-11).
  The remediation steps reach the client in the spreadsheet. A task is made
  only when an administrator asks, one per gap, and no Risk or Control is ever
  created from an external assessment: those registers describe this
  workspace, and an external assessment describes a client.
- **Source only, no quotes** (owner decision, 2026-12-11). A row names file,
  page and section; the evidence index lists the files. The quote the citation
  check verified stays on screen and never goes into the spreadsheet, so the
  client's own text does not leave with it.
- **A task only for a confirmed gap.** A task is work somebody will do; an AI
  draft is not yet a finding. The panel says so instead of offering the button.
- **A hand-written writer, not a dependency.** jszip is already a dependency
  and the workbook needs three styles. Every text cell is an inline string, so
  a value starting with `=` stays text and nothing is prefixed the way the CSV
  writers must.
- **No migration.** The task is found by its marker in `metadataJson`, which is
  not encrypted, so the database filters on `assessmentId`. Two clicks at once
  can make two tasks; the view then links the older, and the self-assessment's
  remediation flow has the same shape.
- **The export follows the exporter's language** (`exporterLocale`), as every
  report does. Question text is English or German in the bank, so Bulgarian
  falls back to English through `localized`, then the content dictionary.
- **An unfinished or empty run is refused**, not exported: a spreadsheet of
  nothing would read as a clean bill.
