# 2026-11-29 — Error messages in the reader's language

**Commits:** the `claude/i18n-error-messages` branch (#5996).

## Design

Owner decisions of 2026-11-29: use an error dictionary rather than change each
throw site, and translate for people only.

The server raises errors with English sentences at about two thousand places:
the factories and classes in `src/lib/errors/types.ts`. The UI shows the
message in toasts and banners (`apiErrorMessage`).

- **The population is extracted, not hand-kept.** `scripts/error-i18n/sources.ts`
  walks the TypeScript of every file git tracks under `src/` and collects the
  first argument of each factory or class call (`AppError` itself included),
  the message `refusePm` takes fifth, and what an error class of its own hands
  to `super`. A choice of two sentences is collected as both.
  - A fixed sentence is collected as itself. A template literal becomes a
    pattern, with each `${…}` written `{0}`, `{1}`, ….
  - A message held in a variable is not collected, and the runtime returns it
    as it is.
  - The messages the error envelope writes itself (`Invalid request payload`, …)
    are added explicitly.
- **The dictionary** is `src/data/error-i18n/bg.json`, source to translation,
  kept sorted.
- **The runtime** is `translateErrorMessage` (`src/lib/error-i18n/translate.ts`),
  called by `withApiErrorHandling` as it builds the error response. The language
  is the `inflect_locale` cookie the pages read. An exact match is looked up
  first, then the patterns, the most specific (the most fixed text) first.
  Values are put back by number, so a translation may reorder them.
- **Codes are kept.** A message written `CODE: sentence`, or with a chain of
  codes in upper or lower snake case (`harness_report_refused: REPLAY: …`),
  keeps its codes as written, and only the sentence is translated. A message
  that is only a code (`INVALID_SARIF`) is never translated, because screens
  compare against it. The rule is `translatablePart` in
  `src/lib/error-i18n/message-parts.ts`, shared by the extractor and the runtime.
- **People only.** A caller with no cookie (an API-key integration, an agent at
  `/api/mcp` or `/api/a2a`, a SCIM client) receives English, as before. The
  machine-only paths (`MACHINE_ONLY_PREFIXES`) are outside the population. The
  log line keeps the English for everyone.

## Files

| File | Role |
|---|---|
| `scripts/error-i18n/sources.ts` | The population; run it to list sentences with no translation. |
| `src/lib/error-i18n/message-parts.ts` | Which part of a message is a sentence; placeholders. |
| `src/lib/error-i18n/translate.ts` | The runtime translator. |
| `src/lib/errors/api.ts` | Translates the response's message by the reader's cookie. |
| `src/data/error-i18n/bg.json` | The Bulgarian dictionary, 1,140 sentences. One file per area since; see the end. |
| `src/lib/api-response.ts`, `src/lib/observability/context.ts` | A route's own error body, worded by the request context's language. |

## Decisions

- **Complete, and held complete.** Every collected sentence has a translation.
  `tests/unit/error-i18n/coverage.test.ts` pins the untranslated count at 0,
  refuses stale entries and placeholder mismatches, and requires sorted keys.
  So a new error sentence arrives with its Bulgarian, or CI says which one is
  missing.
- **No change at the throw sites.** Changing each of them to a catalogue key
  would be the cleanest end state, but it touches about two thousand call
  sites. The dictionary gets the same result at the one place every error
  passes through.
- **English values stay values.** Where a pattern's value is an English word (a
  model name, a status code), the translation frames it as a label
  ("Записът (Risk) не е намерен") instead of reading it as a Bulgarian word.
- **A refusal a route answers itself is translated too** (follow-up branch
  `claude/i18n-error-bodies`). About 45 routes build the error body
  themselves (`jsonResponse({ error: '…' }, { status: 400 })`), some with extra
  fields a screen reads (`success`, `retryAfterMs`). Converting them to throws
  would change the response shapes. Instead, `withApiErrorHandling` puts the
  reader's language on the request context (`RequestContextData.locale`), and
  `jsonResponse` translates a string `error` on a 4xx or 5xx response. Every
  other field and the shape stay as written. The extractor collects those
  sentences too, and the webhooks, the staging seed and the evals switch join
  the machine-only paths. Codes (`nda_required`, `access_denied`) are never
  translated, so the public pages that compare them are unaffected.
- **The prefilter that found the files had a hole**: `\bError\(` never matches
  `new ValidationError(`, so a file that raised errors only through classes was
  skipped. That is fixed, and the nine sentences it hid are translated.
- Zod's own issue messages stay English; forms word those by field
  (`validationIssueFields`).

## Since then: one file per area (#6712)

The one sorted file met itself: 154 commits changed it in the second half of
December 2026, and where two pull requests of two areas (PM and ERP, say) touched
it, 7% of the pairs wrote at the same line and conflicted. A pull request that
conflicts stands in the merge queue without a notice.

- The dictionary is `src/data/error-i18n/bg/`: `audit.json`, `crm.json`,
  `erp.json`, `pm.json`, and `platform.json` for everything else.
- A sentence stands in the file of the area that raises it (`scripts/error-i18n/areas.ts`
  tells the area from the path). One that several areas raise may stand in any of
  theirs or in `platform.json`, so raising a sentence that is already translated
  moves nothing.
- `npx tsx scripts/error-i18n/sources.ts` names the missing sentences under the file
  each belongs in. With `--place` it first moves every translation into its file and
  sorts, so a branch from before the split puts its lines into any file and runs that.
- Two pull requests of one area can still meet, and so can `platform.json`.
