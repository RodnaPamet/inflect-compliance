/**
 * The page schema's revision, as a page's own document states it (Islestone
 * module A25a; the module's own, the text pages' half of what
 * `src/lib/pm/canvas/schema-upgrade.ts` does for a canvas).
 *
 * y-tiptap, which binds an editor to a page's Yjs document, DELETES from the
 * document every node its own schema lacks. So a tab still on an older release
 * would take a newer release's nodes out of any page it opens, for everybody.
 * The document therefore says which revision it is at, in a map beside its
 * content, so that the revision arrives with the content and never after it:
 *
 *   - the collaboration server states its own on every document it loads,
 *     before any client syncs it (`statePageRevision`);
 *   - a browser whose code is older (`newer`) never binds an editor to it, and
 *     one bound already lets go of it before it has read the change that says so
 *     (`src/components/pm/pages/editor/gated-collaboration.ts`);
 *   - a browser whose code is newer (`older`) waits for the server's release: what
 *     it wrote would be lost on the readers of the older one;
 *   - a server whose code is older (a release taken back) stores the document
 *     whole, keeps the projections stored before it, which it could only build
 *     without the nodes it does not know, and writes nothing into it itself
 *     (`./projection.ts`).
 *
 * Raising `PAGE_SCHEMA_REVISION` is all a later node needs: adding one leaves
 * every stored document valid, so there is nothing to carry over.
 *
 * Each revision is stated by the one Yjs change that states it, the same bytes
 * from every process: its client id is the revision itself, and every revision
 * up to the server's is stated. So a tab that comes back with what an earlier
 * server stated brings nothing new, and nobody is named as having edited a page
 * they only had open; and whichever order two servers' statements arrive in, the
 * highest stands (Yjs orders two first writes of a key by client id).
 */
import * as Y from 'yjs';

import { PAGE_SCHEMA_REVISION } from './schema';

/** The Yjs map beside a page's content, and the key its revision has there. */
export const PAGE_META_MAP = 'pageMeta';
export const PAGE_META_REVISION = 'schemaRevision';

/** A document's revision against this code's: the same, saved by newer code, or not yet carried to this code's. */
export type PageRevisionStanding = 'current' | 'newer' | 'older';

/** The revision a document states; 0 when no server has stated one. */
export function statedPageRevision(doc: Y.Doc): number {
    const stated = doc.getMap<unknown>(PAGE_META_MAP).get(PAGE_META_REVISION);
    return typeof stated === 'number' && Number.isInteger(stated) && stated > 0 ? stated : 0;
}

export function pageRevisionStanding(doc: Y.Doc, known: number = PAGE_SCHEMA_REVISION): PageRevisionStanding {
    const stated = statedPageRevision(doc);
    if (stated === known) return 'current';
    return stated > known ? 'newer' : 'older';
}

/** State `revision` in a document, unless it states that or a later one: the collaboration server's, before a client syncs. */
export function statePageRevision(doc: Y.Doc, revision: number = PAGE_SCHEMA_REVISION): void {
    for (let r = 1; r <= revision; r += 1) {
        const statement = new Y.Doc();
        statement.clientID = r;
        statement.getMap<unknown>(PAGE_META_MAP).set(PAGE_META_REVISION, r);
        Y.applyUpdate(doc, Y.encodeStateAsUpdate(statement));
        statement.destroy();
    }
    // Something else was written under one of those client ids (no client of ours does): say it all the same.
    if (statedPageRevision(doc) < revision) doc.getMap<unknown>(PAGE_META_MAP).set(PAGE_META_REVISION, revision);
}
