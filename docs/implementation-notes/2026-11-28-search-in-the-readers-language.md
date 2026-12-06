# 2026-11-28 — Search in the reader's language

**Commits:** the `claude/i18n-search` branch (#5996).

## Design

Catalogue rows hold the English a workspace installed. A Bulgarian reader
sees the translation, so that is what they type into a search, and an
`ILIKE` against the stored English never matches it.

Each search now also asks the dictionary which English sources have a
translation containing the query (`catalogueTranslationsMatching` in
`src/lib/content-i18n/dictionary.ts`). It adds `field IN (<those sources>)` to
the search's `OR` (`translatedSearchConditions`).

- **Covered:**
  - the controls, risks, tasks and policies list searches (their repositories);
  - the command palette's unified search, which also covers test plans and
    frameworks.
- **Edited rows:** a row a person edited no longer equals its source, so it
  is found by what it says, as before.
- **Ranking:** the palette ranks a hit against the translation it matched.
  So „изходен код“ scores a control the same way "source code" does, instead
  of sinking below every English title match.

## Files

| File | Role |
|---|---|
| `src/lib/content-i18n/dictionary.ts` | The reverse lookup, its limits and the Prisma condition builder. |
| `src/app-layer/repositories/{Control,Risk,Task,Policy}Repository.ts` | The list searches add the translated sources. |
| `src/app-layer/usecases/search.ts` | The palette search adds them per type and ranks matched hits by the translation. |

## Decisions

- **Only a query with a non-ASCII character is looked up.**
  - Every translation is in Cyrillic today, and an ASCII query is already
    matched against the English.
  - Scanning the dictionary for one would only add sources containing the same
    word, and would cost every English search a scan.
  - **Revisit when a locale written in Latin script is added.**
- **No reader locale is needed.** The lookup matches translations in every
  locale, so a list route needs no locale plumbing. An English reader who
  types Cyrillic gets the rows whose Bulgarian matches, which is what they
  typed.
- **At most 200 sources go into one `IN`, shortest translations first.**
  - A two-letter Cyrillic query matches thousands of entries.
  - The cap keeps the statement bounded.
  - Taking the shortest first keeps names and titles, which are what a result
    list shows.
- **Only translations up to 500 characters are indexed.** That covers about
  nine entries in ten and 57% of the text: names, titles, categories,
  objectives and steps. The long guidance texts would double the index's
  memory in every process, for matches nobody scans a result list for.
- **Client-side filters needed nothing new.** The pickers and catalogue
  browsers that filter in the browser already match `tc(text)` (step 3).
