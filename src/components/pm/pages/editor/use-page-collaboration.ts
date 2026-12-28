'use client';

/**
 * A PM page's live document (Islestone module A25; Islestone's
 * `use-page-collaboration.ts`, sub-phase 4.1b, same licensor; its ADR 0005
 * §6.2 and ADR 0015 §9).
 *
 * Mints a collaboration token (`POST /pm/pages/:id/collaboration-token`), then
 * opens Hocuspocus's provider on the tab's one socket to the collaboration
 * server, presenting a fresh token on every connect and every 45 seconds over
 * the open connection, which the server re-checks each time. What the person
 * may do follows the server: the access the token route and the authentication
 * grant, downgraded live by the server's `access` message; never a role or a
 * key asked in the browser.
 *
 * Status:
 *   - `connecting` until the first sync, `connected` after it;
 *   - `unavailable` when there was no first sync within `CONNECT_PATIENCE_MS`,
 *     or the token route could not be reached: the page shows what was last
 *     stored, read-only, while the hook keeps trying (this module's own: the
 *     collaboration server may not run on a deployment yet);
 *   - `offline` while the socket is down after a sync: the document is whole,
 *     so the person writes on, and the provider sends it all when it is back;
 *   - `moduleReadOnly` while the workspace may only read the module (its plan has
 *     run out, 8.1b): no live document is given out then, so none is asked for and
 *     the page is read as it was last stored. A page that was open when it happened
 *     stays in view, closed for writing;
 *   - `forbidden` when the token route or the server refuses (the page was
 *     deleted, the person lost access, the session was revoked): closed for
 *     good. Only their own word closes it: what is not one (a lapsed token, a
 *     rate, a database or an app that did not answer) is asked again;
 *   - `tooLarge` when the page passed its 4 MB cap, or a canvas one of its own
 *     (A29b: `full` then says which, from the server's `canvas-full` message):
 *     later changes are not saved.
 *
 * A lapsed token or a rate refusal closes the document on the socket; the hook
 * presents a fresh token on the same provider, so the same Y.Doc syncs again
 * and nothing typed meanwhile is lost. A token is only ever sent over an open
 * socket: the provider would queue one while the server is away, and present
 * it lapsed when the connection returns (Islestone's hook did, and the editor
 * closed for good with the unsent changes in it). Updates go in merged batches
 * of `FLUSH_DELAY_MS`, well inside the server's rates. Whether the tab is idle
 * is set in the document's awareness, for "Here now" (A28c).
 */
import { HocuspocusProvider, WebSocketStatus } from '@hocuspocus/provider';
import { useEffect, useState } from 'react';
import * as Y from 'yjs';

import { acquireCollabSocket, releaseCollabSocket } from '@/lib/pm/collab/shared-socket';
import { useTabIdle } from '@/lib/pm/collab/use-tab-idle';
import { ApiClientError, pmSend, refusalReasonOf } from '@/lib/pm/data/api-client';
import type { CanvasOverCap } from '@/lib/pm/canvas/projection';
import type { CollaborationToken } from '@/lib/pm/pages/types';
import { useModuleIsReadOnly, useTenantApiUrl } from '@/lib/tenant-context-provider';

import { PAGE_PATHS } from '../use-pages';

export type CollaborationStatus = 'connecting' | 'connected' | 'offline' | 'unavailable' | 'moduleReadOnly' | 'forbidden' | 'tooLarge';
export type CollaborationAccess = CollaborationToken['access'];

export interface PageCollaboration {
    doc: Y.Doc | null;
    provider: HocuspocusProvider | null;
    status: CollaborationStatus;
    access: CollaborationAccess | null;
    /** The document synced at least once, so it is the page. Before that it is empty and is never shown. */
    ready: boolean;
    /** The cap a canvas passed, so the server stopped storing it. */
    full: CanvasOverCap | null;
}

/** The close reasons after which the document stays closed (`CLOSE` in `src/lib/pm/collab/server.ts`). */
const FOREVER = new Set(['forbidden', 'permission-denied']);
/** Reopened on the same document: after a lapsed token at once, after a rate refusal in a second, else in `REOPEN_MS`. */
const REOPEN_AFTER_MS: Record<string, number> = { 'token-expired': 0, 'rate-limited': 1_000 };
export const REOPEN_MS = 5_000;

/** Updates typed within this window go to the server as one merged message. */
export const FLUSH_DELAY_MS = 100;
/** No first sync within this time: the page is shown as it was last stored. */
export const CONNECT_PATIENCE_MS = 4_000;
/** A first token that could not be minted (the network, a 5xx, a 429) is asked for again after this. */
export const MINT_RETRY_MS = 10_000;

const START: PageCollaboration = { doc: null, provider: null, status: 'connecting', access: null, ready: false, full: null };
/** What there is of a page while the module may only be read: what was last stored. */
const STORED_ONLY: PageCollaboration = { ...START, status: 'moduleReadOnly', access: 'read' };

/** A page the person cannot read (404) or a key they lack (403); a rate limit or the network is not an answer. */
const refused = (err: unknown): boolean => err instanceof ApiClientError && err.status < 500 && err.status !== 429;
/** What such a refusal makes of the page: closed, or only read while the whole module is. */
const refusedAs = (err: unknown): CollaborationStatus => (refusalReasonOf(err) === 'MODULE_READ_ONLY' ? 'moduleReadOnly' : 'forbidden');

/** The server's `canvas-full` message, or `null` for another. */
function canvasFullOf(message: { type?: unknown; cap?: unknown; count?: unknown; limit?: unknown }): CanvasOverCap | null {
    const { type, cap, count, limit } = message;
    if (type !== 'canvas-full' || (cap !== 'shapes' && cap !== 'bindings') || typeof count !== 'number' || typeof limit !== 'number') return null;
    return { cap, count, limit };
}

export function usePageCollaboration(pageId: string): PageCollaboration {
    const apiUrl = useTenantApiUrl();
    const [state, setState] = useState<PageCollaboration>(START);
    const idle = useTabIdle();
    const readOnlyModule = useModuleIsReadOnly('PM');

    useEffect(() => {
        if (readOnlyModule) return;
        let disposed = false;
        let synced = false;
        let provider: HocuspocusProvider | null = null;
        let holdsSocket = false;
        let refresh: ReturnType<typeof setInterval> | null = null;
        let reopen: ReturnType<typeof setTimeout> | null = null;
        const doc = new Y.Doc();
        const tokenUrl = apiUrl(PAGE_PATHS.collaborationToken(pageId));
        const update = (patch: Partial<PageCollaboration>) => {
            if (!disposed) setState((prev) => ({ ...prev, ...patch }));
        };
        /** Not connected: a document that never synced is not the page, so it is never offered for writing. */
        const down = () => update({ status: synced ? 'offline' : 'unavailable' });
        const patience = setTimeout(() => {
            if (!synced) down();
        }, CONNECT_PATIENCE_MS);
        const release = () => {
            clearTimeout(patience);
            if (refresh) clearInterval(refresh);
            if (reopen) clearTimeout(reopen);
            refresh = null;
            reopen = null;
            provider?.destroy();
            provider = null;
            if (holdsSocket) releaseCollabSocket();
            holdsSocket = false;
        };
        const stop = (status: CollaborationStatus) => {
            update(status === 'moduleReadOnly' ? { status, access: 'read' } : { status });
            release();
        };
        const mint = async (): Promise<CollaborationToken> => {
            const minted = await pmSend<CollaborationToken>('POST', tokenUrl);
            update({ access: minted.access });
            return minted;
        };

        const open = (first: CollaborationToken) => {
            // The first connect presents the token already minted, unless the server took longer than its life to answer.
            let pending: string | null = first.token;
            const firstUntil = Date.now() + first.refreshInMs;
            let openedAgainAt = 0;
            const socket = acquireCollabSocket();
            holdsSocket = true;
            const connected = () => !disposed && provider === opened && socket.status === WebSocketStatus.Connected;
            /** Mint a token and present it over the open socket. `false` when either could not be done now. */
            const present = async (): Promise<boolean> => {
                try {
                    const { token } = await mint();
                    if (!connected()) return false;
                    pending = token;
                } catch (err) {
                    if (refused(err)) stop(refusedAs(err));
                    return false;
                }
                await opened.sendToken();
                return true;
            };
            /** Open the document again on the same provider. A socket that is down opens it itself when it returns. */
            const openAgain = (afterMs: number) => {
                if (reopen || !connected()) return;
                // A server that keeps answering so is not asked without a pause.
                const wait = Date.now() - openedAgainAt < REOPEN_MS ? Math.max(afterMs, REOPEN_MS) : afterMs;
                reopen = setTimeout(() => {
                    openedAgainAt = Date.now();
                    reopen = null;
                    void present().then((presented) => {
                        if (presented) opened.startSync();
                        else if (connected()) {
                            down();
                            openAgain(MINT_RETRY_MS);
                        }
                    });
                }, wait);
            };
            const opened: HocuspocusProvider = new HocuspocusProvider({
                websocketProvider: socket,
                name: first.documentName,
                document: doc,
                flushDelay: FLUSH_DELAY_MS,
                token: async () => {
                    const token = pending;
                    pending = null;
                    if (token && (token !== first.token || Date.now() < firstUntil)) return token;
                    try {
                        return (await mint()).token;
                    } catch (err) {
                        if (refused(err)) stop(refusedAs(err));
                        throw err;
                    }
                },
                onAuthenticated: ({ scope }) => update({ access: scope === 'readonly' ? 'read' : 'write' }),
                // Also said of a token the provider could not get, which `token` above has judged.
                onAuthenticationFailed: ({ reason }) => {
                    if (FOREVER.has(reason)) stop('forbidden');
                    else openAgain(REOPEN_AFTER_MS[reason] ?? REOPEN_MS);
                },
                onSynced: ({ state: isSynced }) => {
                    if (!isSynced) return;
                    synced = true;
                    update({ status: 'connected', ready: true });
                },
                onStatus: ({ status }) => {
                    if (status === 'disconnected' && synced) down();
                },
                onStateless: ({ payload }) => {
                    try {
                        const message = JSON.parse(payload) as { type?: unknown; access?: unknown; cap?: unknown; count?: unknown; limit?: unknown };
                        const full = canvasFullOf(message);
                        if (full) update({ full });
                        if (message.type === 'access' && (message.access === 'read' || message.access === 'write')) update({ access: message.access });
                    } catch {
                        // Not one of the server's messages.
                    }
                },
                onClose: ({ event }) => {
                    if (FOREVER.has(event.reason)) stop('forbidden');
                    else if (event.reason === 'page-too-large') stop('tooLarge');
                    else if (connected()) {
                        // The server closed this document only; the socket and the others on it stay.
                        // The same provider and document: the sync sends what the server lacks.
                        if (synced) update({ status: 'connecting' });
                        openAgain(REOPEN_AFTER_MS[event.reason] ?? REOPEN_MS);
                    }
                },
            });
            provider = opened;
            opened.attach();
            refresh = setInterval(() => {
                if (connected()) void present();
            }, first.refreshInMs);
            update({ doc, provider: opened });
        };

        const start = async () => {
            try {
                const first = await mint();
                if (!disposed) open(first);
            } catch (err) {
                if (disposed) return;
                if (refused(err)) {
                    stop(refusedAs(err));
                    return;
                }
                down();
                reopen = setTimeout(() => {
                    reopen = null;
                    void start();
                }, MINT_RETRY_MS);
            }
        };
        void start();

        return () => {
            disposed = true;
            release();
            doc.destroy();
        };
    }, [apiUrl, pageId, readOnlyModule]);

    useEffect(() => {
        state.provider?.setAwarenessField('idle', idle);
    }, [state.provider, idle]);

    return readOnlyModule ? STORED_ONLY : state;
}

/** Hands a page's or a canvas's connection up while it is open, so the page's view can show who else is here (A28c). */
export function useConnectionHandedUp({ status, provider }: Pick<PageCollaboration, 'status' | 'provider'>, onProvider?: (provider: HocuspocusProvider | null) => void): void {
    const here = status === 'connected' ? provider : null;
    useEffect(() => {
        onProvider?.(here);
        return () => onProvider?.(null);
    }, [onProvider, here]);
}
