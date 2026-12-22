/**
 * A Node client of the PM collaboration server for the integration suites
 * (Islestone module A25; Islestone's `tests/helpers/collab-client.ts`, same
 * licensor): Hocuspocus's own provider over `ws`, which can send the `Origin`
 * header a browser sends, and a few waits the tests need. Since A28c a client
 * may ride a socket another holds (`openSocket`), as every provider in a browser
 * tab rides one, and may batch its updates as the editor does (`flushDelay`).
 */
import { HocuspocusProvider, HocuspocusProviderWebsocket } from '@hocuspocus/provider';
import WS from 'ws';
import * as Y from 'yjs';

export interface CollabClient {
    doc: Y.Doc;
    provider: HocuspocusProvider;
    socket: HocuspocusProviderWebsocket;
    /** The scope the server granted, once authenticated. */
    scope: () => 'read-write' | 'readonly' | undefined;
    failed: () => string | null;
    closed: () => { code: number; reason: string } | null;
    stateless: string[];
    destroy: () => void;
}

/** A `ws` constructor that sends `origin` on the upgrade, as a browser does. */
function wsWithOrigin(origin: string, address?: string) {
    return class extends WS {
        constructor(url: string, protocols?: string | string[]) {
            super(url, protocols, { headers: { origin, ...(address ? { 'x-forwarded-for': address } : {}) } });
        }
    };
}

/** A socket several clients can ride (the browser's one socket per tab). */
export function openSocket(url: string, origin: string, address?: string): HocuspocusProviderWebsocket {
    return new HocuspocusProviderWebsocket({ url, WebSocketPolyfill: wsWithOrigin(origin, address) });
}

export function connectClient(input: {
    url: string;
    documentName: string;
    token: string | (() => Promise<string>);
    origin: string;
    /** The client's address, as Caddy names it. */
    address?: string;
    /** Ride this socket (left open on `destroy`) instead of opening one. */
    socket?: HocuspocusProviderWebsocket;
    /** Batch updates and awareness, as the editor does. */
    flushDelay?: number;
}): CollabClient {
    const doc = new Y.Doc();
    let authFailure: string | null = null;
    let close: { code: number; reason: string } | null = null;
    let scope: 'read-write' | 'readonly' | undefined;
    const stateless: string[] = [];
    const socket = input.socket ?? openSocket(input.url, input.origin, input.address);
    const provider = new HocuspocusProvider({
        websocketProvider: socket,
        name: input.documentName,
        document: doc,
        token: input.token,
        ...(input.flushDelay ? { flushDelay: input.flushDelay } : {}),
        onAuthenticated: ({ scope: s }) => {
            scope = s;
        },
        onAuthenticationFailed: ({ reason }) => {
            authFailure = reason;
        },
        onClose: ({ event }) => {
            close = { code: event.code, reason: event.reason };
        },
        onStateless: ({ payload }) => {
            stateless.push(payload);
        },
    });
    provider.attach();
    return {
        doc,
        provider,
        socket,
        scope: () => scope,
        failed: () => authFailure,
        closed: () => close,
        stateless,
        destroy: () => {
            provider.destroy();
            if (!input.socket) socket.destroy();
        },
    };
}

/** Wait until `check` holds, polling; throws with `what` after `ms`. */
export async function waitFor(check: () => boolean | Promise<boolean>, what: string, ms = 8_000): Promise<void> {
    const until = Date.now() + ms;
    while (Date.now() < until) {
        if (await check()) return;
        await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error(`timed out waiting for ${what}`);
}

/** Write a paragraph of `text` at the end of the client's page fragment. */
export function typeParagraph(client: CollabClient, text: string): void {
    const fragment = client.doc.getXmlFragment('default');
    const p = new Y.XmlElement('paragraph');
    const t = new Y.XmlText();
    t.insert(0, text);
    p.insert(0, [t]);
    fragment.insert(fragment.length, [p]);
}

/** The text of every paragraph in the client's page fragment. */
export function paragraphs(client: CollabClient): string[] {
    return client.doc
        .getXmlFragment('default')
        .toArray()
        .map((n) => (n instanceof Y.XmlElement ? n.toArray().map((c) => (c instanceof Y.XmlText ? c.toString() : '')).join('') : ''));
}
