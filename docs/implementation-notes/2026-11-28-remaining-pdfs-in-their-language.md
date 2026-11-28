# 2026-11-28 — The remaining PDFs in their reader's language

**Commits:** the `claude/i18n-pdf-rest` branch (#5996).

## Design

This completes the report PDFs after the risk register, gap analysis and audit
readiness. They follow the owner decision of 2026-11-28 by who reads them.

| Export | Language | Why |
|---|---|---|
| Policy PDF (`/policies/:id/export`) | the exporter's | a download, read by whoever asked for it |
| Process map PDF (`/processes/:id/export-pdf`) | the exporter's | same |
| Access review evidence (generated at close) | the workspace's default | stored as evidence, read later by whoever audits the campaign |
| Scheduled / on-demand risk report (PDF, PPTX, CSV) | the workspace's default | stored and downloaded later by others |

`workspaceReportWording(db, tenantId)` is the report twin of the email loader.
A language that cannot be read falls back to English and is logged.

## Files

| File | Role |
|---|---|
| `src/lib/pdf/policyLayout.ts`, `src/app-layer/reports/pdf/policyDocument.ts` | Cover, classification, provenance, table of contents, empty-section text; a template-installed title or category reads in the language. |
| `src/app-layer/reports/pdf/processMap.ts` | The subtitle. |
| `src/app-layer/reports/pdf/accessReview.ts` | Every label and the coverage statements. |
| `src/app-layer/reports/risk-report-render.ts` | PDF and PPTX labels, the bad-year register, catalogue titles and categories. |
| `src/lib/pdf/wording.ts` | `workspaceReportWording`; `exporterLocale` tolerates a request without cookies. |
| The two export routes and three usecases | Pass the language. |

## Decisions

- **A CSV keeps its English labels and headers.** It is a data contract its
  consumers parse; the RQ3-4 guard says so for the risk report's header. Only
  the catalogue text in its cells (a risk's title and category) follows the
  report's language.
- **Decision and outcome codes stay codes** in the access review evidence
  (CONFIRM, REVOKE, MODIFY, EXECUTED). They are the evidence's vocabulary, and
  the reminder email names them the same way.
- **The policy's own text is printed as adopted.** Only a title, category or
  unnamed-section heading the product supplies is worded (owner decision 1 of
  #5996).
- **The bad-year register has one formatter path.** English keeps
  `formatTailAwareAle`, which several surfaces share; another language words
  the same two numbers through the catalogue (`tailAle`).
