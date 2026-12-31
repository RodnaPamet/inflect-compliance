# Search

What the module's search finds, how it stays fast and private over encrypted texts, and what the search by meaning adds. The rules are owner decisions 124 to 126, 245, 250, 340, 347, 452 and 477, recorded in [ADR 0008](adr/0008-search-over-encrypted-fields.md), and this repository's decisions 813 and 841.

## What is searched

| Searched | How |
|---|---|
| A work item's or a page's title, a project's name | a part of it, or its stemmed words |
| A work item's key | exact, in any case: the current prefix, a retired one, a key left by a move, or one an import kept from its source |
| A project's key prefix | exact, in any case |
| A description, a page's text, a canvas's texts, a comment on either | their stemmed words, phrases in quotes, `or` and `-word` |
| The name of a listed file | its stemmed words, joined words set apart |

Never searched: intake requests, templates, page versions, evidence of a check result, a checklist record's PDF, and any personal data.

## The configuration (decisions 125, 126 and 841)

Every full-text match goes through `pm.pm_bg_en`: PostgreSQL's English configuration, with Cyrillic words stemmed by bgOffice's Bulgarian dictionary, so `задача` finds `задачата` and `run test` finds `running tests`.

- **The dictionary** is in `deploy/postgres/tsearch_data/`, pinned by `deploy/postgres/dictionary.json` and held by `tests/guards/postgres-dictionary-pinned.test.ts`. Its licence is in the root [NOTICE](../../NOTICE).
- **Fail closed.** The migration stops on a database server without the dictionary. While a live workspace holds the module, startup in production and `/api/readyz` ask the same fixtures (`src/lib/modules/pm/contract/search-configuration.ts`). Nothing falls back to another configuration.

## Stored words of encrypted texts (decision 124)

Titles, project names and page titles are plain text already. Descriptions, page texts, comments and file names are encrypted, and **the stems of their words, with their places, are stored in plain text** beside them: `SearchVector` (items and their comments), `PageSearchVector` (pages and their comments) and `AttachmentSearchVector` (file names). The exact text, punctuation and stop words stay encrypted. `docs/encryption-data-protection.md` lists them.

- **One seam each.** A repository of its own is the only code that touches each table, and it writes in the transaction that writes the text. Three guards (`tests/guards/pm-*search-vector-write-seam.test.ts`) fail a writer of a text that forgets it.
- **Mentions** are taken out before the words are made, so no person's id is a word. At most 100,000 characters of a text are indexed.
- **Deletes.** A cleared text and a deleted comment drop their row; a deleted item or page keeps its rows for a restore and no search returns them; the purge takes them.
- **The nightly rebuild** (`pm-search-index-rebuild`) writes what is missing or of an older `SEARCH_VECTOR_REVISION`. A module administrator can ask for all of it (`POST /pm/search-index/rebuild`, `pm_admin.manage`; no button).

## The search functions (decision 245)

Under row-level security a text condition cannot use an index, so each search read is a `SECURITY DEFINER` function in the schema `pm`: `search_work_item_titles`, `search_work_item_title_words`, `search_work_item_title_substring`, `search_project_names`, `search_item_contents`, `search_page_titles`, `search_page_contents`, `search_attachment_names` and `search_page_attachment_names`. Each one

- is owned by `app_search_definer`, a role that cannot log in and may read only the columns it needs;
- takes the workspace from the transaction's own setting, never as an argument, and asks whether the workspace holds the module;
- leaves out deleted records, archived projects and what the reader may not see, before it counts or ranks;
- answers ids and ranks, never a text. The rows shown are then read under row-level security.

`tests/guards/pm-search-definer-functions.test.ts` pins each body, and `tests/integration/pm-search-definer.test.ts` holds the same against the database.

**The bound (decision 250).** Of the texts that match, the 2,000 most recently written are ranked. `contentMatchesBounded` says when there were more, and the pages say it in words. Titles and keys are never bounded.

## Routes and pages

| Route | Key |
|---|---|
| `GET /pm/search` (`q`, `limit`: 5 of each kind unless asked, at most 25) | `pm_projects.view`; items need `pm_work_items.view`, else none are counted |
| `GET /pm/search/pages` | `pm_pages.view` |
| `GET /pm/search/files`, `GET /pm/search/page-files` | as the two above; empty while files are closed |
| `GET /pm/search/related`, `GET /pm/work-items/:id/related` | the search by meaning, below |
| `GET /pm/work-items?q=` | the list's filter, `pm_work_items.view` |

- **Ranking**: a typed key first, then titles, then texts. The five best text hits carry a snippet of 120 characters, decrypted for the reader and never kept.
- **The search page** `/pm/search` keeps its query in the address. **The command palette** asks through the module's search provider (`src/lib/search/module-search.ts`), so the Platform knows no word of the module's.
- The query is never logged and is always a bind parameter.

## Pages

A page is found by its title, its text and its comments. The collaboration server writes the text's words in the transaction that stores the text, and only when the text changed; a canvas's words are its shapes' texts. An archived project's pages can be read and are not searched. The move dialog's search uses the same title function.

## Search by meaning

Closed unless `PM_KNOWLEDGE` is open ([docs/deployment.md](../deployment.md), "The PM module's texts in the knowledge store"). It uses the Platform's knowledge store and embedding service; the module names its sources (`src/app-layer/usecases/pm/knowledge-sources.ts`): item descriptions, item comments, page texts and page comments.

- **Where a person sees it**: a group of its own under the results of the search page, and at the end of an item's Links tab. Closed, slow or failing, it adds nothing and the word search stands.
- **What is shown** is cut from the record as it reads now, never from the store, and only where the reader may read the record now.
- **The floor** `MIN_SIMILARITY` (`src/lib/pm/search/related.ts`) says where near stops being near: 0.77, read with the real model on 27 December 2026. A person may ask 30 times a minute.
- **Every passage is read**, without an index, because an index lost texts that resemble no others ([docs/knowledge-store.md](../knowledge-store.md), "Whose a chunk is"). It takes some 300 ms at 100,000 passages, and is given up after 1.5 seconds.
- **Keeping it true**: the repositories mark a changed text (`knowledge-marks.ts`), `pm-knowledge-index` embeds what is due, and `pm-knowledge-upkeep` fills what is missing each night.
- **The agents' tool** `pm_find_related` is offered only when a committed evaluation of this search passes the Platform's floors ([docs/ai-architecture/ragas.md](../ai-architecture/ragas.md)).

The tests are `tests/integration/pm-search.test.ts`, `pm-search-vectors.test.ts`, `pm-page-search.test.ts`, `pm-attachment-search.test.ts` and `pm-knowledge-jobs.test.ts`.
