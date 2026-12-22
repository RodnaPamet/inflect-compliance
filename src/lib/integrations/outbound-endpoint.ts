/**
 * THE MCP ENDPOINTS INFLECT SERVES TO ITS OWN DISPATCH, and how a credential
 * for one is recognised.
 *
 * `/api/mcp/entra-grant` and `/api/mcp/entra-service-principal` are reached
 * through an ordinary `mcp-server` connection, so the credential they check
 * lives in a field an administrator can type into. What makes it a credential
 * for the endpoint is that Inflect issued it: `mintMcpServerToken` stores a
 * digest in `IntegrationConnection.outboundTokenHash`, a column no form writes,
 * and `authenticateGrantCaller` admits only a token with that digest.
 *
 * Server-only (`node:crypto`). Both sides compute the digest here, so what is
 * stored and what is compared cannot come to mean different things.
 */
import { createHash } from 'node:crypto';

import { SERVICE_PRINCIPAL_ENDPOINT_PATH } from '@/lib/agentic/service-principal-disable';

import { permitsDispatch, requiresHumanApproval, type ExternalWriteMode } from './external-write-ladder';

export const GRANT_ENDPOINT_PATH = '/api/mcp/entra-grant';

export const OUTBOUND_ENDPOINT_PATHS = [GRANT_ENDPOINT_PATH, SERVICE_PRINCIPAL_ENDPOINT_PATH] as const;

export type OutboundEndpointPath = (typeof OUTBOUND_ENDPOINT_PATHS)[number];

/**
 * Which of the endpoints a connection's configuration names, and on what
 * origin. Null for every other address, a sub-path and an unparseable value
 * included.
 */
export function outboundEndpointOf(
    configJson: unknown,
): { readonly path: OutboundEndpointPath; readonly origin: string } | null {
    const url = ((configJson ?? {}) as { url?: unknown }).url;
    if (typeof url !== 'string') return null;
    let parsed: URL;
    try {
        parsed = new URL(url.trim());
    } catch {
        return null;
    }
    const pathname = parsed.pathname.replace(/\/+$/, '');
    const path = OUTBOUND_ENDPOINT_PATHS.find((p) => p === pathname);
    return path ? { path, origin: parsed.origin } : null;
}

/**
 * The stored digest of an issued token. The PATH is inside it, so a token is a
 * token for one endpoint: pointing the connection at the other one does not
 * carry it across. A plain SHA-256 is enough because the secret is 256 random
 * bits, never a value somebody chose.
 */
export function outboundTokenHash(path: OutboundEndpointPath, secret: string): string {
    return createHash('sha256').update(`${path}\n${secret}`, 'utf8').digest('hex');
}

/**
 * Why a WRITE tool on these endpoints is refused at this rung, or null.
 *
 * The dispatch asks the rung before it opens a socket; the endpoint asks again
 * because it is the endpoint that changes the customer's directory. A read is
 * answered at every rung: `DRY_RUN` records the prior state it returns.
 */
export function outboundWriteRefusal(mode: ExternalWriteMode): string | null {
    // An allowlist of the two rungs a write is ever sent at: unattended, or
    // after a person approved it. A new rung is refused until it is added here.
    if (permitsDispatch(mode) || requiresHumanApproval(mode)) return null;
    return (
        `This connection's external-write setting is ${mode}, at which no write is sent, so `
        + 'nothing was changed. An owner can change it on the connection\'s external-write page.'
    );
}
