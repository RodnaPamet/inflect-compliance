/**
 * THE HTTP+JSON (REST) BINDING OF THE INBOUND A2A ENDPOINT (#6124, owner
 * decisions 2026-12-06): A2A v1.0 §11, at the interface URL the v1.0 card
 * names, `<origin>/api/a2a/:tenantSlug/rest`.
 *
 *   POST   …/rest/message:send            GET …/rest/tasks/{id}
 *   POST   …/rest/message:stream          GET|POST …/rest/tasks/{id}:subscribe
 *
 * and the operations the host path refuses with the spec's own errors
 * (`GET …/tasks`, `POST …/tasks/{id}:cancel`, the push configurations,
 * `GET …/extendedAgentCard`).
 *
 * A TRANSLATION, NOT A SECOND DOOR WITH ITS OWN RULES. `restToJsonRpc` turns
 * the request into the v1.0 JSON-RPC request it means, `handleInboundA2a`
 * decides everything exactly as at the JSON-RPC endpoint, and its answer is
 * turned back (`restAnswer`, `restEventStream`). `binding: 'HTTP+JSON'` makes
 * the core refuse any credential but a host consumer's (owner decision: a
 * peer's receipt covers a JSON-RPC body, and a REST read has none) and any
 * version but 1.0. Triaged `PROTOCOL_CREDENTIAL` in
 * `tests/guardrails/api-route-has-some-authorization.test.ts`.
 */
import { NextRequest, NextResponse } from 'next/server';

import { withApiErrorHandling } from '@/lib/errors/api';
import { readA2aBody } from '@/lib/agentic/a2a/body';
import { A2A_SSE_HEADERS } from '@/lib/agentic/a2a/stream';
import { A2A_VERSION_HEADER } from '@/lib/agentic/a2a/version';
import {
    A2A_REST_CONTENT_TYPE,
    restAnswer,
    restError,
    restEventStream,
    restToJsonRpc,
    type A2aRestMethod,
} from '@/lib/agentic/a2a/rest-binding';
import { handleInboundA2a } from '@/app-layer/usecases/a2a-inbound';

type Params = { params: Promise<{ tenantSlug: string; path: string[] }> };

function answer(status: number, body: string, headers: Record<string, string> = {}): NextResponse {
    return new NextResponse(body, { status, headers: { ...headers, 'content-type': A2A_REST_CONTENT_TYPE } });
}

async function serve(method: A2aRestMethod, req: NextRequest, { params }: Params): Promise<NextResponse> {
    const { tenantSlug, path } = await params;
    let body = '';
    if (method === 'POST') {
        const read = await readA2aBody(req);
        if (!read.ok) {
            const refused = restError(413, null);
            return answer(refused.status, refused.body);
        }
        body = read.body;
    }
    const route = restToJsonRpc({ method, segments: path, query: req.nextUrl.searchParams, body, tenant: tenantSlug });
    if (!route.ok) {
        const refused = restError(route.status, null);
        return answer(refused.status, refused.body);
    }
    const res = await handleInboundA2a({
        tenantSlug,
        authorization: req.headers.get('authorization'),
        receiptHeader: null,
        // This interface is v1.0's: an absent header means 1.0 here (#6124).
        protocolVersion: req.headers.get(A2A_VERSION_HEADER) ?? '1.0',
        body: route.body,
        requestId: req.headers.get('x-request-id') ?? crypto.randomUUID(),
        signal: req.signal,
        binding: 'HTTP+JSON',
    });
    const retryAfter = res.headers['retry-after'];
    const retry: Record<string, string> = retryAfter ? { 'retry-after': retryAfter } : {};
    if (res.stream) {
        return new NextResponse(restEventStream(res.stream), { status: 200, headers: { ...A2A_SSE_HEADERS } });
    }
    const out = restAnswer(res);
    return answer(out.status, out.body, retry);
}

export const GET = withApiErrorHandling((req: NextRequest, ctx: Params) => serve('GET', req, ctx));
export const POST = withApiErrorHandling((req: NextRequest, ctx: Params) => serve('POST', req, ctx));
export const DELETE = withApiErrorHandling((req: NextRequest, ctx: Params) => serve('DELETE', req, ctx));
