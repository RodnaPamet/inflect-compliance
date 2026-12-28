# Pages

A workspace's and a project's written pages: the tree, the editor, what a page may name, comments, versions, search and export. The rules are owner decisions 338 to 374, 446 and 457, recorded in [ADR 0015](adr/0015-documents-and-collaboration.md). How several people edit one page at once is in [collaboration.md](collaboration.md), files and images in [files.md](files.md), canvases in [canvas.md](canvas.md).

"Page" is the word ([ADR 0006](adr/0006-vocabulary.md)): never Doc, Document, Wiki, Note or Article. A workspace's own pages are "Workspace pages"; a project's are its "Pages".

## Two kinds of tree, one table (decision 341)

`prisma/schema/pm-pages.prisma`. A page is in a project's tree (`projectId` set) or the workspace's (none), under a parent in the same tree, ordered by hand among its siblings, nested at most ten levels.

- **`Page`** holds a plaintext title (1 to 200 characters), its place, a `version` for renames, and its soft delete. The deferred trigger `page_same_scope` holds that a page's parent is in its own tree, whatever wrote it.
- **`PageContent`** is the page's body, one row a page: the Yjs state (`yjsState`) and its two projections, `contentJson` and `plainText`, all encrypted, with the schema revision and the size. Only the collaboration server writes it.

**One lock.** Every create, move, reorder, delete and restore waits its workspace's turn, takes the workspace's page-tree lock, then the rows in id order (`src/app-layer/usecases/pm/page-tree-lock.ts`). The rules are the pure `src/app-layer/domain/pm/page-tree.ts`: a move under the page itself is 409 `PAGE_WOULD_CYCLE`, past ten levels 409 `PAGE_TOO_DEEP`. Deleted pages count, so a restore never breaks either.

## Who may (decisions 339 and 342)

The `pm_pages` domain: `view`, `create`, `edit` (rename, move, reorder, the body, versions), `comment` and `delete` (delete, restore, the Deleted list). Owners, Admins and Members hold all, Viewers `view`, a Guest nothing. A page is readable exactly when its tree is: a project's page when the project is visible and live, a workspace page by everyone with `pm_pages.view`. A page the caller cannot read is a 404. An archived project's pages are read-only (409 `PROJECT_ARCHIVED`); there is no archive of a page. The pages read what they offer from the server (`src/app-layer/policies/pm/page.ts`).

## Create, move, delete, restore

- **Create** puts a page in a tree, optionally under a parent and at a place; an empty title is "Untitled".
- **Rename** names the version read (`If-Match`; 409 `VERSION_CONFLICT`).
- **Move** takes the whole subtree, deleted pages included, to another parent or another tree in one transaction. A page keeps its address (`/pm/pages/<id>`), so a move breaks no link. Open editors on the moved pages check their access again. A move that changes who sees the pages, because a project at one end is [private](work-items.md#private-projects), is refused once with who loses them, and goes through with `confirmWhoSees`.
- **Delete** takes the page and its live subtree as one group (a subtree past 2,000 pages is refused), through the undo toast. **Restore** works only through the group's root (409 `DELETED_WITH_PARENT`) and under a live parent (409 `PARENT_DELETED`).
- **Nightly**: `pm-page-purge` removes groups deleted more than 30 days ago, and `pm-page-sortkey-rebalance` rewrites a sibling group whose sort keys grew long.

## Routes

| Route | Key |
|---|---|
| `GET`, `POST /pm/pages` | `pm_pages.view`, `pm_pages.create` |
| `GET`, `PATCH`, `DELETE /pm/pages/:pageId` | `pm_pages.view`, `.edit`, `.delete` |
| `POST /pm/pages/:pageId/move`, `POST /pm/pages/:pageId/restore` | `pm_pages.edit`, `pm_pages.delete` |
| `GET /pm/pages/deleted`, `GET /pm/pages/search` | `pm_pages.delete`, `pm_pages.view` |
| `GET /pm/pages/:pageId/content` | `pm_pages.view`: the stored text, for a browser that cannot reach the collaboration server |
| `GET /pm/pages/refs`, `GET /pm/work-items/refs` | what a page's references read as now, at most 100 ids |
| `GET`, `PUT`, `DELETE /pm/pages/:pageId/watch` | `pm_pages.view` |
| `GET`, `POST /pm/pages/:pageId/comments`; `PATCH`, `DELETE /pm/pages/:pageId/comments/:commentId`; `PUT /pm/pages/:pageId/comments/:commentId/resolution` | read `pm_pages.view`, write `pm_pages.comment` |
| `GET`, `POST /pm/pages/:pageId/versions`; `GET /pm/pages/:pageId/versions/:versionId`; `POST /pm/pages/:pageId/versions/:versionId/restore` | read `pm_pages.view`, write `pm_pages.edit` |
| `GET /pm/pages/:pageId/export` | `pm_pages.view` |

## The schema (decisions 345 and 351)

`src/lib/pm/pages/schema.ts` is the one list of what a page may hold; the editor and the server both build from it.

- **Blocks**: paragraphs, headings 1 to 3, bullet and numbered lists, quote, a plain code block, divider, table, toggle, callout (information, success, warning, danger), a table of contents computed from the headings each time it is drawn, and an image, which stores its attachment's id and nothing else.
- **Marks**: bold, italic, strike, inline code and link. A link keeps only `http`, `https`, `mailto` and `tel` addresses and paths of this origin.
- **References**: a person mention, a work-item chip, a work-item embed and a page link, each storing an id and nothing else. Their plain text is empty, so no name or title reaches `plainText`.
- **`PAGE_SCHEMA_REVISION`** is raised with any change of the node set; [collaboration.md](collaboration.md), "The store path", says what it protects.

`src/lib/pm/pages/projection.ts` builds the projections on the server: what the schema does not know is dropped and counted, and a document the schema refuses keeps the projections stored before it.

## The editor

`src/components/pm/pages/editor/`. Yjs, the provider and Tiptap load with an opened page only.

- `/` lists the blocks, and "Work item" (an embed), "Mention work item", "Link to page" and "Mention person"; `@` lists the people. The toolbar holds the marks, headings, lists, table, toggle, callout, image and link.
- A person undoes their own changes only. Other people's carets are named.
- A reader, an archived project and a narrowed role see the page read-only and are told. After a lost connection the person writes on, and the changes are sent when it returns. A document that never reached the server is never offered for writing: the page is shown as last stored until the server answers.
- "Create work item" from a line or a selection, and a typed key that turns into a chip, which decisions 352, 353 and 446 describe, are not built here.

## What a page names

- **Read each time under the reader's visibility**: a chip shows an item's current key, title and state, a page link the page's current title. What the reader may not see reads "No access", alike for a missing, a deleted and an invisible one (`src/components/pm/pages/editor/references.tsx`).
- **"Mentioned in pages"** (decision 353): each store replaces the page's `PageItemMention` rows; the item's Links tab lists the pages the reader may read (`GET /pm/work-items/:id/pages`). Nobody is notified when an item is named.
- **A page linked from an item** is a `WorkItemLink` of type `PAGE`; no title is stored.
- **A person mention** (decision 354) is recorded as the write of whoever typed it, for people who may read the page (`src/app-layer/usecases/pm/page-mention.ts`). A person is drawn as a chip only once the page has recorded the mention. The mentioned watch the page and hear of it ([notifications.md](notifications.md)).
- **Watching** (decision 364): the creator, a commenter and the mentioned watch; anyone who may read the page watches or stops from its header.

## Comments (decisions 355, 356 and 364)

A page's comment is a `PmComment` whose parent is the page, with item text as its body ([work-items.md](work-items.md), "Rich text"), encrypted.

- **An anchor** is two Yjs relative positions, on a root comment only, never the anchored text. The quote is read from the live document; one that no longer stands says that the text was removed. An open conversation's text is highlighted by a decoration, never a mark, so commenting changes nothing in the document.
- **Replies** are one level deep, at most 200 a conversation. Anyone who may comment resolves and reopens a root. The author edits; the author or a module administrator deletes, a root with its replies (audited `COMMENT_MODERATED` when it is an administrator's).
- **What follows**: the mentioned hear at once, the page's other watchers in the bell and the daily digest.
- The panel stands under the page's text (`src/components/pm/pages/comments/`). A link with `?comment=<id>` opens its conversation.

## Versions (decisions 348 to 350)

A version is the page's validated content at one moment (`PageVersion`, encrypted).

- **When one is made** (`src/app-layer/domain/pm/page-version.ts`): after a pause of ten minutes, what the last session left is recorded when the next one starts; while a session goes on, one each hour; "Save version" records the live content with an optional name; a restore first records what the page holds. Identical content makes no automatic version.
- **One writer**: the store path, in the store's own transaction (`tests/guards/pm-page-version-write-seam.test.ts`). The trigger `page_version_write_once` refuses every change but the key rotations' re-wrap, and every delete but an automatic version's.
- **A restore is a new change** to the live document, seen by every open editor; no history is rewritten. Without the collaboration server, saving and restoring answer 503 and change nothing.
- **Retention**: `pm-page-version-compaction` keeps every automatic version for 7 days, the last of each day to 90, then the last of each week, at most 500 a page. Saved and before-restore versions stay as long as the page.
- **The Versions page** (`/pm/pages/<id>/versions`) is open to every reader: the list with "Current" at its head, each version drawn as a stored page is, and a line compare of two versions' Markdown. "Restore this version" goes through the undo toast. The list is not live.

## Search

Pages are found by title, by their text and by their comments ([search.md](search.md), "Pages"). The store path writes the text's index in its own transaction, the comment usecases a comment's. An archived project's pages are readable and not searched.

## Export and print (decision 365)

- **"Download Markdown"** (`GET /pm/pages/:pageId/export?format=md`) writes the title and the stored text (`src/lib/pm/pages/markdown.ts`), references resolved under the reader's visibility, links absolute. The file's name keeps ASCII letters only, so a title in another alphabet downloads as `page.md`.
- **"Print"** (`/pm/pages/<id>/print`) draws the stored text for the browser's own dialog, every toggle open, in the light theme. No PDF of a page is made on the server.
- Each is recorded as `PAGE_EXPORTED` with its format, never the title or the text.

The tests are `tests/integration/pm-pages.test.ts`, `pm-page-collaboration.test.ts`, `pm-page-mentions.test.ts`, `pm-page-comments.test.ts`, `pm-page-versions-collab.test.ts` and `pm-page-search.test.ts`, the `page-` files in `tests/unit/pm/`, and the `pm-page` files in `tests/rendered/`.
