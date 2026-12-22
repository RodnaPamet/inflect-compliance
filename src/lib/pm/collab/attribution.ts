/**
 * Who wrote what in a PM page (Islestone module A26a; Islestone's
 * `src/collab/attribution.ts`, sub-phase 4.1c, same licensor; its ADR 0015 §6,
 * owner decisions 129 and 354).
 *
 * A CRDT has no author per write: the server sees merged updates from
 * several connections. Every Yjs item carries the client id of the document
 * that made it, so the server keeps, per loaded page, which person each
 * client id belongs to:
 *
 *   - a client id is CLAIMED by the first person whose connection sends an
 *     update holding new structs of it (`ClientClaims.admit`);
 *   - an update holding new structs of a client id another person claimed is
 *     REFUSED, and its connection closed, so nobody can write as someone
 *     else;
 *   - only structs new to the server count: content another client made,
 *     which this client relays back because the server already holds it,
 *     claims nothing;
 *   - the server's own document's client id (the direct connection of the
 *     server-side write path, decision 361) is reserved: no person claims it,
 *     and what it writes is attributed to nobody.
 *
 * On each store, a person mention node new since the last store is
 * attributed to the person whose client id inserted it; the store path
 * records it as their write (decision 129). A node whose client id nobody
 * claimed while the page was loaded (written before the server started, or by
 * the server-side write path) is attributed to nobody and records nothing.
 *
 * Pure apart from Yjs; no database.
 */
import * as Y from 'yjs';

import { isRefId } from '../ref-id';

/** The marker a reserved client id carries instead of a person. */
const RESERVED = '';

export type ClaimOutcome = { ok: true; claimed: number[] } | { ok: false; clientId: number };

export class ClientClaims {
    private readonly owners = new Map<number, string>();

    /** Reserve a client id for nobody (the server's own document). */
    reserve(clientId: number): void {
        this.owners.set(clientId, RESERVED);
    }

    /** The person a client id belongs to, or `null` (unclaimed, or reserved). */
    ownerOf(clientId: number): string | null {
        const owner = this.owners.get(clientId);
        return owner ? owner : null;
    }

    /**
     * May `userId` apply `update` to `doc`? Every client id with structs the
     * document does not hold yet must be unclaimed or theirs; the unclaimed
     * ones become theirs. Refused, nothing is claimed.
     */
    admit(doc: Y.Doc, update: Uint8Array, userId: string): ClaimOutcome {
        let meta: { to: Map<number, number> };
        try {
            meta = Y.parseUpdateMeta(update);
        } catch {
            // Not a Yjs update: Hocuspocus's own decoding refuses it.
            return { ok: true, claimed: [] };
        }
        const fresh: number[] = [];
        for (const [clientId, clock] of meta.to) {
            if (clock <= Y.getState(doc.store, clientId)) continue;
            const owner = this.owners.get(clientId);
            if (owner === undefined) fresh.push(clientId);
            else if (owner !== userId) return { ok: false, clientId };
        }
        for (const clientId of fresh) this.owners.set(clientId, userId);
        return { ok: true, claimed: fresh };
    }
}

/** One person mention node in a document: its Yjs identity, who it names and which client made it. */
export interface MentionNode {
    /** `<client>:<clock>` of the element's item: stable while the node lives. */
    key: string;
    clientId: number;
    userId: string;
}

/** At most this many mention nodes are read from one page (a bound on the walk). */
export const MAX_MENTION_NODES = 2_000;

/** Every live person mention node of a page's content (its `PAGE_FRAGMENT`), in document order. */
export function mentionNodesOf(content: Y.XmlFragment): MentionNode[] {
    const out: MentionNode[] = [];
    const visit = (parent: Y.XmlFragment | Y.XmlElement, depth: number) => {
        if (depth > 64) return;
        for (const child of parent.toArray()) {
            if (out.length >= MAX_MENTION_NODES) return;
            if (!(child instanceof Y.XmlElement)) continue;
            if (child.nodeName === 'personMention') {
                const id = child.getAttribute('id') as unknown;
                const item = child._item;
                if (isRefId(id) && item) out.push({ key: `${item.id.client}:${item.id.clock}`, clientId: item.id.client, userId: id });
                continue;
            }
            visit(child, depth + 1);
        }
    };
    visit(content, 0);
    return out;
}

/** What one store says about a page's person mentions. */
export interface MentionDelta {
    /** Everybody the page's mention nodes name now (rows of anyone else are removed). */
    named: string[];
    /** The nodes new since the last store, each with the person whose client inserted it. */
    added: { userId: string; authorUserId: string }[];
    /** The node keys to remember once the store committed. */
    seen: Set<string>;
}

/**
 * The person mentions of a page since the last store: `seen` is the node
 * keys the last store (or the load) saw. A new node is attributed to its
 * client id's owner; one nobody owns is attributed to nobody.
 */
export function mentionDelta(content: Y.XmlFragment, seen: ReadonlySet<string>, claims: ClientClaims): MentionDelta {
    const nodes = mentionNodesOf(content);
    const named = new Set<string>();
    const added = new Map<string, { userId: string; authorUserId: string }>();
    for (const node of nodes) {
        named.add(node.userId);
        if (seen.has(node.key)) continue;
        const author = claims.ownerOf(node.clientId);
        if (!author) continue;
        added.set(`${node.userId}|${author}`, { userId: node.userId, authorUserId: author });
    }
    return { named: [...named], added: [...added.values()], seen: new Set(nodes.map((n) => n.key)) };
}
