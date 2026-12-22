/**
 * The PM collaboration server's private HTTP port (Islestone module A25;
 * Islestone's `src/collab/internal-server.ts`, sub-phase 4.1b, same licensor;
 * its ADR 0005 §6.6 and owner decision 361). On the compose network only;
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
 */
import { createServer, type IncomingMessage, type Server as HttpServer, type ServerResponse } from 'node:http';

import { authorizeServerWrite } from '@/app-layer/usecases/pm/page-collaboration';
import { logger } from '@/lib/observability/logger';
import { replaceDocContent } from '@/lib/pm/pages/projection';

import {
    INTERNAL_MAX_BODY_BYTES,
    INTERNAL_SIGNATURE_HEADER,
    INTERNAL_TIMESTAMP_HEADER,
    PageChangeSchema,
    verifyInternalRequest,
} from './internal';
import { recordCollabRefusal } from './metrics';
import type { CollabServer, DirectConnectionContext } from './server';
import { pageDocumentName } from './token';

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
    const change = parsed.data;
    if (!(await authorizeServerWrite({ tenantId: change.tenantId, userId: change.actorUserId, pageId }))) {
        recordCollabRefusal('internal_forbidden');
        return send(res, 403, { error: 'forbidden' });
    }
    const context: DirectConnectionContext = { kind: 'direct', tenantId: change.tenantId, pageId, userId: change.actorUserId };
    const connection = await collab.hocuspocus.openDirectConnection(pageDocumentName(change.tenantId, pageId), context);
    let applied = false;
    try {
        await connection.transact((doc) => {
            applied = replaceDocContent(doc, change.change.contentJson);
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
