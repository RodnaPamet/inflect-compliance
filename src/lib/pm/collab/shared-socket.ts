'use client';

/**
 * A tab's one WebSocket to the PM collaboration server (Islestone module A25;
 * Islestone's `src/lib/collab/shared-socket.ts`, sub-phase 4.3c, same
 * licensor; its owner decision 434).
 *
 * Every provider in the tab attaches to the socket `acquireCollabSocket` hands
 * out, so a tab is one socket however many documents it shows; the server
 * authenticates each document on it apart and holds each to its own rates
 * (decision 438). Today that is a page's editor; presence rooms (A28) and
 * canvases (A29) join it. The socket is counted by its holders: the last
 * `release` closes it after a short grace, so moving from one page to the next
 * reuses it (the server's limit of upgrades per address counts sockets).
 */
import { HocuspocusProviderWebsocket } from '@hocuspocus/provider';

import { collabUrl } from './url';

/** How long the socket outlives its last holder (a navigation reattaches within it). */
export const SOCKET_GRACE_MS = 5_000;

let socket: HocuspocusProviderWebsocket | null = null;
let holders = 0;
let closeTimer: ReturnType<typeof setTimeout> | null = null;

/** The tab's socket, opened on first use; pair every call with one `releaseCollabSocket`. */
export function acquireCollabSocket(): HocuspocusProviderWebsocket {
    if (closeTimer) {
        clearTimeout(closeTimer);
        closeTimer = null;
    }
    socket ??= new HocuspocusProviderWebsocket({ url: collabUrl() });
    holders += 1;
    return socket;
}

/** Give the socket back; the last holder's release closes it after `SOCKET_GRACE_MS`. */
export function releaseCollabSocket(): void {
    holders = Math.max(0, holders - 1);
    if (holders > 0 || !socket || closeTimer) return;
    closeTimer = setTimeout(() => {
        closeTimer = null;
        if (holders > 0) return;
        socket?.destroy();
        socket = null;
    }, SOCKET_GRACE_MS);
}
