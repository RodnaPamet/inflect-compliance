/**
 * Client ids and attribution on a PM page (Islestone module A26a; Islestone's
 * `tests/unit/collab/attribution.test.ts`, sub-phase 4.1c, same licensor; its
 * owner decisions 129 and 354): a client id is claimed by the
 * first person whose update adds structs of it; another person's update with
 * it is refused; relayed structs claim nothing; the server's own id is
 * reserved; a new mention node is attributed to its client's person, and a
 * node nobody claimed to nobody.
 */
import * as Y from 'yjs';

import { ClientClaims, mentionDelta, mentionNodesOf } from '@/lib/pm/collab/attribution';

function docWith(clientID: number): Y.Doc {
    const d = new Y.Doc();
    d.clientID = clientID;
    return d;
}

function mention(doc: Y.Doc, userId: string) {
    const fragment = doc.getXmlFragment('default');
    const p = new Y.XmlElement('paragraph');
    const m = new Y.XmlElement('personMention');
    m.setAttribute('id', userId);
    p.insert(0, [m]);
    fragment.insert(fragment.length, [p]);
}

/** The update `from` holds that `server` does not, as a client would send it. */
function diff(from: Y.Doc, server: Y.Doc): Uint8Array {
    return Y.encodeStateAsUpdate(from, Y.encodeStateVector(server));
}

describe('client claims', () => {
    it('the first person to add structs of a client id claims it; another is refused', () => {
        const server = docWith(1);
        const claims = new ClientClaims();
        claims.reserve(server.clientID);
        const ada = docWith(100);
        mention(ada, 'u-bob');
        const update = diff(ada, server);
        expect(claims.admit(server, update, 'ada')).toEqual({ ok: true, claimed: [100] });
        Y.applyUpdate(server, update);
        expect(claims.ownerOf(100)).toBe('ada');

        // Eve sends more structs under Ada's client id: refused, nothing claimed.
        mention(ada, 'u-carl');
        const forged = diff(ada, server);
        expect(claims.admit(server, forged, 'eve')).toEqual({ ok: false, clientId: 100 });
        // Ada herself may go on.
        expect(claims.admit(server, forged, 'ada')).toEqual({ ok: true, claimed: [] });
    });

    it('relayed structs the server already holds claim nothing', () => {
        const server = docWith(1);
        const claims = new ClientClaims();
        const ada = docWith(100);
        mention(ada, 'u-bob');
        const first = diff(ada, server);
        claims.admit(server, first, 'ada');
        Y.applyUpdate(server, first);
        // Bob's client holds Ada's items (synced) and sends the whole state back.
        const bob = docWith(200);
        Y.applyUpdate(bob, Y.encodeStateAsUpdate(server));
        mention(bob, 'u-ada');
        const relay = Y.encodeStateAsUpdate(bob);
        expect(claims.admit(server, relay, 'bob')).toEqual({ ok: true, claimed: [200] });
        expect(claims.ownerOf(100)).toBe('ada');
    });

    it("the server's own client id is reserved: nobody claims it, and it names nobody", () => {
        const server = docWith(1);
        const claims = new ClientClaims();
        claims.reserve(1);
        // A client posing as the server's id with structs the server lacks.
        const f = docWith(1);
        mention(f, 'u-x');
        expect(claims.admit(server, diff(f, server), 'eve')).toEqual({ ok: false, clientId: 1 });
        expect(claims.ownerOf(1)).toBeNull();
    });

    it('a malformed update claims nothing (Hocuspocus refuses it itself)', () => {
        expect(new ClientClaims().admit(new Y.Doc(), new Uint8Array([255, 255, 255]), 'ada')).toEqual({ ok: true, claimed: [] });
    });
});

describe('mention attribution', () => {
    it('attributes a node new since the last store to its client\'s person; a node nobody claimed to nobody', () => {
        const server = docWith(1);
        const claims = new ClientClaims();
        claims.reserve(1);
        // Stored before the server loaded the page: seen at load, never attributed.
        const old = docWith(50);
        mention(old, 'u-old');
        Y.applyUpdate(server, Y.encodeStateAsUpdate(old));
        const seen = new Set(mentionNodesOf(server.getXmlFragment('default')).map((n) => n.key));

        const ada = docWith(100);
        Y.applyUpdate(ada, Y.encodeStateAsUpdate(server));
        mention(ada, 'u-bob');
        const u = diff(ada, server);
        claims.admit(server, u, 'ada');
        Y.applyUpdate(server, u);
        // A client nobody claimed (e.g. before a restart) adds one too.
        const ghost = docWith(300);
        Y.applyUpdate(ghost, Y.encodeStateAsUpdate(server));
        mention(ghost, 'u-carl');
        Y.applyUpdate(server, diff(ghost, server));

        const delta = mentionDelta(server.getXmlFragment('default'), seen, claims);
        expect(delta.named.sort()).toEqual(['u-bob', 'u-carl', 'u-old']);
        expect(delta.added).toEqual([{ userId: 'u-bob', authorUserId: 'ada' }]);
        // The next store sees nothing new.
        expect(mentionDelta(server.getXmlFragment('default'), delta.seen, claims).added).toEqual([]);
    });

    it('ignores a mention node without a valid id', () => {
        const d = docWith(1);
        mention(d, 'bad id!');
        expect(mentionNodesOf(d.getXmlFragment('default'))).toEqual([]);
    });
});
