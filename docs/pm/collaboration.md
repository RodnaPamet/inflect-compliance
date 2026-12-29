# Collaboration

How a page or a canvas is edited by several people at once: the collaboration server, its token, how losing access reaches an open editor, how a page is stored, who wrote what, the caps, and presence ("Here now"). The rules are owner decisions 345, 346, 354, 357 to 363, 387 to 390 and 433 to 438, recorded in [ADR 0005](adr/0005-data-sync-strategy.md) §4 to §6 and [ADR 0015](adr/0015-documents-and-collaboration.md). The editor is in [pages.md](pages.md), the canvas in [canvas.md](canvas.md). How the server is deployed, limited and rolled back is in [deployment.md](../deployment.md), "The collaboration server (`collab`)".

A page's body is a Yjs document. Its stored state is the source of truth; the collaboration server is the only writer of that state and its projections; every connection carries a signed 60-second token and is checked again on every refresh; agents never connect.

## The server (decisions 357 and 359)

`scripts/collab.ts` starts Hocuspocus (`src/lib/pm/collab/server.ts`) as its own process, `collab`, bundled into the app's image. There is **one instance**: documents live in its memory, no page update crosses Redis, and the caps are counted exactly in memory.

| Port | What | Reached by |
|---|---|---|
| `COLLAB_PORT` (1234) | WebSocket upgrades | Caddy, `/collab` on the app's own origin (decision 358) |
| `COLLAB_INTERNAL_PORT` (1235) | The healthcheck and the app's signed writes | The app (`COLLAB_INTERNAL_URL`), never Caddy |

The browser connects to its own origin's `/collab`; `NEXT_PUBLIC_COLLAB_URL` names another address for development. The app's middleware never sees these requests: the token, the server's `Origin` check (one of `APP_URL`, `AUTH_URL` and `NEXTAUTH_URL`) and its upgrade limit stand in for it.

Without the server a page opens read-only with its last stored content and a sentence, and opens for writing by itself when the server answers. Nobody is shown as here, and everything else works.

While the workspace may only read the module (its plan has run out), neither token is given and none is asked for: a page is shown as it was last stored, a canvas as its text, with its drawing under Versions. A page that was open when it happened stays in view and closes for writing.

## The token

`POST /pm/pages/:pageId/collaboration-token` (`pm_pages.view`; `src/app-layer/usecases/pm/page-collaboration.ts`) mints it: the workspace, the page, the person, their sign-in session and its version, and `write` or `read`, signed under a derived key (`src/lib/pm/collab/token.ts`). It lives 60 seconds and is refreshed every 45. An API key cannot mint one. `write` needs `pm_pages.edit` and a tree that takes writes (not an archived project's). A page the caller cannot read is a 404. The document's name is `<tenantId>/page/<pageId>`; a name alone grants nothing.

## Staying authorized

At the connection and at each refresh, `authorizeCollaboration` asks again whether the session is live, the workspace holds the module, the person is an active member with `pm_pages.view`, and the page and its project are live. It answers the access the person has now, never more than the token's. A `read` connection's updates are never applied. A connection whose token was not refreshed within its 60 seconds is closed.

**Losing access at once** (decision 360). The module's writers publish content-free change notices after their commit ([live-updates.md](live-updates.md)), and the Platform tells the module of a changed role, a deactivation, a removal, a revoked session or a changed password (`src/lib/modules/access-changes.ts`). The server asks again about the connections a notice names: closed when the person may no longer read the page, read-only when they may no longer write. What announces nothing (a directory sync, an access review, a withdrawn module) is caught by the refresh, within a minute.

**Only a refusal closes the editor for good.** A lapsed token, a rate or a database that did not answer has its own close reason (`token-expired`, `rate-limited`, `try-again`) and the client asks again, keeping its document, so nothing typed meanwhile is lost.

## The store path

The server stores a page two seconds after the last change and at most ten seconds after the first (`storePageContent`, `src/app-layer/usecases/pm/page-content-store.ts`), in one transaction:

- the state (`yjsState`, encrypted, base64) and its size;
- the projections `contentJson` and `plainText`, when the state fits the shared schema: what the schema does not know is dropped and counted (`src/lib/pm/pages/projection.ts`). A document the schema refuses keeps the projections stored before it;
- what the content names: the page's work items ("Mentioned in pages") and people, and its own images (an image node that names no attachment of this page is dropped);
- the page's versions, when a rule or a person asks for one ([pages.md](pages.md), "Versions");
- one `PAGE_EDITED` entry a person every ten minutes, never what was written.

`storePageContent` is the only writer of `PageContent`, and only the server calls it (`tests/guards/pm-page-content-write-seam.test.ts`). A page that is gone never loads as an empty document, because a store after it would write over what is there. A canvas is stored through its own schema (`storeCanvasContent`, [canvas.md](canvas.md)).

**A page says which schema it is at** (`src/lib/pm/pages/schema-revision.ts`), because an editor deletes from the shared document what its own schema does not know. A browser of another release than the document's shows the page read-only and asks for a reload; code older than a document writes nothing into it.

## Who wrote what (decision 354)

A Yjs document has no author per write, so the server keeps which person each client id belongs to (`src/lib/pm/collab/attribution.ts`). An update that adds content under another person's id is refused and its connection closed. A mention is recorded as the write of whoever's client typed it, if they may edit the page.

## Server-side writes (decision 361)

The app never writes a page's content. `applyPageChange` (`src/lib/pm/collab/internal.ts`) posts a change to the private port, signed, and the server checks that the acting person may still edit the page, applies it to the live document in one transaction and stores it before it answers. `saveVersion` and `restoreVersion` are the two kinds in use (`src/app-layer/usecases/pm/page-version.ts`); `replace` and `canvas` are accepted and have no caller. When the server cannot be reached the app answers 503 and nothing changes.

## Caps (decisions 362 and 438)

`src/lib/pm/collab/limits.ts`:

| Cap | Value | When passed |
|---|---|---|
| A page's state | 4 MB | Not stored, and its connections closed (`page-too-large`) |
| One message | 1 MB | Refused before authentication |
| Messages a document on a socket | 60 a second, bursts to 120 | That document's connection closed (`rate-limited`) |
| Bytes a document on a socket | 4 MB a minute | The same |
| Awareness | 2 KB a state, 20 updates a second | The update dropped, the connection kept |
| Open documents, pages and presence rooms together | 30 a person in a workspace, 600 a workspace | The authentication refused |
| Upgrades | 30 a minute an address | 429 before the socket opens |

## Presence (decisions 363 and 433 to 436)

Named carets and selections show inside the editor. The server sets who the person is on every awareness state, so a client cannot appear as someone else.

**"Here now"** shows who else has an item (page and sheet) or a page open: up to five avatars, then "+N", each named, dimmed when their tab has been hidden for two minutes, and on an item with what they are doing (viewing, editing the description, writing a comment). The reader is never shown to themselves. The rules are `src/lib/pm/collab/presence.ts`, the row `src/components/pm/presence/HereNow.tsx`.

- **A page and a canvas** need no room: the row reads the document's own awareness.
- **An item** has a presence room, the document `<tenantId>/item/<workItemId>`. Its token is of its own kind (`POST /pm/work-items/:workItemId/presence-token`, `pm_work_items.view`, a signed-in person only), always `read`. The room is never loaded, stored or audited, and content sent to it closes the connection (`presence-only`). It closes at once when the item or its project is deleted or the person loses access.
- **Who sees whom.** Everyone who may read the item or page sees everyone else in it. Presence lives in the server's memory while the connection is open and nowhere else. Agents never connect.

**One socket a tab** (decision 434): `src/lib/pm/collab/shared-socket.ts` holds it, and the editor and every presence room ride it. The server authenticates each document apart and closes one without the others.

## Logs and tests

Logs carry page ids, sizes, counts and reasons; never an update, a projection, a name, a token or who is present.

The tests that run the server itself are `tests/integration/pm-page-mentions.test.ts`, `pm-page-versions-collab.test.ts` and `pm-presence.test.ts`; the rest are in `tests/unit/pm/collab/` and `tests/rendered/pm-here-now.test.tsx`.
