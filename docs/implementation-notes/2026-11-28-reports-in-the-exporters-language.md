# 2026-11-28 — Reports in the exporter's language

**Commits:** the `claude/i18n-pdf-labels` branch (#5996).

## Design

Owner decision of 2026-11-28: an export follows the EXPORTER's language. A
download is read by the person who asked for it, as a page is. Where nobody
asked (a scheduled report, a campaign's closeout evidence), the workspace's
default language applies, as for an email.

- **A report names its language.** `ReportMeta.wording` is required: a
  translator over `workspaceText.reports` plus the locale, built with
  `reportWording(locale)` (`src/lib/pdf/wording.ts`). The shared layout prints
  every label from it: cover, metadata page, header date, footer, page numbers
  and watermark.
- **The Reports page's three PDFs** (risk register, gap analysis, audit
  readiness) take a `locale`. The generate route reads it from the same cookie
  the pages read (`exporterLocale`).
- **Catalogue text** a report quotes is passed through the content dictionary
  (`reportText`): a framework's name, a requirement's title or section, a
  control's or risk's name. Text a person wrote prints as written.
- **Dates** come from `dateFormattersFor(locale)`, the formatters the pages use.
- **The other PDFs** (policy, process map, access review evidence, scheduled
  risk report) pass English wording explicitly for now. Their own labels are
  not yet in the catalogue, and an English body under a Bulgarian cover would
  read worse than either. They follow in the next change.

## Files

| File | Role |
|---|---|
| `src/lib/pdf/wording.ts` | `reportWording`, `exporterLocale`, `reportText`, `reportDates`. |
| `src/lib/pdf/types.ts`, `layout.ts` | `ReportMeta.wording`; the layout's labels. |
| `src/app-layer/reports/pdf/{riskRegister,gapAnalysis,auditReadiness}.ts`, `report-labels.ts` | Worded from the catalogue. |
| `src/app-layer/usecases/report.ts` | The risk register also returns the treatment code, whether anybody owns the risk, and each control's code and name, unworded. |
| `src/app/api/t/[tenantSlug]/reports/pdf/generate/route.ts` | Passes the exporter's language. |
| `messages/{en,bg}.json` | `workspaceText.reports`. |

## Decisions

- **Required, not defaulted.** A report built without a language would
  silently be English. Making `wording` required means every generator, and
  every test that builds one, says which language it means.
- **The usecase returns facts, the report words them.** The risk register's
  rows used to carry English labels ("Mitigate", "Untreated", "Unassigned").
  The PDF now words the decision code itself. The English fields stay, because
  an owner-decided integration test pins them.
- **The ISO-vocabulary guard follows the prose.** The gap analysis test used to
  scan the generator's string literals for "Annex A" / "SoA". The sentences now
  live in the catalogue, so it reads the keys the generator prints, in both
  languages, with the Bulgarian ISO terms added to the forbidden list.
- **The `next-intl` mock renders ICU plurals.** This is the same change as the
  emails branch, so the two branches merge cleanly.
