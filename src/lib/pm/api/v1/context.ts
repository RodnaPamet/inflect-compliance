/**
 * The PM public API's door (Islestone module A37b; Islestone's
 * `src/lib/api/v1/context.ts`, same licensor; its owner decisions 641, 643, 647
 * and 650; the module map's decisions 823 and 824). Every handler under
 * `src/app/api/t/[tenantSlug]/pm/v1/` is
 *
 *   withApiErrorHandling(requirePermission('<key>', withPmApiKey('<scope>', …)), { rateLimit: false })
 *
 * the module key and the scope both written literally; `V1_ROUTES` names the
 * same two and a guard holds them equal.
 *
 * Before this wrapper runs, `requirePermission` has verified the key for this
 * workspace, held it to `pm/v1` (`api-key-path-scope.ts`), asked the module
 * gate, and asked the module key of what the key holds: its scopes, narrowed by
 * its creator's role. Then, in order:
 *
 *   1. **A key alone.** A signed-in person is refused (403 `API_KEY_REQUIRED`):
 *      the pages have their own routes, and a browser's session must not be
 *      usable against an API meant for programs. So is an agent's key (403
 *      `AGENT_USES_TOOLS`): it reads the module through its granted tools, which
 *      its register entry, policy card and kill switch judge call by call.
 *   2. **The limits** (Islestone's decision 650): per key 120 reads or 60
 *      writes a minute, per workspace 1,200 a minute across its keys. The
 *      edge's meter (per key and per address) ran already. The shared mutation
 *      budget is off: it is keyed on the address, which programs share.
 *   3. **The scope**: a key without the route's scope is a 403 with an
 *      `AUTHZ_DENIED` row, though a wider scope gave it the module key.
 *   4. **The body** of a write is read once, at most `V1_BODY_MAX_BYTES` (413
 *      above), UTF-8 and JSON or empty, and handed to the handler, which parses
 *      it with the route's request schema.
 *   5. **`Idempotency-Key`** on a POST: the value is claimed for the key before
 *      the handler runs; a value already answered for the same method, path and
 *      body replays that answer, a different request is 422, one in flight 409.
 *      A success is kept; an error releases the value. Other methods ignore the
 *      header.
 *   6. **Versions travel**: an answer whose body carries a top-level `version`
 *      is sent with `ETag: "<version>"`; a write names the version it edited in
 *      `If-Match`, read by the handler (`expectedVersionFrom`).
 */
import { NextResponse, type NextRequest } from 'next/server';

import type { RequestContext } from '@/app-layer/types';
import {
    beginIdempotentRequest,
    finishIdempotentRequest,
    hashIdempotentRequest,
    parseIdempotencyKey,
    releaseIdempotentRequest,
} from '@/app-layer/usecases/pm/api-idempotency';
import { jsonResponse } from '@/lib/api-response';
import { appendAuditEntry } from '@/lib/audit';
import { badRequest, forbidden } from '@/lib/errors/types';
import type { PmApiKeyScope } from '@/lib/modules/pm/contract/api-keys';
import { logger } from '@/lib/observability/logger';
import { readCappedBody } from '@/lib/pm/intake/public/capped-body';
import type { PermissionedHandler } from '@/lib/security/permission-middleware';
import { PM_API_KEY_READ_LIMIT, PM_API_KEY_WORKSPACE_LIMIT, PM_API_KEY_WRITE_LIMIT } from '@/lib/security/rate-limit';
import { enforceApiKeyRateLimit, isRateLimitBypassed } from '@/lib/security/rate-limit-middleware';

/** A route's scope: one of the closed list, or `any` (the workspace route: every key of the module). */
export type V1Scope = PmApiKeyScope | 'any';

export const SCOPE_REQUIRED = 'SCOPE_REQUIRED' as const;

export interface V1HandlerArgs<P> {
    params: P;
    ctx: RequestContext;
    /** A write's JSON body, parsed (`undefined` when it was empty); a read has none. */
    body: unknown;
}

/** An answer with a status other than 200 (a create's 201). */
export class V1Answer {
    constructor(
        readonly body: unknown,
        readonly status: number = 200,
    ) {}
}

/** A create's answer. */
export function created(body: unknown): V1Answer {
    return new V1Answer(body, 201);
}

type V1Handler<P> = (req: NextRequest, args: V1HandlerArgs<P>) => Promise<unknown>;

/** A write's body, at most (a description of 100,000 characters as a document fits). */
export const V1_BODY_MAX_BYTES = 1_000_000;

/** The header a replayed answer carries. */
export const IDEMPOTENT_REPLAYED_HEADER = 'Idempotent-Replayed';

const READ_METHODS = new Set(['GET', 'HEAD']);

async function refuseScope(ctx: RequestContext, scope: PmApiKeyScope, req: NextRequest): Promise<never> {
    await appendAuditEntry({
        tenantId: ctx.tenantId,
        userId: ctx.userId,
        actorType: 'API_KEY',
        entity: 'TenantApiKey',
        entityId: ctx.apiKeyId ?? '-',
        action: 'AUTHZ_DENIED',
        details: `API key scope ${scope} required for ${req.method} ${req.nextUrl.pathname}`,
        detailsJson: {
            category: 'access',
            event: 'authz_denied',
            reason: SCOPE_REQUIRED,
            scope,
            apiKeyId: ctx.apiKeyId ?? null,
            method: req.method,
            path: req.nextUrl.pathname,
        },
        requestId: ctx.requestId,
        metadataJson: { apiKeyId: ctx.apiKeyId ?? null, reason: SCOPE_REQUIRED },
    }).catch(() => undefined);
    throw forbidden(`This API key does not have the ${scope} scope.`, { reason: SCOPE_REQUIRED, scope });
}

/** Steps 1 to 3 above: null when the request may go on, a 429 response, or a thrown refusal. */
async function admit(req: NextRequest, ctx: RequestContext, scope: V1Scope): Promise<Response | null> {
    const apiKeyId = ctx.apiKeyId;
    if (!apiKeyId) throw forbidden('This is the public API: call it with an API key.', { reason: 'API_KEY_REQUIRED' });
    if (ctx.agentId) throw forbidden('An agent reads this module through its tools at /api/mcp, not through the public API.', { reason: 'AGENT_USES_TOOLS' });
    if (!isRateLimitBypassed()) {
        const write = !READ_METHODS.has(req.method);
        const perKey = enforceApiKeyRateLimit({
            scope: write ? 'pm-api-write' : 'pm-api-read',
            apiKeyId,
            config: write ? PM_API_KEY_WRITE_LIMIT : PM_API_KEY_READ_LIMIT,
        });
        if (perKey.response) return perKey.response;
        // One bucket a workspace: its id stands where a key's id does.
        const perWorkspace = enforceApiKeyRateLimit({ scope: 'pm-api-workspace', apiKeyId: ctx.tenantId, config: PM_API_KEY_WORKSPACE_LIMIT });
        if (perWorkspace.response) return perWorkspace.response;
    }
    if (scope !== 'any' && !ctx.apiKeyScopes?.includes(scope)) await refuseScope(ctx, scope, req);
    return null;
}

/** `ETag: "<version>"` for an answer whose body carries a top-level integer `version`. */
export function etagOf(body: unknown): string | null {
    if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
    const version = (body as { version?: unknown }).version;
    return typeof version === 'number' && Number.isInteger(version) ? `"${version}"` : null;
}

function answerHeaders(body: unknown, extra?: Record<string, string>): Record<string, string> {
    const etag = etagOf(body);
    return { 'Cache-Control': 'no-store', ...(etag ? { ETag: etag } : {}), ...extra };
}

/** A write's body: empty, or JSON. Read once, capped. */
async function readWriteBody(req: NextRequest): Promise<{ raw: string; body: unknown }> {
    const raw = await readCappedBody(req, V1_BODY_MAX_BYTES);
    if (raw.trim() === '') return { raw, body: undefined };
    try {
        return { raw, body: JSON.parse(raw) as unknown };
    } catch {
        throw badRequest('The request body must be JSON.');
    }
}

function toAnswer(result: unknown): V1Answer {
    return result instanceof V1Answer ? result : new V1Answer(result);
}

function respond(answer: V1Answer): Response {
    return jsonResponse(answer.body, { status: answer.status, headers: answerHeaders(answer.body) });
}

/** Free a value whose request failed; a failure here never hides the request's own error. */
async function release(ctx: RequestContext, id: string): Promise<void> {
    try {
        await releaseIdempotentRequest(ctx, id);
    } catch (err) {
        logger.warn('pm-api.idempotency_release_failed', { component: 'pm-api-v1', apiKeyId: ctx.apiKeyId, error: err instanceof Error ? err.message : String(err) });
    }
}

/** A POST that carries `Idempotency-Key`: replay, refuse, or run once and keep a success. */
async function runOnce(req: NextRequest, ctx: RequestContext, header: string, raw: string, run: () => Promise<V1Answer>): Promise<Response> {
    const start = await beginIdempotentRequest(ctx, {
        idempotencyKey: parseIdempotencyKey(header),
        requestHash: hashIdempotentRequest(req.method, `${req.nextUrl.pathname}${req.nextUrl.search}`, raw),
    });
    if (start.kind === 'replay') {
        const stored = JSON.parse(start.body) as unknown;
        return new NextResponse(start.body, {
            status: start.httpStatus,
            headers: { 'Content-Type': 'application/json', ...answerHeaders(stored, { [IDEMPOTENT_REPLAYED_HEADER]: 'true' }) },
        });
    }
    let answer: V1Answer;
    try {
        answer = await run();
    } catch (err) {
        await release(ctx, start.id);
        throw err;
    }
    try {
        await finishIdempotentRequest(ctx, start.id, { httpStatus: answer.status, body: JSON.stringify(answer.body ?? null) });
    } catch (err) {
        // The work has committed: answer it. The value stays in flight (409 to
        // a repeat) until it expires, never free for a second write.
        logger.warn('pm-api.idempotency_finish_failed', { component: 'pm-api-v1', apiKeyId: ctx.apiKeyId, error: err instanceof Error ? err.message : String(err) });
    }
    return respond(answer);
}

/**
 * Wrap a v1 handler: the key, the limits and the scope, then (for a write) the
 * body and `Idempotency-Key`, then the handler, which returns its body
 * (answered as JSON with 200, never cached) or a `V1Answer` with its status.
 */
export function withPmApiKey<P extends { tenantSlug: string } = { tenantSlug: string }>(scope: V1Scope, handler: V1Handler<P>): PermissionedHandler<P, Response> {
    return async (req, { params }, ctx) => {
        const refused = await admit(req, ctx, scope);
        if (refused) return refused;
        const { raw, body } = READ_METHODS.has(req.method) ? { raw: '', body: undefined } : await readWriteBody(req);
        const run = async () => toAnswer(await handler(req, { params, ctx, body }));
        const header = req.method === 'POST' ? req.headers.get('idempotency-key') : null;
        return header === null ? respond(await run()) : runOnce(req, ctx, header, raw, run);
    };
}
