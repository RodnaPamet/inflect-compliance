/**
 * The page schema's revision in a page's document (Islestone module A25a; the
 * module's own, `src/lib/pm/pages/schema-revision.ts`), with servers and
 * browsers of two revisions:
 *
 *   1. A server states its own on what it loads, raises an older one, and leaves
 *      a later one alone; whichever order statements arrive in, the highest stands.
 *   2. The statement is the same bytes from every process, so a tab that comes
 *      back with one brings the server nothing new.
 *   3. A server older than a document neither projects it, which would drop what
 *      it does not know, nor writes into it.
 */
import * as Y from 'yjs';

import { projectDoc, projectState, replaceDocContent } from '@/lib/pm/pages/projection';
import { PAGE_SCHEMA_REVISION } from '@/lib/pm/pages/schema';
import { PAGE_META_MAP, PAGE_META_REVISION, pageRevisionStanding, statePageRevision, statedPageRevision } from '@/lib/pm/pages/schema-revision';

const NOW = PAGE_SCHEMA_REVISION;
const LATER = NOW + 1;

/** A document a server of `revision` loaded: what was stored, and its statement. */
function loadedBy(revision: number, stored?: Uint8Array): Y.Doc {
    const doc = new Y.Doc();
    statePageRevision(doc, revision);
    if (stored) Y.applyUpdate(doc, stored);
    return doc;
}
const bytes = (doc: Y.Doc) => Y.encodeStateAsUpdate(doc);
/** A paragraph and, after it, a node this release's schema does not have. */
function withALaterNode(doc: Y.Doc): Y.Doc {
    const p = new Y.XmlElement('paragraph');
    p.insert(0, [new Y.XmlText('Kept')]);
    doc.getXmlFragment('default').insert(0, [p, new Y.XmlElement('fromALaterRelease')]);
    return doc;
}

describe("a page's schema revision", () => {
    it('is stated by the server on load, raised by a newer one and left by an older one', () => {
        const nobody = new Y.Doc();
        expect([statedPageRevision(nobody), pageRevisionStanding(nobody)]).toEqual([0, 'older']);
        const stored = bytes(loadedBy(NOW));
        expect(pageRevisionStanding(loadedBy(NOW, stored))).toBe('current');
        // The next release's server, and this release's browser on what it loaded.
        const carried = loadedBy(LATER, stored);
        expect([statedPageRevision(carried), pageRevisionStanding(carried), pageRevisionStanding(carried, LATER)]).toEqual([LATER, 'newer', 'current']);
        // That release taken back: this server does not lower it.
        expect(statedPageRevision(loadedBy(NOW, bytes(carried)))).toBe(LATER);
        // The next release's browser on this release's server waits.
        expect(pageRevisionStanding(loadedBy(NOW, stored), LATER)).toBe('older');
    });

    it('stands at the highest whichever order two servers’ statements meet in', () => {
        const orders = [[1, 2, 3], [3, 2, 1], [2, 3, 1], [3, 1, 2]].map((order) => {
            const doc = new Y.Doc();
            for (const revision of order) Y.applyUpdate(doc, bytes(loadedBy(revision)));
            return statedPageRevision(doc);
        });
        expect(orders).toEqual([3, 3, 3, 3]);
    });

    it('is said even in a document where something was written under its client ids', () => {
        const doc = new Y.Doc();
        doc.clientID = NOW;
        doc.getMap(PAGE_META_MAP).set('other', 'x');
        doc.clientID = 77_777;
        statePageRevision(doc);
        expect(doc.getMap(PAGE_META_MAP).get(PAGE_META_REVISION)).toBe(NOW);
    });

    it('comes back from a tab as nothing new, so no one is said to have edited a page they had open', () => {
        // The tab holds what an earlier server stated and nobody stored.
        const tab = bytes(loadedBy(NOW));
        const restarted = [loadedBy(NOW), loadedBy(LATER)].map((server) => {
            const before = Y.encodeStateVector(server);
            Y.applyUpdate(server, tab);
            return [Y.encodeStateVector(server), before];
        });
        expect(restarted.map(([after]) => after)).toEqual(restarted.map(([, before]) => before));
    });

    it("an older server keeps its hands off a later document: no projection without what it does not know, and no write", () => {
        const later = withALaterNode(loadedBy(LATER));
        expect(projectDoc(later)).toMatchObject({ ok: false, reason: 'NEWER_SCHEMA' });
        expect(projectState(bytes(later)).ok).toBe(false);
        expect(replaceDocContent(later, { type: 'doc', content: [{ type: 'paragraph' }] })).toBe(false);
        expect(later.getXmlFragment('default').toString()).toContain('fromalaterrelease');
        // The same content at this release's revision is a client's forgery: projected without it, as before.
        const forged = projectDoc(withALaterNode(loadedBy(NOW)));
        expect(forged).toMatchObject({ ok: true, plainText: 'Kept', drops: { nodes: 1 } });
    });
});
