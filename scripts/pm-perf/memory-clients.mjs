/**
 * The other half of `memory.ts` (Islestone module A41c): the browsers. A
 * process of its own, so that what it holds is not counted with the server's.
 * Told what to open over IPC, it answers `open` once every one of them is.
 */
import http from 'node:http';

import { HocuspocusProvider, HocuspocusProviderWebsocket } from '@hocuspocus/provider';
import WS from 'ws';

const agent = new http.Agent({ keepAlive: false, maxSockets: Infinity });

const openStream = (url) =>
    new Promise((resolve, reject) => {
        http.get(url, { agent }, (res) => res.once('data', () => resolve(res.resume()))).on('error', reject);
    });

/** One socket per tab, as the app opens it, with the documents the tab shows. */
function openTab(url, origin, documents) {
    const WebSocketPolyfill = class extends WS {
        constructor(address, protocols) {
            super(address, protocols, { headers: { origin } });
        }
    };
    const websocketProvider = new HocuspocusProviderWebsocket({ url, WebSocketPolyfill });
    return documents.map(
        ({ name, token }) =>
            new Promise((resolve, reject) => {
                const provider = new HocuspocusProvider({ websocketProvider, name, token, onSynced: () => resolve(provider), onAuthenticationFailed: ({ reason }) => reject(new Error(`${name}: ${reason}`)) });
                provider.setAwarenessField('doing', 'viewing');
                provider.attach();
            }),
    );
}

process.on('message', async (ask) => {
    try {
        if (ask.streams) await Promise.all(Array.from({ length: ask.streams }, () => openStream(ask.url)));
        // Twenty at a time: each document is authorised against the database, and all at once outwait its connection pool.
        else for (let i = 0; i < ask.tabs.length; i += 20) await Promise.all(ask.tabs.slice(i, i + 20).flatMap((documents) => openTab(ask.url, ask.origin, documents)));
        process.send({ open: true });
    } catch (err) {
        process.send({ failure: String(err?.message ?? err) });
    }
});
process.send({ ready: true });
