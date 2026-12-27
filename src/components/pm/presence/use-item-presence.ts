'use client';

/**
 * An item's presence room, joined while its detail (page or sheet) is open
 * (Islestone module A28c; Islestone's `use-item-presence.ts`, sub-phase 4.3c,
 * same licensor; its owner decisions 433 to 436).
 *
 * Mints a presence token (`POST /pm/work-items/:id/presence-token`), opens the
 * room `<tenantId>/item/<itemId>` on the tab's one socket to the collaboration
 * server, presents a fresh token every 45 seconds over the open socket, and
 * publishes only `doing` and `idle`: the server sets who the person is and keeps
 * nothing else (decision 435). The room's document carries no content and is
 * never written to. It answers the people "Here now" shows, never the viewer.
 *
 * A refusal (the item is gone or no longer readable, the person was removed, the
 * session ended) leaves the room for good and shows nobody. What is not one (a
 * lapsed token, a rate, a server or an app that did not answer) joins again after
 * a pause, with a fresh token and an empty room: there is nothing to keep. While the
 * workspace may only read the module nobody is given a token, so none is asked for.
 */
import { HocuspocusProvider, WebSocketStatus } from '@hocuspocus/provider';
import { useEffect, useState } from 'react';
import * as Y from 'yjs';

import type { HereNowPeople, PresenceDoing } from '@/lib/pm/collab/presence';
import { acquireCollabSocket, releaseCollabSocket } from '@/lib/pm/collab/shared-socket';
import { useTabIdle } from '@/lib/pm/collab/use-tab-idle';
import { ApiClientError, pmSend } from '@/lib/pm/data/api-client';
import type { PresenceToken } from '@/lib/pm/work-items/presence-token';
import { useCurrentUserId, useModuleIsReadOnly, useTenantApiUrl } from '@/lib/tenant-context-provider';

import { usePeopleHere } from './use-people-here';

/** The close reasons after which the room stays left (`CLOSE` in `src/lib/pm/collab/server.ts`). */
const FOREVER = new Set(['forbidden', 'permission-denied', 'presence-only']);
/** Joined again after this long. */
export const REJOIN_MS = 5_000;
/** Awareness is the room's only traffic: a burst goes as its latest state. */
const FLUSH_DELAY_MS = 250;

/** An item the person cannot read, a key they lack, or no sign-in session; a rate limit or the network is not an answer. */
const refused = (err: unknown): boolean => err instanceof ApiClientError && err.status < 500 && err.status !== 429;

export function useItemPresence(workItemId: string, doing: PresenceDoing): HereNowPeople {
    const apiUrl = useTenantApiUrl();
    const viewerUserId = useCurrentUserId();
    const idle = useTabIdle();
    const readOnlyModule = useModuleIsReadOnly('PM');
    const [joined, setJoined] = useState<HocuspocusProvider | null>(null);

    useEffect(() => {
        if (readOnlyModule) return;
        let disposed = false;
        let leave: (() => void) | null = null;
        let rejoin: ReturnType<typeof setTimeout> | null = null;
        const mint = () => pmSend<PresenceToken>('POST', apiUrl(`/pm/work-items/${encodeURIComponent(workItemId)}/presence-token`));
        const again = () => {
            if (disposed || rejoin) return;
            rejoin = setTimeout(() => {
                rejoin = null;
                void join();
            }, REJOIN_MS);
        };

        const enter = (first: PresenceToken) => {
            let pending: string | null = first.token;
            const socket = acquireCollabSocket();
            const doc = new Y.Doc();
            let gone = false;
            const connected = () => !gone && socket.status === WebSocketStatus.Connected;
            const exit = () => {
                if (gone) return;
                gone = true;
                leave = null;
                clearInterval(refresh);
                room.destroy();
                doc.destroy();
                releaseCollabSocket();
                if (!disposed) setJoined(null);
            };
            /** The server or the token route ended it: for good, or until the next try. */
            const ended = (forGood: boolean) => {
                if (gone) return;
                exit();
                if (!forGood) again();
            };
            const fresh = async (): Promise<string | null> => {
                try {
                    return (await mint()).token;
                } catch (err) {
                    ended(refused(err));
                    return null;
                }
            };
            const room: HocuspocusProvider = new HocuspocusProvider({
                websocketProvider: socket,
                name: first.documentName,
                document: doc,
                flushDelay: FLUSH_DELAY_MS,
                // Asked at every connect: the first presents the token already minted.
                token: async () => {
                    const token = pending ?? (await fresh());
                    pending = null;
                    // `fresh` has already left the room.
                    if (token === null) throw new Error('no presence token');
                    return token;
                },
                onAuthenticationFailed: ({ reason }) => ended(FOREVER.has(reason)),
                onClose: ({ event }) => {
                    // A socket that went down opens the room itself when it returns.
                    if (FOREVER.has(event.reason)) ended(true);
                    else if (connected()) ended(false);
                },
            });
            const refresh = setInterval(() => {
                if (!connected()) return;
                void fresh().then((token) => {
                    if (!token || !connected()) return undefined;
                    pending = token;
                    return room.sendToken();
                });
            }, first.refreshInMs);
            leave = exit;
            room.attach();
            setJoined(room);
        };

        const join = async () => {
            try {
                const first = await mint();
                if (!disposed) enter(first);
            } catch (err) {
                if (!refused(err)) again();
            }
        };
        void join();

        return () => {
            disposed = true;
            if (rejoin) clearTimeout(rejoin);
            leave?.();
        };
    }, [apiUrl, workItemId, readOnlyModule]);

    // What the person is doing and whether they are idle: the only fields this side sends.
    useEffect(() => {
        joined?.awareness?.setLocalState({ doing, idle });
    }, [joined, doing, idle]);

    return usePeopleHere(joined, viewerUserId, true);
}
