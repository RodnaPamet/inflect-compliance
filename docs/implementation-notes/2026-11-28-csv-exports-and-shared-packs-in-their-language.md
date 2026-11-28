# 2026-11-28 — CSV exports and shared audit packs in their reader's language

**Commits:** the `claude/i18n-csv-exports` branch (#5996).

## Design

This is the last part of the owner decision of 2026-11-28: an export follows
the exporter's language, and a shared audit pack link follows its workspace's
default language.

- **A CSV is a data file first.** Its column names and coded values (a status,
  `Yes` / `No`, a section banner) are a contract with whatever reads it: a
  spreadsheet formula, an import, a script. They stay English. The catalogue
  text in its cells is written in the exporter's language, read from the same
  cookie the pages read (`exporterLocale`). That covers:
  - the SoA's requirement titles, sections and mapped control names;
  - the test evidence bundle's control and test plan names;
  - the org portfolio's control, risk and evidence titles.

  Text a person wrote is not catalogue text and is written as it is.
- **A non-English CSV starts with a UTF-8 BOM** (`csvForLocale`). Without one,
  Excel on Windows opens the file in the system code page and the Cyrillic reads
  as mojibake. An English CSV keeps its exact bytes, because a parser that does
  not expect a BOM can carry it into the first header.
- **A shared audit pack link is shown in its workspace's default language.**
  Its reader is outside the workspace, so the product knows no language of
  theirs.
  - The page is now a server component (`page.tsx`). It reads the share's
    language (`getShareLinkLocale`). When that language differs from the
    browser's, it wraps the client page (`SharedPackClient.tsx`) in a provider
    carrying that catalogue: only the namespaces the page reads
    (`SHARED_PACK_MESSAGE_PATHS`), about 12 KB, never the whole catalogue a
    second time.
  - The pack's snapshots are frozen evidence and are served as frozen. The API
    adds `translations` beside them: source → translation for the catalogue
    titles, names and descriptions in the snapshots. The page shows the
    translation.

## Files

| File | Role |
|---|---|
| `src/lib/csv/format-csv.ts` | `UTF8_BOM`, `csvForLocale`. |
| `src/app/api/t/[tenantSlug]/reports/soa/export.csv/route.ts` | Catalogue names in the exporter's language. |
| `src/app/api/t/[tenantSlug]/tests/export/route.ts`, `src/app-layer/usecases/test-hardening.ts` | The bundle takes `locale`. |
| `src/app/api/org/[orgSlug]/portfolio/export/route.ts` | Catalogue titles in the exporter's language. |
| `src/app-layer/usecases/audit-readiness/sharing.ts` | `getShareLinkLocale`; `getPackByShareToken` adds `locale` and `translations`. |
| `src/lib/i18n/workspace-text.ts` | `workspaceMessages`: the named parts of a catalogue. |
| `src/app/audit/shared/[token]/{page.tsx,SharedPackClient.tsx,shared-pack-messages.ts}` | The server page, the client page it wraps, the namespaces it reads. |

## Decisions

- **The namespace list is checked against the import graph.**
  `tests/unit/shared-audit-pack-language.test.ts` walks every module the client
  page reaches (`reachFrom`) and fails on a `useTranslations` namespace the list
  does not cover. A nested provider replaces its parent's messages, so a missing
  namespace would show message keys in place of text. The test found three on
  its first run: the skeleton's, and the two the reliance block reads through
  its procedure names.
- **An unreadable language is never a refused link.** The share's language is
  read inside a `try`, and failing reads as English with a warning. The share
  itself is still checked only by the API.
- **No BOM in English, and no translated headers.** Both would change files
  that existing consumers parse today. The risk report's CSV made the same call
  in the previous change.
- **The vendor exports are unchanged.** They carry vendor names, notes and
  document titles, which people write, and no catalogue text.
