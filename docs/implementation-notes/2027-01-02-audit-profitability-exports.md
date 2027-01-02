# 2027-01-02 — A margin's Excel file and profitability report (Infleqt Audit 8e)

**Commit:** see the pull request for #6266.

## Design

Both files read one margin through `readMarginBook` (`usecases/audit-inventory-margin-export.ts`):
the run page's view, the files with their fingerprints, and the rows of each list, read in parts
as at the last decision read first, so a decision made meanwhile is left out of every part.

- **The Excel file** (`exportMarginRun`, the existing `runs/:id/export`, which now sends a margin
  to it). `marginSheets` is pure: Summary, Periods, Groups, Group periods, Products, Product
  periods, one sheet per exception found, Decisions, Conclusions. Nothing is a formula.
- **The PDF** (`printMarginRun`, `runs/:id/report`). `marginReportContent` is pure and builds
  sections of pairs, sentences, figures and tables; `lib/pdf/sectioned-report.ts` draws them with
  the shared kit (cover, section titles, tables, header and footer) and adds nothing. It reads the
  first 25 listed products and the first 20 of each exception, and says so where a list has more.

Each figure is said as the page says it: amounts to the cent in the reader's locale, a margin
only where the run stored one, its rate `marginPercent`'s to one decimal or the page's sentence
for why there is none. Each file is audited `INVENTORY_EXPORTED` (`MARGIN_WORKBOOK`,
`MARGIN_REPORT`).

## Files

| File | Role |
| --- | --- |
| `usecases/audit-inventory-margin-export.ts` | the one reader, the sheets, the Excel file |
| `usecases/audit-inventory-margin-print.ts` | what the PDF says, and the PDF |
| `lib/pdf/sectioned-report.ts` | draws a report of sections with the shared kit |
| `runs/[runId]/report/route.ts` | the PDF, `audits.fieldwork` |
| `profitability/[runId]/MarginExport.tsx` | the two buttons on the run page |

## Decisions

- **A report of its own, not a section** (owner decision): there is no audit report PDF to add a
  section to.
- **The PDF shows the first of each list, the Excel file all of it.** A margin lists up to
  10,000 products; a report is read, a spreadsheet worked in.
- **The drawing is generic.** The kit had only its compliance report's shape; a report of
  sections keeps the margin's words and figures in code a test reads without a PDF.
