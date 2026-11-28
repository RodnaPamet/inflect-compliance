# 2026-11-28 — Report PDFs draw with a Unicode font

**Commits:** the `claude/i18n-pdf-font` branch (#5996).

## Design

Every report PDF used PDFKit's built-in Helvetica. A built-in font carries only
the WinAnsi code page, so any Cyrillic printed as garbage. A Bulgarian policy a
workspace wrote itself came out unreadable in its own PDF export, and no report
could be offered in Bulgarian.

- **The font.** `createPdfDocument` registers Noto Sans Regular and Bold
  (`FONT.regular`, `FONT.bold`), read once per process from `src/data/fonts` at
  `process.cwd()`. It selects the regular face before anything is drawn.
- **The callers.** Every shared layout helper, and the process-map report, name
  `FONT.*` instead of `'Helvetica'` / `'Helvetica-Bold'`.
- **Embedding.** PDFKit embeds a subset: only the glyphs a document uses.

This is the first step of the owner decision of 2026-11-28: exports follow the
exporter's language. With it, Bulgarian text prints. The reports' own labels
and the catalogue text in them follow.

## Files

| File | Role |
|---|---|
| `src/data/fonts/NotoSans-{Regular,Bold}.ttf`, `OFL.txt` | The fonts, unmodified, with their licence. |
| `src/lib/pdf/pdfKitFactory.ts` | Registers and selects them; `FONT`. |
| `src/lib/pdf/{layout,sections,table,policyLayout}.ts`, `src/app-layer/reports/pdf/processMap.ts` | Use `FONT.*`. |
| `Dockerfile` | Copies `src/data/fonts` into the runtime image. |
| `NOTICE` | Names the redistributed font and its licence. |

## Decisions

- **Noto Sans, OFL 1.1.** It covers Latin, Greek and Cyrillic in one face, so
  a mixed document (an English control code beside a Bulgarian name) needs no
  fallback. The OFL allows embedding in generated documents.
- **Read from disk, not imported.** The image already copies data that is read
  at `process.cwd()`. The image guard
  (`catalogue-reaches-production.test.ts`) follows such reads, so a font
  directory missing from the image fails CI.
- **Metrics change slightly.** Noto Sans is a little wider than Helvetica, so
  long cells wrap a little sooner. The table helpers measure with the current
  font, so nothing overflows.
