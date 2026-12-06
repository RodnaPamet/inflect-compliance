/**
 * THE A2A CLIENT — the third client over the one outbound wire (#3679;
 * `docs/a2a-threat-model.md` O4).
 *
 * Every byte Inflect sends to a peer leaves through `wirePost`
 * (`src/lib/mcp/wire-transport.ts`), which is the registered SSRF sink: https
 * only, decided from the URL above the test seam, `safeFetch` (DNS re-resolved
 * and pinned to public addresses, no redirects), a deadline that covers the
 * body, and a byte cap that aborts. This file contains no fetch call of any
 * kind, and `tests/guards/ssrf-egress-coverage.test.ts` holds it to that beside
 * the two MCP clients.
 *
 * Its method set is closed (`A2A_CLIENT_METHODS`): it can send `message/send`,
 * and `tasks/get` to ask after a task a peer accepted (#3743), and nothing
 * else, so it cannot speak `tools/*`, and neither MCP client can speak A2A.
 *
 * Before a socket opens, the body is scanned by `findInternalSecret`: a
 * ciphertext envelope, an Inflect API key or a peer credential addressed to
 * another organisation is refused here, whatever the task says.
 *
 * It signs nothing and verifies nothing. The caller hands it a body and the
 * receipt header for that exact body, and gets back the peer's exact body and
 * its receipt header for the caller to verify. Keeping the crypto out means
 * the bytes signed are the bytes sent: nothing here re-serialises.
 */
import {
    WireCapExceededError,
    WireSchemeRefusedError,
    WireTimeoutError,
    wirePost,
    type WireFetch,
} from '@/lib/mcp/wire-transport';
import { findInternalSecret } from '@/app-layer/integrations/mcp/egress-scan';

import { A2A_RECEIPT_HEADER, type A2aMethod } from './receipt';
import { A2A_CLIENT_METHODS, A2A_MAX_RESPONSE_BYTES } from './protocol';

/** One send, head and body together. */
export const A2A_SEND_TIMEOUT_MS = 30_000;

export interface A2aSendRequest {
    /** The peer's service endpoint, from its pinned card. */
    readonly url: string;
    /** The credential the peer issued Inflect, from the connection's secret. */
    readonly authorization?: string;
    /** The exact JSON-RPC body; the receipt's digest covers these bytes. */
    readonly body: string;
    readonly receiptHeader: string;
    readonly timeoutMs?: number;
    /**
     * Test seam, passed straight to `wirePost`.
     *
     * It said "No file under src/ passes one", and that was false (#3983):
     * `usecases/a2a-outbound.ts` forwards one from its own
     * `A2aNetworkOptions.fetchImpl`, which in turn appears on the options of
     * `external-write-dispatch` and `external-write-reconcile`. The accurate
     * claim is the one the guard now holds — no file under `src/` ORIGINATES a
     * `fetchImpl`; the chain only forwards what a caller supplied, and in
     * production nobody supplies one.
     *
     * The distinction matters because a forward is how a layered seam works,
     * while originating one is the diff that routes around `safeFetch` looking
     * like dependency injection. `tests/unit/legacy-mcp-client.test.ts` derives
     * the carrier set from the import graph, so this file being two hops from
     * `wire-transport` no longer puts it outside the check.
     */
    readonly fetchImpl?: WireFetch;
}

export type A2aSendFailure =
    /** Refused before anything left. The far end changed nothing. */
    | 'METHOD_REFUSED'
    | 'SECRET_IN_BODY'
    | 'SCHEME_REFUSED'
    /** The request was attempted; whether it arrived is not known. */
    | 'EGRESS_FAILED'
    | 'TIMEOUT'
    | 'TOO_LARGE'
    | 'HTTP_ERROR'
    | 'NOT_JSON';

export type A2aSendResult =
    | { readonly ok: true; readonly body: string; readonly receiptHeader: string | null }
    | {
          readonly ok: false;
          readonly reason: A2aSendFailure;
          /** False only when nothing can have reached the peer. */
          readonly mayHaveArrived: boolean;
      };

export async function sendA2aMessage(req: A2aSendRequest): Promise<A2aSendResult> {
    let parsed: { method?: unknown; params?: unknown };
    try {
        parsed = JSON.parse(req.body) as { method?: unknown; params?: unknown };
    } catch {
        return { ok: false, reason: 'METHOD_REFUSED', mayHaveArrived: false };
    }
    if (typeof parsed.method !== 'string' || !A2A_CLIENT_METHODS.has(parsed.method as A2aMethod)) {
        return { ok: false, reason: 'METHOD_REFUSED', mayHaveArrived: false };
    }
    if (findInternalSecret(parsed.params)) {
        return { ok: false, reason: 'SECRET_IN_BODY', mayHaveArrived: false };
    }

    const headers: Record<string, string> = {
        'content-type': 'application/json',
        // JSON only. A2A's streaming method is outside the closed set, so an
        // event stream is never the answer to anything this client asks.
        accept: 'application/json',
        [A2A_RECEIPT_HEADER]: req.receiptHeader,
    };
    if (req.authorization) headers.authorization = req.authorization;

    let res;
    try {
        res = await wirePost({
            url: req.url,
            headers,
            body: req.body,
            timeoutMs: req.timeoutMs ?? A2A_SEND_TIMEOUT_MS,
            fetchImpl: req.fetchImpl,
        });
    } catch (e) {
        if (e instanceof WireSchemeRefusedError) return { ok: false, reason: 'SCHEME_REFUSED', mayHaveArrived: false };
        if (e instanceof WireTimeoutError) return { ok: false, reason: 'TIMEOUT', mayHaveArrived: true };
        return { ok: false, reason: 'EGRESS_FAILED', mayHaveArrived: true };
    }

    if (!res.ok) {
        res.discard();
        return { ok: false, reason: 'HTTP_ERROR', mayHaveArrived: true };
    }
    const contentType = res.headers.get('content-type') ?? '';
    if (!/^application\/json\b/i.test(contentType)) {
        res.discard();
        return { ok: false, reason: 'NOT_JSON', mayHaveArrived: true };
    }
    let body: string;
    try {
        body = await res.readBody(A2A_MAX_RESPONSE_BYTES);
    } catch (e) {
        if (e instanceof WireCapExceededError) return { ok: false, reason: 'TOO_LARGE', mayHaveArrived: true };
        if (e instanceof WireTimeoutError) return { ok: false, reason: 'TIMEOUT', mayHaveArrived: true };
        return { ok: false, reason: 'EGRESS_FAILED', mayHaveArrived: true };
    }
    return { ok: true, body, receiptHeader: res.headers.get(A2A_RECEIPT_HEADER) };
}

/** The header a peer's own push token is echoed in (A2A `PushNotificationConfig.token`). */
export const A2A_PUSH_TOKEN_HEADER = 'x-a2a-notification-token';
/** One push, head and body together. */
export const A2A_PUSH_TIMEOUT_MS = 10_000;

export interface A2aPushSendRequest {
    /** The peer's push URL as an administrator saved it, never one the peer named. */
    readonly url: string;
    /** The exact Task JSON; the receipt's digest covers these bytes. */
    readonly body: string;
    readonly receiptHeader: string;
    /** The peer's own token, echoed so it can tell the push is for it. */
    readonly token?: string | null;
    /** Test seam, forwarded to `wirePost`; nothing under src/ originates one. */
    readonly fetchImpl?: WireFetch;
}

export type A2aPushSendResult =
    | { readonly ok: true }
    | { readonly ok: false; readonly reason: 'SECRET_IN_BODY' | 'SCHEME_REFUSED' | 'EGRESS_FAILED' | 'TIMEOUT' | 'HTTP_ERROR' };

/**
 * Deliver one push notification (#6123). The same wire and the same secret
 * scan as a message; the answer's body is never read, only its status.
 */
export async function sendA2aPushNotification(req: A2aPushSendRequest): Promise<A2aPushSendResult> {
    let parsed: unknown;
    try {
        parsed = JSON.parse(req.body);
    } catch {
        return { ok: false, reason: 'SECRET_IN_BODY' };
    }
    if (findInternalSecret(parsed)) return { ok: false, reason: 'SECRET_IN_BODY' };
    const headers: Record<string, string> = {
        'content-type': 'application/json',
        [A2A_RECEIPT_HEADER]: req.receiptHeader,
    };
    if (req.token) headers[A2A_PUSH_TOKEN_HEADER] = req.token;
    let res;
    try {
        res = await wirePost({
            url: req.url,
            headers,
            body: req.body,
            timeoutMs: A2A_PUSH_TIMEOUT_MS,
            fetchImpl: req.fetchImpl,
        });
    } catch (e) {
        if (e instanceof WireSchemeRefusedError) return { ok: false, reason: 'SCHEME_REFUSED' };
        if (e instanceof WireTimeoutError) return { ok: false, reason: 'TIMEOUT' };
        return { ok: false, reason: 'EGRESS_FAILED' };
    }
    res.discard();
    return res.ok ? { ok: true } : { ok: false, reason: 'HTTP_ERROR' };
}
