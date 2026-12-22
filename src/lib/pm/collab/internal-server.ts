/**
 * The PM collaboration server's private HTTP port (Islestone module A25, A27a;
 * Islestone's `src/collab/internal-server.ts`, sub-phases 4.1b and 4.1e, same
 * licensor; its ADR 0005 §6.6 and owner decision 361). On the compose network only;
 * Caddy never routes it.
 *
 *   GET  /healthz                         liveness and counts (the container's healthcheck)
 *   POST /internal/pages/:pageId/apply    a signed server-side write (`./internal.ts`)
 *
 * An apply is refused unless its signature verifies and is fresh (401), its
 * body parses and names the page in the path (400), and the acting person
 * may still edit the page (`authorizeServerWrite`, 403). It is then applied
 * through a direct connection as that person, in one Yjs transaction, and
 * stored before the response: live editors see it at once, and the next store
 * keeps it. Content that does not project over the page schema is a 400 and
 * changes nothing.
 *
 * Versions (A27a): `saveVersion` asks the store the disconnect runs to record a
 * saved version of the live content, and answers it (503 when that store
 * failed). `restoreVersion` reads the version as the person restoring (404 when
 * the page holds no such version), takes the live content's projection,
 * replaces it with the version's in one Yjs transaction, and asks the store to
 * record a before-restore version of what it replaced. It answers `stored:
 * false` when the store failed: the restored content is in the live document,
 * and the next store records the version.
 *
 * A canvas (A29a) takes its operation set (`../canvas/operations.ts`; its
 * decision 397), applied whole in one transaction or refused whole (422 with
 * the reason), and never a text; a text page never takes one (400 `kind`). Its
 * versions are saved and restored as a text page's (A30b, its decision 395): a
 * restore writes the version's records over the live ones in one transaction
 * (`../canvas/restore.ts`), and the version recorded before it keeps what the
 * canvas held. A canvas past a cap takes nothing (422). Both are checked against
 * the canvas's own kind (A34d): an operation it does not admit is a 422 `KIND`.
 */
import { createServer, type IncomingMessage, type Server as HttpServer, type ServerResponse } from 'node:http';

import * as Y from 'yjs';

import { EMPTY_PAGE_CONTENT_JSON } from '@/app-layer/domain/pm/page-version';
import { authorizeServerWrite, loadPageVersionForRestore } from '@/app-layer/usecases/pm/page-collaboration';
import { logger } from '@/lib/observability/logger';
import type { CanvasKind } from '@/lib/pm/canvas/kind';
import { applyCanvasOperations, type CanvasOperation } from '@/lib/pm/canvas/operations';
import { projectCanvasDoc } from '@/lib/pm/canvas/projection';
import { applyCanvasRestore, canvasVersionRecords } from '@/lib/pm/canvas/restore';
import { projectDoc, replaceDocContent } from '@/lib/pm/pages/projection';

import {
    INTERNAL_MAX_BODY_BYTES,
    INTERNAL_SIGNATURE_HEADER,
    INTERNAL_TIMESTAMP_HEADER,
    PageChangeSchema,
    verifyInternalRequest,
} from './internal';
import { recordCollabRefusal } from './metrics';
import type { CollabServer, DirectConnectionContext, VersionOutcome } from './server';
import { pageDocumentName } from './token';

/** What `authorizeServerWrite` answers for a person who may change the page. */
type Authorized = NonNullable<Awaited<ReturnType<typeof authorizeServerWrite>>>;

function send(res: ServerResponse, status: number, body: Record<string, unknown>): void {
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(body));
}

/** The request's body as text, refused past the cap without reading the rest. */
function readBody(req: IncomingMessage): Promise<string | null> {
    return new Promise((resolve, reject) => {
        const chunks: Buffer[] = [];
        let size = 0;
        req.on('data', (chunk: Buffer) => {
            size += chunk.byteLength;
            if (size > INTERNAL_MAX_BODY_BYTES) {
                resolve(null);
                req.destroy();
                return;
            }
            chunks.push(chunk);
        });
        req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
        req.on('error', reject);
    });
}

/** Record a saved version of the live content: the store the disconnect runs writes it. */
async function saveVersion(collab: CollabServer, res: ServerResponse, context: DirectConnectionContext, name: string | null): Promise<void> {
    const documentName = pageDocumentName(context.tenantId, context.pageId);
    const connection = await collab.hocuspocus.openDirectConnection(documentName, context);
    let outcome: Promise<VersionOutcome>;
    try {
        outcome = collab.requestVersion(documentName, { origin: 'SAVED', actorUserId: context.userId, name });
    } finally {
        await connection.disconnect();
    }
    const saved = await outcome;
    if (!saved.stored || !saved.version) return send(res, 503, { error: 'unavailable' });
    send(res, 200, { stored: true, version: saved.version });
}

/** What a restore replaced, for the version recorded before it. */
type Replaced = { beforeContentJson: string; beforeState?: string };

/** Write a version over a live document in one transaction, answering what it replaced; null when the version cannot be read. `canvas` is a canvas's own kind, null for a text page. */
function writeVersion(doc: Y.Doc, version: { contentJson: string; yjsState: string | null }, canvas: CanvasKind | null, pageId: string): Replaced | null {
    if (canvas) {
        const records = canvasVersionRecords(version, canvas);
        if (!records) return null;
        const before = { beforeContentJson: JSON.stringify(projectCanvasDoc(doc, canvas).content), beforeState: Buffer.from(Y.encodeStateAsUpdate(doc)).toString('base64') };
        applyCanvasRestore(doc, records, null);
        return before;
    }
    const projected = projectDoc(doc);
    if (!replaceDocContent(doc, JSON.parse(version.contentJson))) return null;
    if (!projected.ok) logger.warn('pm collab: the content a restore replaced did not project; its version is empty', { component: 'pm-collab', pageId });
    return { beforeContentJson: projected.ok ? JSON.stringify(projected.contentJson) : EMPTY_PAGE_CONTENT_JSON };
}

/** Put a version's content back as a new change, after recording what it replaces. */
async function restoreVersion(
    collab: CollabServer,
    res: ServerResponse,
    context: DirectConnectionContext,
    { ctx, kind, canvasKind }: Authorized,
    versionId: string,
): Promise<void> {
    const target = await loadPageVersionForRestore(ctx, context.pageId, versionId);
    if (!target) return send(res, 404, { error: 'not_found' });
    const documentName = pageDocumentName(context.tenantId, context.pageId);
    // A canvas already past a cap is not stored, so it takes nothing more (its editors are being closed).
    if (kind === 'CANVAS' && collab.isOverCap(documentName)) return send(res, 422, { error: 'canvas', reason: 'OVER_CAP' });
    const connection = await collab.hocuspocus.openDirectConnection(documentName, context);
    let outcome: Promise<VersionOutcome> | null = null;
    try {
        const editorsBefore = collab.editorsOf(documentName).filter((id) => id !== context.userId);
        const replaced: { by: Replaced | null } = { by: null };
        await connection.transact((doc) => {
            replaced.by = writeVersion(doc, target, kind === 'CANVAS' ? canvasKind : null, context.pageId);
        });
        if (replaced.by) {
            outcome = collab.requestVersion(documentName, {
                origin: 'BEFORE_RESTORE',
                actorUserId: context.userId,
                ...replaced.by,
                editorsBefore,
                restored: { id: target.id, number: target.number },
            });
        }
    } finally {
        await connection.disconnect();
    }
    if (!outcome) return send(res, 400, { error: 'content' });
    const stored = await outcome;
    send(res, 200, { applied: true, stored: stored.stored, version: { id: target.id, number: target.number }, beforeRestoreVersion: stored.version });
}

/** Apply an operation set to a canvas of this kind, whole or not at all. */
async function changeCanvas(collab: CollabServer, res: ServerResponse, context: DirectConnectionContext, canvasKind: CanvasKind, operations: readonly CanvasOperation[]): Promise<void> {
    const documentName = pageDocumentName(context.tenantId, context.pageId);
    const connection = await collab.hocuspocus.openDirectConnection(documentName, context);
    let refusal: string | null = 'OVER_CAP';
    try {
        // A canvas already past a cap is not stored, so it takes nothing more (its editors are being closed).
        if (!collab.isOverCap(documentName)) {
            await connection.transact((doc) => {
                const result = applyCanvasOperations(doc, operations, null, canvasKind);
                refusal = result.ok ? null : result.reason;
            });
        }
    } finally {
        await connection.disconnect();
    }
    if (refusal !== null) return send(res, 422, { error: 'canvas', reason: refusal });
    send(res, 200, { applied: true });
}

async function apply(collab: CollabServer, req: IncomingMessage, res: ServerResponse, pageId: string): Promise<void> {
    const body = await readBody(req);
    if (body === null) return send(res, 413, { error: 'too_large' });
    if (!verifyInternalRequest(body, req.headers[INTERNAL_TIMESTAMP_HEADER], req.headers[INTERNAL_SIGNATURE_HEADER])) {
        recordCollabRefusal('internal_signature');
        return send(res, 401, { error: 'signature' });
    }
    let parsed;
    try {
        parsed = PageChangeSchema.safeParse(JSON.parse(body));
    } catch {
        return send(res, 400, { error: 'body' });
    }
    if (!parsed.success || parsed.data.pageId !== pageId) return send(res, 400, { error: 'body' });
    const { change, ...by } = parsed.data;
    const authorized = await authorizeServerWrite({ tenantId: by.tenantId, userId: by.actorUserId, pageId });
    if (!authorized) {
        recordCollabRefusal('internal_forbidden');
        return send(res, 403, { error: 'forbidden' });
    }
    // A canvas takes its operations and never a text; a text page never takes an operation. Either keeps versions.
    if (change.kind === (authorized.kind === 'CANVAS' ? 'replace' : 'canvas')) return send(res, 400, { error: 'kind' });
    const context: DirectConnectionContext = { kind: 'direct', tenantId: by.tenantId, pageId, userId: by.actorUserId };
    if (change.kind === 'saveVersion') return saveVersion(collab, res, context, change.name);
    if (change.kind === 'restoreVersion') return restoreVersion(collab, res, context, authorized, change.versionId);
    if (change.kind === 'canvas') return changeCanvas(collab, res, context, authorized.canvasKind, change.operations);
    const connection = await collab.hocuspocus.openDirectConnection(pageDocumentName(by.tenantId, pageId), context);
    let applied = false;
    try {
        await connection.transact((doc) => {
            applied = replaceDocContent(doc, change.contentJson);
        });
    } finally {
        // Stores at once (Hocuspocus's default for a direct connection's disconnect).
        await connection.disconnect();
    }
    if (!applied) return send(res, 400, { error: 'content' });
    send(res, 200, { applied: true });
}

/** The private listener. `collab` is the running collaboration server. */
export function createInternalServer(collab: CollabServer): HttpServer {
    return createServer((req, res) => {
        const url = new URL(req.url ?? '/', 'http://internal');
        if (req.method === 'GET' && url.pathname === '/healthz') {
            return send(res, 200, {
                ok: true,
                documents: collab.hocuspocus.getDocumentsCount(),
                connections: collab.hocuspocus.getConnectionsCount(),
            });
        }
        const m = /^\/internal\/pages\/([A-Za-z0-9_-]{1,64})\/apply$/.exec(url.pathname);
        if (req.method === 'POST' && m) {
            apply(collab, req, res, m[1]!).catch((err) => {
                logger.error('pm collab: a server-side write failed', { component: 'pm-collab', pageId: m[1], error: err instanceof Error ? err.message : String(err) });
                if (!res.headersSent) send(res, 503, { error: 'unavailable' });
            });
            return;
        }
        send(res, 404, { error: 'not_found' });
    });
}
