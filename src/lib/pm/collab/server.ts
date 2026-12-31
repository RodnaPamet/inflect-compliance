/**
 * The PM module's collaboration server (Islestone module A25, A26a, A27a, A28c;
 * Islestone's `src/collab/server.ts`, sub-phases 4.1b, 4.1c, 4.1e and 4.3c, same
 * licensor; its ADR 0005 §6 and ADR 0015 §6 and §9, owner decisions 354, 357 to 363 and
 * 438).
 *
 * Hocuspocus 4 over Yjs, one instance (decision 359), documents in memory,
 * started by `scripts/collab.ts` as the `collab` service from the app image.
 * Two listeners:
 *
 *   - the PUBLIC WebSocket port Caddy routes `/collab` to (decision 358). The
 *     upgrade is refused (403) unless its `Origin` is one of the app's own,
 *     and past 30 upgrades a minute from one address (429). Every page
 *     connection then authenticates with a collaboration token (`./token.ts`):
 *     its MAC and age, the document name equal to the token's
 *     (`<tenantId>/page/<pageId>`), the connection caps, and
 *     `authorizeCollaboration`, which re-reads the session, the workspace's
 *     hold of PM, the membership and the page. A `read` connection is
 *     read-only: Hocuspocus applies none of its updates.
 *   - the PRIVATE HTTP port (`./internal-server.ts`): the app's HMAC-signed
 *     server-side writes and the healthcheck. Caddy never routes it.
 *
 * Staying authorised: the editor sends a fresh token every 45 seconds; each
 * refresh re-runs every check and may downgrade `write` to `read` (or back,
 * when the new token says `write`); a connection whose token is not refreshed
 * within its 60 seconds is closed by the sweep. Change notices
 * (`../live/notice-schema.ts`) re-check the connections they name at once.
 *
 * Untrusted content (ADR 0005 §6.7): a frame is bounded before authentication
 * (`maxPayload`); every message by size and rate per connection; awareness by
 * size and rate, its user rewritten to the connection's person with the name
 * the server read; the state's size on load and store (4 MB: past it the page
 * stops taking updates and its connections are told why); projections
 * validated on store.
 *
 * Who wrote what (A26a, `./attribution.ts`): each Yjs client id belongs to the
 * first person who sent it, an update writing as somebody else's is refused
 * (`forbidden`), and a mention is stored as the write of whoever typed it.
 *
 * Versions (A27a): a save or a restore through the private port asks the next
 * store to record a version (`requestVersion`); the store hook passes the
 * requests to the store path, which writes them in the store's own transaction,
 * and answers each with the version it wrote. A store that fails drops a save
 * (its caller answers 503) and keeps a restore's request for the next store,
 * because the restored content is already in the live document.
 *
 * Presence (A28c; Islestone's sub-phase 4.3c, its ADR 0005 §5, decisions 433 to
 * 436): an item's room is a document named `<tenantId>/item/<workItemId>`,
 * authenticated with a presence token and `authorizeItemPresence`, always
 * read-only. It is never loaded and never stored; content sent to it closes its
 * connection (`presence-only`); and each state keeps the user the server sets
 * and the client's `doing` and `idle`, nothing else. A page's "Here now" reads
 * the page's own awareness.
 *
 * Canvases (A29a; its sub-phase 4.2b, decisions 387 to 390): a page of kind
 * `CANVAS` keeps the same document name, token, caps and caret colours. Its
 * document is stored through the canvas schema (`storeCanvasContent`), which
 * leaves out and counts what it refuses; past the canvas's own caps nothing is
 * stored, its editors are told which (`canvas-full`) and closed, and the
 * document takes no more. Its awareness holds who, idle, a pointer and the
 * selected shapes, nothing else. A canvas stored under an older schema is carried
 * to this one when it is loaded, before any client syncs it (A30a,
 * `upgradeCanvasDoc`). It names nobody, and keeps versions as a text page does
 * (A30b, its decision 395).
 *
 * Logs carry page ids, sizes and reasons; never an update, a projection, a
 * name or a token.
 */
import type { IncomingMessage } from 'node:http';

import { Server, type Hocuspocus } from '@hocuspocus/server';
import * as Y from 'yjs';

import type { PageKind } from '@prisma/client';

import type { PageVersionRequest } from '@/app-layer/domain/pm/page-version';
import { storeCanvasContent, type CanvasStoreOutcome } from '@/app-layer/usecases/pm/canvas-content-store';
import { authorizeCollaboration, loadPageContentState } from '@/app-layer/usecases/pm/page-collaboration';
import { storePageContent } from '@/app-layer/usecases/pm/page-content-store';
import { authorizeItemPresence } from '@/app-layer/usecases/pm/work-item-presence';
import { logger } from '@/lib/observability/logger';
import { canvasPresenceState } from '@/lib/pm/canvas/presence';
import { canvasDropTotal } from '@/lib/pm/canvas/projection';
import { upgradeCanvasDoc } from '@/lib/pm/canvas/schema-upgrade';
import { pageOpTouchesAccess, type ChangeNotice } from '@/lib/pm/live/notice-schema';
import { PAGE_FRAGMENT } from '@/lib/pm/pages/schema';
import { statePageRevision } from '@/lib/pm/pages/schema-revision';

import { ClientClaims, mentionDelta, mentionNodesOf } from './attribution';
import { AuditWindow, COLLAB_LIMITS, ConnectionRate, ConnectionRegistry, WindowCounter } from './limits';
import { recordCanvasRecordsRefused, recordCanvasStoreRefused, recordCollabRefusal, recordCollabStore, startCollabConnectionsReporting } from './metrics';
import { itemPresenceState } from './presence';
import {
    COLLAB_TOKEN_TTL_MS,
    parseItemDocumentName,
    parsePageDocumentName,
    verifyCollabToken,
    verifyPresenceToken,
    type CollabAccess,
    type CollabTokenClaims,
    type PresenceTokenClaims,
} from './token';

/** Close events the editor reads (`src/components/pm/pages/editor/use-page-collaboration.ts`). */
export const CLOSE = {
    /** The token, the session, the membership or the page no longer admits the connection. */
    forbidden: { code: 4403, reason: 'forbidden' },
    /** The token was not refreshed in time. */
    expired: { code: 4401, reason: 'token-expired' },
    /** A message past its size or rate cap. */
    tooFast: { code: 4429, reason: 'rate-limited' },
    /** The page's state passed the cap: later changes are not saved. */
    tooLarge: { code: 4413, reason: 'page-too-large' },
    /** The server could not ask or load just now (its database): not a refusal, the client asks again. */
    tryAgain: { code: 4503, reason: 'try-again' },
    /** Content sent to an item's presence room, which carries presence only (A28c). */
    presenceOnly: { code: 4400, reason: 'presence-only' },
} as const;

/** What a page connection carries (Hocuspocus's context). */
export interface PageConnectionContext {
    kind: 'page';
    tenantId: string;
    pageId: string;
    userId: string;
    socketId: string;
    /** Mutable: Hocuspocus copies the context object once, so refreshes write here. */
    state: {
        claims: CollabTokenClaims;
        access: CollabAccess;
        expiresAt: number;
        displayName: string;
        rate: ConnectionRate;
        awarenessClientId: number | null;
    };
}

/** What a connection to an item's presence room carries (A28c). */
export interface ItemConnectionContext {
    kind: 'item';
    tenantId: string;
    workItemId: string;
    userId: string;
    socketId: string;
    state: {
        claims: PresenceTokenClaims;
        expiresAt: number;
        displayName: string;
        /** The item's project, as the last authorisation read it (its deletion re-checks the room). */
        projectId: string;
        rate: ConnectionRate;
        awarenessClientId: number | null;
    };
}

/** What the server-side write path's direct connection carries. */
export interface DirectConnectionContext {
    kind: 'direct';
    tenantId: string;
    pageId: string;
    userId: string;
}

type PersonContext = PageConnectionContext | ItemConnectionContext;
type Context = PersonContext | DirectConnectionContext;

export interface CollabServerOptions {
    /** The app's origins; an upgrade with any other `Origin` is refused. */
    allowedOrigins: readonly string[];
    /** The public port (`listen()` without an argument uses it; 0 picks a free one, for tests). */
    port?: number;
    /** Debounce and its ceiling for stores (Hocuspocus's defaults: 2 s and 10 s). */
    debounceMs?: number;
    maxDebounceMs?: number;
    /** How often the sweep closes connections whose token lapsed. */
    sweepMs?: number;
    /** WebSocket upgrades per IP address per minute (a test's own; Islestone's 30 otherwise). */
    upgradesPerIpPerMinute?: number;
    now?: () => number;
}

/** What became of a version a person asked for (A27a). */
export interface VersionOutcome {
    /** False when the store that was to record it failed. */
    stored: boolean;
    version: { id: string; number: number } | null;
}

interface DocState {
    /** Set when the document is loaded: whose schema it is stored through. */
    kind: PageKind;
    contributors: Set<string>;
    lastVector: Uint8Array | null;
    overCap: boolean;
    /** Which person each Yjs client id belongs to (A26a). */
    claims: ClientClaims;
    /** The person mention nodes the last store (or the load) saw. */
    seenMentions: Set<string>;
    /** Versions asked for and not yet stored (A27a). */
    pending: Array<{ request: PageVersionRequest; resolve: (outcome: VersionOutcome) => void }>;
}

/** Tell whoever asked for a version what the store that ran made of it. */
function answerPending(pending: DocState['pending'], outcome: Pick<CanvasStoreOutcome, 'stored' | 'versions'>): void {
    pending.forEach((p, i) => {
        const version = outcome.versions.find((v) => v.request === i);
        p.resolve({ stored: outcome.stored, version: version ? { id: version.id, number: version.number } : null });
    });
}

function connectionKey(socketId: string, documentName: string): string {
    return `${socketId}|${documentName}`;
}

/** The client address: the first `X-Forwarded-For` entry Caddy sets from the connection, else the socket's. */
export function clientAddress(request: IncomingMessage): string {
    const forwarded = request.headers['x-forwarded-for'];
    const first = (Array.isArray(forwarded) ? forwarded[0] : forwarded)?.split(',')[0]?.trim();
    return first || request.socket.remoteAddress || 'unknown';
}

/** Answer an upgrade with a status and close it: Hocuspocus stops on a rejection and rethrows only a truthy one. */
function refuseUpgrade(socket: { write: (s: string) => void; destroy: () => void }, status: 403 | 429, reason: string): Promise<never> {
    recordCollabRefusal(reason);
    socket.write(`HTTP/1.1 ${status} ${status === 403 ? 'Forbidden' : 'Too Many Requests'}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    socket.destroy();
    return Promise.reject(null);
}

function deny(metric: string, close: { code: number; reason: string } = { code: CLOSE.forbidden.code, reason: 'permission-denied' }): Error & { reason: string } {
    recordCollabRefusal(metric);
    return Object.assign(new Error(close.reason), close);
}

/** Refuse a token that does not verify: a lapsed one can be replaced, so the client is told so; any other is final. */
function denyToken(metric: string, reason: string): Error & { reason: string } {
    return deny(`${metric}_${reason.toLowerCase()}`, reason === 'EXPIRED' ? CLOSE.expired : undefined);
}

/** Run a read the connection waits for. Its failure (the database) is no answer about the person, so it is never told as one. */
async function asked<T>(metric: string, id: { pageId: string } | { workItemId: string }, read: () => Promise<T>): Promise<T> {
    try {
        return await read();
    } catch (err) {
        logger.warn('pm collab: a read failed; the client is asked to try again', { component: 'pm-collab', ...id, read: metric, error: err instanceof Error ? err.name : 'unknown' });
        throw deny(metric, CLOSE.tryAgain);
    }
}

function isPage(context: unknown): context is PageConnectionContext {
    return !!context && typeof context === 'object' && (context as { kind?: unknown }).kind === 'page';
}

function isItem(context: unknown): context is ItemConnectionContext {
    return !!context && typeof context === 'object' && (context as { kind?: unknown }).kind === 'item';
}

/** A person's connection: a page's or an item's presence room (never the direct connection). */
function isPerson(context: unknown): context is PersonContext {
    return isPage(context) || isItem(context);
}

/** Does an update carry content: any struct or any deletion? An unreadable one does. */
function carriesContent(update: Uint8Array): boolean {
    try {
        const { structs, ds } = Y.decodeUpdate(update);
        return structs.length > 0 || ds.clients.size > 0;
    } catch {
        return true;
    }
}

function sameBytes(a: Uint8Array | null, b: Uint8Array): boolean {
    return !!a && a.byteLength === b.byteLength && a.every((v, i) => v === b[i]);
}

/**
 * A colour for a person's caret, from their id (never chosen by a client): one
 * hue in 360 at 70% saturation and 45% lightness, as `#rrggbb`, the only form
 * the caret plugin accepts (it appends an alpha to it for a selection).
 */
export function caretColour(userId: string): string {
    let h = 0;
    for (const ch of userId) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    const channel = (n: number) => {
        const k = (n + (h % 360) / 30) % 12;
        return Math.round(255 * (0.45 - 0.315 * Math.max(-1, Math.min(k - 3, 9 - k, 1))))
            .toString(16)
            .padStart(2, '0');
    };
    return `#${channel(0)}${channel(8)}${channel(4)}`;
}

export interface CollabServer {
    server: Server<Context>;
    hocuspocus: Hocuspocus<Context>;
    /** Re-check the connections a notice names (the Redis subscriber calls this). */
    handleNotice(tenantId: string, notice: ChangeNotice): Promise<void>;
    /** Close the connections whose token lapsed (the sweep calls this). */
    sweep(): void;
    /**
     * Ask the next store of an open document to record a version (A27a). The
     * caller makes that store happen at once; the promise settles when it ran.
     */
    requestVersion(documentName: string, request: PageVersionRequest): Promise<VersionOutcome>;
    /** Who changed the open document since its last store (A27a). */
    editorsOf(documentName: string): string[];
    /** Is an open document past a cap, so that it takes no further change (A29a)? */
    isOverCap(documentName: string): boolean;
    /** Stop: no new upgrades, store what is pending, close every connection. */
    stop(): Promise<void>;
}

export function createCollabServer(options: CollabServerOptions): CollabServer {
    const now = options.now ?? Date.now;
    const upgrades = new WindowCounter(options.upgradesPerIpPerMinute ?? COLLAB_LIMITS.upgradesPerIpPerMinute, 60_000);
    const registry = new ConnectionRegistry();
    const auditWindow = new AuditWindow();
    const docs = new Map<string, DocState>();
    const docState = (name: string): DocState => {
        let s = docs.get(name);
        if (!s) {
            s = { kind: 'TEXT', contributors: new Set(), lastVector: null, overCap: false, claims: new ClientClaims(), seenMentions: new Set(), pending: [] };
            docs.set(name, s);
        }
        return s;
    };
    let sweepTimer: NodeJS.Timeout | null = null;
    startCollabConnectionsReporting(() => ({ page: registry.count('page'), item: registry.count('item') }));

    async function reauthorize(connection: { context: unknown; readOnly: boolean; close: (e?: { code: number; reason: string }) => void; sendStateless: (p: string) => void }): Promise<void> {
        const context = connection.context;
        if (isItem(context)) {
            const result = await authorizeItemPresence(context.state.claims);
            if (!result.ok) {
                recordCollabRefusal(`item_revoked_${result.reason.toLowerCase()}`);
                connection.close(CLOSE.forbidden);
                return;
            }
            context.state.displayName = result.displayName;
            context.state.projectId = result.projectId;
            return;
        }
        if (!isPage(context)) return;
        const result = await authorizeCollaboration(context.state.claims);
        if (!result.ok) {
            recordCollabRefusal(`revoked_${result.reason.toLowerCase()}`);
            connection.close(CLOSE.forbidden);
            return;
        }
        applyAccess(connection, context, result.access);
    }

    function applyAccess(connection: { readOnly: boolean; sendStateless: (p: string) => void }, context: PageConnectionContext, access: CollabAccess): void {
        const changed = context.state.access !== access;
        context.state.access = access;
        connection.readOnly = access === 'read';
        if (changed) connection.sendStateless(JSON.stringify({ type: 'access', access }));
    }

    /** An item's presence room: its token, its name, the caps, then the item's authorisation. */
    async function authenticateItem(
        token: string,
        room: { tenantId: string; workItemId: string },
        socketId: string,
        connectionConfig: { readOnly: boolean },
    ): Promise<ItemConnectionContext> {
        const checked = verifyPresenceToken(token, now());
        if (!checked.ok) throw denyToken('item_token', checked.reason);
        const claims = checked.claims;
        // A name alone grants nothing: the token must name it.
        if (room.tenantId !== claims.tenantId || room.workItemId !== claims.workItemId) throw deny('item_token_document');
        const capped = registry.refusal(claims.tenantId, claims.userId);
        if (capped) throw deny(capped.toLowerCase());
        const result = await asked('item_auth_failed', { workItemId: claims.workItemId }, () => authorizeItemPresence(claims));
        if (!result.ok) throw deny(`item_auth_${result.reason.toLowerCase()}`);
        // A room takes no content from anyone.
        connectionConfig.readOnly = true;
        return {
            kind: 'item',
            tenantId: claims.tenantId,
            workItemId: claims.workItemId,
            userId: claims.userId,
            socketId,
            state: {
                claims,
                expiresAt: claims.issuedAt + COLLAB_TOKEN_TTL_MS,
                displayName: result.displayName,
                projectId: result.projectId,
                rate: new ConnectionRate(now()),
                awarenessClientId: null,
            },
        };
    }

    async function refreshItem(token: string, context: ItemConnectionContext): Promise<void> {
        const checked = verifyPresenceToken(token, now());
        if (!checked.ok) throw denyToken('item_refresh', checked.reason);
        const claims = checked.claims;
        if (claims.tenantId !== context.tenantId || claims.workItemId !== context.workItemId || claims.userId !== context.userId) {
            throw deny('item_refresh_identity');
        }
        const result = await asked('item_refresh_failed', { workItemId: claims.workItemId }, () => authorizeItemPresence(claims));
        if (!result.ok) throw deny(`item_refresh_${result.reason.toLowerCase()}`);
        context.state.claims = claims;
        context.state.expiresAt = claims.issuedAt + COLLAB_TOKEN_TTL_MS;
        context.state.displayName = result.displayName;
        context.state.projectId = result.projectId;
    }

    /** The store hook's canvas branch (A29a): the state is within the page's cap; the canvas's own caps are the store path's. */
    async function storeCanvas(input: {
        tenantId: string;
        pageId: string;
        document: { getConnections: () => Array<{ sendStateless: (p: string) => void; close: (e?: { code: number; reason: string }) => void }> };
        s: DocState;
        state: Uint8Array;
        vector: Uint8Array;
        contributors: readonly string[];
        /** The versions asked for since the last store, and what answers them when this one fails. */
        pending: DocState['pending'];
        failPending: () => void;
        contentChanged: boolean;
        started: number;
    }): Promise<void> {
        const { pageId, s, state, contributors, pending } = input;
        const due = auditWindow.takeDue(pageId, [...contributors], now());
        const stored = (outcome: 'stored' | 'refused' | 'failed') => recordCollabStore({ outcome, durationMs: now() - input.started, stateBytes: state.byteLength });
        try {
            const outcome = await storeCanvasContent({
                tenantId: input.tenantId,
                pageId,
                state,
                auditFor: due,
                contributors,
                versionRequests: pending.map((p) => p.request),
                contentChanged: input.contentChanged,
            });
            if (outcome.over) {
                input.failPending();
                auditWindow.release(pageId, due);
                s.overCap = true;
                recordCollabRefusal(`canvas_${outcome.over.cap}`);
                recordCanvasStoreRefused(outcome.over.cap);
                stored('refused');
                logger.warn('pm collab: a canvas is past a cap; not stored', { component: 'pm-collab', pageId, ...outcome.over });
                for (const connection of input.document.getConnections()) {
                    connection.sendStateless(JSON.stringify({ type: 'canvas-full', ...outcome.over }));
                    connection.close(CLOSE.tooLarge);
                }
                return;
            }
            answerPending(pending, outcome);
            s.lastVector = input.vector;
            for (const c of contributors) s.contributors.delete(c);
            stored(outcome.stored ? 'stored' : 'refused');
            if (canvasDropTotal(outcome.drops) > 0) {
                for (const [reason, count] of Object.entries(outcome.drops)) recordCanvasRecordsRefused(reason, count);
                logger.info('pm collab: stored a canvas without the records the schema refused', { component: 'pm-collab', pageId, ...outcome.drops });
            }
        } catch (err) {
            input.failPending();
            auditWindow.release(pageId, due);
            stored('failed');
            logger.error('pm collab: a canvas store failed', { component: 'pm-collab', pageId, error: err instanceof Error ? err.message : String(err) });
            throw err;
        }
    }

    const server = new Server<Context>({
        name: 'inflect-pm-collab',
        port: options.port ?? 1234,
        quiet: true,
        stopOnSignals: false,
        debounce: options.debounceMs ?? 2_000,
        maxDebounce: options.maxDebounceMs ?? 10_000,
        // A frame past the cap is refused by the socket server, before authentication.
        websocketOptions: { maxPayload: COLLAB_LIMITS.messageBytes },
        maxUnauthenticatedQueueSize: COLLAB_LIMITS.messageBytes,

        async onUpgrade({ request, socket }) {
            if (!request.headers.origin || !options.allowedOrigins.includes(request.headers.origin)) return refuseUpgrade(socket, 403, 'origin');
            if (!upgrades.hit(clientAddress(request), now())) return refuseUpgrade(socket, 429, 'upgrade_rate');
        },

        async onRequest({ response }) {
            // The public port speaks WebSocket only.
            response.writeHead(404, { 'Content-Type': 'text/plain' });
            response.end('Not found');
            return Promise.reject(null);
        },

        async onAuthenticate({ token, documentName, connectionConfig, socketId }) {
            const room = parseItemDocumentName(documentName);
            if (room) return authenticateItem(token, room, socketId, connectionConfig);
            const checked = verifyCollabToken(token, now());
            if (!checked.ok) throw denyToken('token', checked.reason);
            const claims = checked.claims;
            const named = parsePageDocumentName(documentName);
            // A name alone grants nothing: the token must name it (ADR 0005 §6.2).
            if (!named || named.tenantId !== claims.tenantId || named.pageId !== claims.pageId) throw deny('token_document');
            const capped = registry.refusal(claims.tenantId, claims.userId);
            if (capped) throw deny(capped.toLowerCase());
            const result = await asked('auth_failed', { pageId: claims.pageId }, () => authorizeCollaboration(claims));
            if (!result.ok) throw deny(`auth_${result.reason.toLowerCase()}`);
            connectionConfig.readOnly = result.access === 'read';
            const context: PageConnectionContext = {
                kind: 'page',
                tenantId: claims.tenantId,
                pageId: claims.pageId,
                userId: claims.userId,
                socketId,
                state: {
                    claims,
                    access: result.access,
                    expiresAt: claims.issuedAt + COLLAB_TOKEN_TTL_MS,
                    displayName: result.displayName,
                    rate: new ConnectionRate(now()),
                    awarenessClientId: null,
                },
            };
            return context;
        },

        async connected({ context, documentName, socketId }) {
            if (isPerson(context)) registry.add(connectionKey(socketId, documentName), context.tenantId, context.userId, context.kind);
        },

        async onDisconnect({ documentName, socketId }) {
            registry.remove(connectionKey(socketId, documentName));
        },

        async onTokenSync({ token, connection }) {
            const context = connection.context;
            if (isItem(context)) return refreshItem(token, context);
            if (!isPage(context)) return;
            const checked = verifyCollabToken(token, now());
            if (!checked.ok) throw denyToken('refresh', checked.reason);
            const claims = checked.claims;
            if (claims.tenantId !== context.tenantId || claims.pageId !== context.pageId || claims.userId !== context.userId) {
                throw deny('refresh_identity');
            }
            const result = await asked('refresh_failed', { pageId: claims.pageId }, () => authorizeCollaboration(claims));
            if (!result.ok) throw deny(`refresh_${result.reason.toLowerCase()}`);
            context.state.claims = claims;
            context.state.expiresAt = claims.issuedAt + COLLAB_TOKEN_TTL_MS;
            context.state.displayName = result.displayName;
            applyAccess(connection, context, result.access);
        },

        async onLoadDocument({ document, documentName }) {
            // A presence room is never loaded from the database: it starts, and stays, empty.
            if (parseItemDocumentName(documentName)) return document;
            const named = parsePageDocumentName(documentName);
            if (!named) throw deny('document_name');
            const { state, stateBytes, kind } = await asked('load_failed', { pageId: named.pageId }, () => loadPageContentState(named.tenantId, named.pageId));
            if (stateBytes > COLLAB_LIMITS.stateBytes || (state && state.byteLength > COLLAB_LIMITS.stateBytes)) {
                logger.warn('pm collab: a stored page state is past the cap; not loaded', { component: 'pm-collab', pageId: named.pageId, stateBytes });
                throw deny('state_too_large');
            }
            // A text page says which schema it is at before any client syncs it, so an older editor never opens it for writing.
            if (kind === 'TEXT') statePageRevision(document);
            if (state) Y.applyUpdate(document, state);
            if (kind === 'CANVAS') upgradeCanvasDoc(document);
            const s = docState(documentName);
            s.kind = kind;
            s.lastVector = Y.encodeStateVector(document);
            // The server's own document writes for nobody (the direct connection, decision
            // 361); the mentions already stored were recorded when they were written.
            s.claims.reserve(document.clientID);
            if (kind === 'TEXT') s.seenMentions = new Set(mentionNodesOf(document.getXmlFragment(PAGE_FRAGMENT)).map((n) => n.key));
            return document;
        },

        async beforeHandleMessage({ connection, update }) {
            const context = connection.context;
            // Per document on a socket (decision 438): each document's connection holds its own rates.
            if (!isPerson(context)) return;
            const refusal = context.state.rate.message(update.byteLength, now());
            if (refusal) {
                recordCollabRefusal(refusal.toLowerCase());
                throw { ...CLOSE.tooFast };
            }
        },

        async beforeSync({ connection, type, documentName, document, payload }) {
            if (type !== 1 && type !== 2) return;
            // A presence room carries no content: an empty sync answer passes, anything else closes the connection.
            if (isItem(connection.context)) {
                if (!carriesContent(payload)) return;
                recordCollabRefusal('presence_only');
                throw { ...CLOSE.presenceOnly };
            }
            // A read-only connection's content is never applied, so it is not refused for the page's size and claims nothing.
            if (connection.readOnly) return;
            const s = docState(documentName);
            // Sync step 2 and updates carry content; refuse them once the page is past the cap.
            if (s.overCap) {
                recordCollabRefusal('state_too_large');
                throw { ...CLOSE.tooLarge };
            }
            // Nobody writes as someone else (decision 129): the structs this update adds
            // come from client ids that are unclaimed or the connection's person's.
            const context = connection.context;
            if (!isPage(context)) return;
            if (!s.claims.admit(document, payload, context.userId).ok) {
                recordCollabRefusal('client_claimed');
                throw { ...CLOSE.forbidden };
            }
        },

        async beforeHandleAwareness({ context, documentName, states, removedClients }) {
            if (!isPerson(context)) return;
            if (!context.state.rate.awarenessUpdate(now())) {
                // Past its rate the update is dropped, never the connection closed: an
                // awareness flood costs a client its presence updates, not its edits
                // (decision 362's "the update refused"). A removal still passes.
                recordCollabRefusal('awareness_rate');
                states.clear();
            }
            for (const [clientId, state] of states) {
                // One awareness client per connection: the first it uses. Another's is dropped.
                context.state.awarenessClientId ??= clientId;
                if (clientId !== context.state.awarenessClientId || JSON.stringify(state).length > COLLAB_LIMITS.awarenessBytes) {
                    recordCollabRefusal('awareness_state');
                    states.delete(clientId);
                    continue;
                }
                // A person cannot appear as someone else: the user is the connection's,
                // named as the server read it (ADR 0005 §5).
                const user = { id: context.userId, name: context.state.displayName, color: caretColour(context.userId) };
                // An item's state is who, what they are doing and whether they are idle; nothing else (decision 435).
                if (isItem(context)) states.set(clientId, itemPresenceState(state, user));
                else if (docState(documentName).kind === 'CANVAS') states.set(clientId, canvasPresenceState(state, user));
                else state.user = user;
            }
            for (const clientId of removedClients) {
                if (clientId !== context.state.awarenessClientId) removedClients.delete(clientId);
            }
        },

        async onChange({ documentName, context }) {
            const userId = (context as Context | undefined)?.userId;
            if (userId) docState(documentName).contributors.add(userId);
        },

        async onStoreDocument({ document, documentName }) {
            // A presence room is never stored: its name is not a page's.
            const named = parsePageDocumentName(documentName);
            if (!named) return;
            const s = docState(documentName);
            const started = now();
            const vector = Y.encodeStateVector(document);
            const unchanged = sameBytes(s.lastVector, vector);
            const pending = s.pending.splice(0);
            // A save is dropped when its store fails (its caller answers 503); a restore's request waits
            // for the next store, since the restored content is already in the document.
            const failPending = () => {
                s.pending.unshift(...pending.filter((p) => p.request.origin === 'BEFORE_RESTORE'));
                for (const p of pending) p.resolve({ stored: false, version: null });
            };
            if (unchanged && s.contributors.size === 0 && pending.length === 0) {
                recordCollabStore({ outcome: 'unchanged', durationMs: 0, stateBytes: 0 });
                return;
            }
            const state = Y.encodeStateAsUpdate(document);
            if (state.byteLength > COLLAB_LIMITS.stateBytes) {
                failPending();
                s.overCap = true;
                recordCollabRefusal('state_too_large');
                recordCollabStore({ outcome: 'refused', durationMs: now() - started, stateBytes: state.byteLength });
                logger.warn('pm collab: page state past the cap; not stored', { component: 'pm-collab', pageId: named.pageId, stateBytes: state.byteLength });
                for (const connection of document.getConnections()) connection.close(CLOSE.tooLarge);
                return;
            }
            const contributors = [...s.contributors];
            // A deletion alone leaves the state vector as it was, so its editor says it (Islestone reads the vector only).
            const contentChanged = !unchanged || contributors.length > 0;
            if (s.kind === 'CANVAS') {
                await storeCanvas({ ...named, document, s, state, vector, contributors, pending, failPending, contentChanged, started });
                return;
            }
            const due = auditWindow.takeDue(named.pageId, contributors, now());
            const mentions = mentionDelta(document.getXmlFragment(PAGE_FRAGMENT), s.seenMentions, s.claims);
            try {
                const outcome = await storePageContent({
                    tenantId: named.tenantId,
                    pageId: named.pageId,
                    state,
                    auditFor: due,
                    mentions: { named: mentions.named, added: mentions.added },
                    contributors,
                    versionRequests: pending.map((p) => p.request),
                    contentChanged,
                });
                answerPending(pending, outcome);
                // A content that did not project records nobody: its new mentions are asked again by the next store.
                if (outcome.projected) s.seenMentions = mentions.seen;
                s.lastVector = vector;
                for (const c of contributors) s.contributors.delete(c);
                recordCollabStore({ outcome: outcome.stored ? 'stored' : 'refused', durationMs: now() - started, stateBytes: state.byteLength });
                const dropped = outcome.drops.nodes + outcome.drops.marks + outcome.drops.attributes + outcome.drops.links;
                if (!outcome.projected || dropped > 0) {
                    logger.info('pm collab: stored with content the schema refused', {
                        component: 'pm-collab',
                        pageId: named.pageId,
                        projected: outcome.projected,
                        ...outcome.drops,
                    });
                }
            } catch (err) {
                failPending();
                auditWindow.release(named.pageId, due);
                recordCollabStore({ outcome: 'failed', durationMs: now() - started, stateBytes: state.byteLength });
                logger.error('pm collab: store failed', { component: 'pm-collab', pageId: named.pageId, error: err instanceof Error ? err.message : String(err) });
                throw err;
            }
        },

        async afterUnloadDocument({ documentName }) {
            docs.delete(documentName);
        },
    });

    const hocuspocus = server.hocuspocus;

    /** Can this notice take the connection's access away? Every other kind is the live views'. */
    function noticeTouches(notice: ChangeNotice, context: PersonContext): boolean {
        if (notice.kind === 'access') return context.userId === notice.userId;
        if (isPage(context)) return notice.kind === 'page' && pageOpTouchesAccess(notice.op) && context.pageId === notice.pageId;
        // An item's room: its item deleted, or moved to another project, which may be closed to them; or its project deleted.
        if (notice.kind === 'workItem') return context.workItemId === notice.id && (notice.op === 'delete' || notice.fromProjectId !== undefined);
        return notice.kind === 'project' && notice.op === 'delete' && context.state.projectId === notice.id;
    }

    async function handleNotice(tenantId: string, notice: ChangeNotice): Promise<void> {
        const pending: Promise<void>[] = [];
        for (const document of hocuspocus.documents.values()) {
            if ((parsePageDocumentName(document.name) ?? parseItemDocumentName(document.name))?.tenantId !== tenantId) continue;
            for (const connection of document.getConnections()) {
                const context = connection.context;
                if (!isPerson(context) || !noticeTouches(notice, context)) continue;
                pending.push(reauthorize(connection).catch((err) => {
                    logger.warn('pm collab: a notice re-check failed; the token refresh is the backstop', { component: 'pm-collab', error: err instanceof Error ? err.message : String(err) });
                }));
            }
        }
        await Promise.all(pending);
    }

    function sweep(): void {
        const t = now();
        for (const document of hocuspocus.documents.values()) {
            for (const connection of document.getConnections()) {
                const context = connection.context;
                if (isPerson(context) && t > context.state.expiresAt) {
                    recordCollabRefusal('token_lapsed');
                    connection.close(CLOSE.expired);
                }
            }
        }
    }

    sweepTimer = setInterval(sweep, options.sweepMs ?? 5_000);
    sweepTimer.unref();

    async function stop(): Promise<void> {
        if (sweepTimer) clearInterval(sweepTimer);
        sweepTimer = null;
        await server.destroy();
    }

    function requestVersion(documentName: string, request: PageVersionRequest): Promise<VersionOutcome> {
        return new Promise((resolve) => {
            docState(documentName).pending.push({ request, resolve });
        });
    }

    function editorsOf(documentName: string): string[] {
        return [...(docs.get(documentName)?.contributors ?? [])];
    }

    function isOverCap(documentName: string): boolean {
        return docs.get(documentName)?.overCap ?? false;
    }

    return { server, hocuspocus, handleNotice, sweep, stop, requestVersion, editorsOf, isOverCap };
}
