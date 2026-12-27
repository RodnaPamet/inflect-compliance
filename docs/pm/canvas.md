# Canvas

A page that is drawn instead of written: shapes, stickies, connectors, work items and images on one surface that several people edit at once. The rules are owner decisions 375 to 397, 457, 505 and 522, recorded in [ADR 0016](adr/0016-canvas.md). How the live editing works is in [collaboration.md](collaboration.md). An electrical design is a canvas of its own kind and has its own guide, [electrical.md](electrical.md).

## A canvas is a kind of page (decisions 376 and 377)

`Page.kind` is `TEXT` or `CANVAS`, chosen when the page is made and never changed (the trigger `page_kind_immutable`). The tree, who may read, moving, deleting, restoring, watching and comments are a page's ([pages.md](pages.md)). A comment stands on the canvas as a whole, never on a shape (400 `ANCHOR_NOT_TEXT`).

## The editor

tldraw 3.15.6, exactly, the version the process canvas uses ([docs/processes-canvas.md](../processes-canvas.md)). `src/components/pm/canvas/CanvasEditor.tsx` is the module's one door to it (`tests/guards/pm-canvas-editor-single-seam.test.ts`), loaded only when a canvas is opened.

- **The licence**: tldraw's watermark is shown as tldraw shows it, no licence key is passed, and nothing of the product's is drawn over the canvas. The version is a ceiling, not only a pin ([docs/dependency-risk-review.md](../dependency-risk-review.md)).
- **What it asks of other hosts**: fonts, icons and message files are served from `public/vendor/tldraw/`. tldraw's own licence check still asks `cdn.tldraw.com` for one image in production; [docs/sub-processors.md](../sub-processors.md) records it. Bookmarks, embeds, videos and pasted addresses fetch nothing.
- **Read-only** for a reader, on a small screen (a preview), while reconnecting, and when a newer version of the app saved the canvas. Each is said.
- **Its words can always be read**: tldraw's keyboard path between shapes, "Download Markdown" and "Print" for every reader, and the text as last stored when the editor or the server cannot be reached.

## The schema (decisions 387 to 389, 401 and 505)

`src/lib/pm/canvas/schema.ts` is the module's own allowlist over the records tldraw writes, with no tldraw code in it, so the collaboration server and the worker hold none.

- **Shapes**: text, sticky, drawn shape, frame, connector, freehand, line, image and work item; an electrical design's own shapes instead of stickies. Text is paragraphs, lists three deep and links that pass the pages' rule.
- **Caps** (decision 389): 2,000 shapes, 4,000 connector ends, 500 work item shapes and 2,000 characters a shape. Past a cap nothing more is stored, and the editors are told which one and by how much.
- **The revision** (`CANVAS_SCHEMA_REVISION`) is raised with each change of what a canvas may hold. The collaboration server carries an older canvas over when it loads it (`src/lib/pm/canvas/schema-upgrade.ts`); a tab of an older version opens it read-only.
- **What is stored**: the Yjs state and the validated records, both encrypted, and the shapes' words in reading order as the page's text, which is what search, the Markdown and the print view read. A record that the schema refuses is left out and counted.

**Presence** (decision 390) holds who, whether idle, a pointer and at most 40 selected shapes. Nothing a person types is in it.

## Work items on a canvas (decisions 392 to 394)

- **A work item shape** holds an item's id and a size, nothing else. Its card reads the item as this reader may see it now; a missing, a deleted and an invisible one read "No access" alike.
- **"Add work item"** places existing ones; a pasted key or address becomes a shape too.
- **"Create work items"** turns selected stickies, texts and drawn shapes into items (`POST /pm/pages/:pageId/canvas/work-items`; `pm_work_items.create`, and `pm_pages.edit`), up to 100 in one transaction, all or none.
- **"Make it a dependency"** turns a connector between two items into a relation, after asking.
- An item lists the pages and canvases that hold it.

## Images (decision 457)

"Image" in the toolbar, or a dropped or pasted file. The browser uploads it as an `EMBEDDED` file of the page and puts it on the canvas only once it is checked and its preview copy exists ([files.md](files.md)). The asset names `islestone-file:<attachment id>` and nothing else, never an address. A record that names any other file is dropped when the canvas is stored.

## Changes from the server (decisions 361 and 397)

A restore writes through the collaboration server's private port as one Yjs transaction, so open editors see one change. `src/lib/pm/canvas/operations.ts` holds a set of named operations (add, set properties, remove; at most 500 records, applied whole or refused), which nothing calls today. An agent never connects to a canvas.

## Versions (decision 395)

As a page's: saved, automatic, and one before each restore. A version keeps the records and the Yjs state. The Versions page draws a version read-only and compares two by their shapes: what was added, moved, changed or removed, drawn with an outline and listed in words.

## Tidy up and export (decisions 381, 384 and 522)

- **"Tidy up"** lays out the selection, or the whole canvas, left to right or top to bottom, with the process canvas's own layout (dagre). One change, one step to undo.
- **"Export"** makes a PNG or an SVG in the browser, of the selection or the whole, light or dark, for every reader. While the module may only be read, the canvas's page shows its text and the picture is taken from its current version under Versions. It is recorded first (`GET /pm/pages/:pageId/canvas/export`, `PAGE_EXPORTED` with the format and the scope, never a word of the drawing); what cannot be recorded is not handed out. tldraw's own ways out are taken away.

The tests are `tests/unit/pm/canvas/`, `tests/integration/pm-canvas-collab.test.ts`, `pm-canvas-work-items.test.ts`, `pm-canvas-versions.test.ts`, `pm-canvas-export.test.ts` and `pm-canvas-kind.test.ts`, the `pm-canvas` files in `tests/rendered/` (a real tldraw), and the guard `tests/guards/tldraw-pinned.test.ts`.
