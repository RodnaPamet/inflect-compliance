/**
 * The four Graph calls Step 2 makes on an Entra agent identity, each as the
 * customer's own blueprint (docs/microsoft-agent-365-integration-design.md):
 *
 *   create   POST   /beta/servicePrincipals/microsoft.graph.agentIdentity
 *   read     GET    /v1.0/servicePrincipals/{id}?$select=id,appId,accountEnabled
 *   disable  PATCH  /beta/servicePrincipals/{id}  { accountEnabled: false }
 *   delete   DELETE /beta/servicePrincipals/{id}
 *
 * The PATCH only ever DISABLES (owner decision, 2026-12-12: retiring an agent
 * disables its identity). Nothing here enables an identity: re-enabling is the
 * customer's administrator's act in Entra.
 *
 * A blueprint holding `AgentIdentity.CreateAsManager` may create agent
 * identities and read, update and delete the ones it is the parent of, and
 * nothing else (Graph permissions reference). So these three calls are the
 * whole surface: nothing here can touch a user, a group or another
 * application.
 *
 * Every request goes through `safeFetch` to the fixed Graph host. Every id that
 * reaches a URL is a GUID, checked here as well as by the caller. Graph's error
 * text is never returned: each failure is a closed outcome.
 *
 * @module app-layer/integrations/providers/microsoft-agent-365/agent-identity
 */

import { safeFetch } from '@/app-layer/automation/webhook-safety';
import { ENTRA_GUID_SHAPE } from '../../config-schema';
import { GRAPH_ORIGIN, readCappedJson } from './graph-http';

const MAX_BODY_BYTES = 256 * 1024;
const TIMEOUT_MS = 15_000;

/** Why a Graph call did not do what it was asked. Closed. */
export type AgentIdentityGraphFailure =
    /** 401/403: the blueprint lacks the permission, or the token was refused. */
    | 'FORBIDDEN'
    /** 400: Graph refused the request (a sponsor it does not know, a bad blueprint id). */
    | 'REJECTED'
    | 'RATE_LIMITED'
    | 'UNREACHABLE'
    | 'UNEXPECTED_RESPONSE';

export interface CreatedAgentIdentity {
    objectId: string;
    appId: string;
}

/**
 * Create one agent identity from the blueprint, with the owner as its sponsor.
 * Microsoft requires at least one sponsor; the caller never calls this without
 * one (owner decision 2, 2026-12-12: refuse until matched).
 */
export async function createAgentIdentity(
    token: string,
    input: { displayName: string; blueprintAppId: string; sponsorObjectId: string },
): Promise<{ ok: true; identity: CreatedAgentIdentity } | { ok: false; failure: AgentIdentityGraphFailure }> {
    if (!ENTRA_GUID_SHAPE.test(input.blueprintAppId) || !ENTRA_GUID_SHAPE.test(input.sponsorObjectId)) {
        return { ok: false, failure: 'REJECTED' };
    }
    const res = await send(`${GRAPH_ORIGIN}/beta/servicePrincipals/microsoft.graph.agentIdentity`, {
        method: 'POST',
        headers: {
            authorization: `Bearer ${token}`,
            'content-type': 'application/json',
            accept: 'application/json',
            // Microsoft: "Always include the OData-Version header when using @odata.type."
            'OData-Version': '4.0',
        },
        body: JSON.stringify({
            displayName: input.displayName,
            agentIdentityBlueprintId: input.blueprintAppId,
            'sponsors@odata.bind': [`${GRAPH_ORIGIN}/v1.0/users/${input.sponsorObjectId}`],
        }),
    });
    if (!res) return { ok: false, failure: 'UNREACHABLE' };
    const body = await readCappedJson(res, MAX_BODY_BYTES);
    if (res.status === 201 || res.status === 200) {
        const objectId = stringField(body, 'id');
        const appId = stringField(body, 'appId');
        if (!objectId || !appId || !ENTRA_GUID_SHAPE.test(objectId) || !ENTRA_GUID_SHAPE.test(appId)) {
            return { ok: false, failure: 'UNEXPECTED_RESPONSE' };
        }
        return { ok: true, identity: { objectId, appId } };
    }
    return { ok: false, failure: failureOf(res.status) };
}

/** What a read of an agent identity found. */
export type AgentIdentityReadResult =
    | { kind: 'FOUND'; accountEnabled: boolean }
    | { kind: 'NOT_FOUND' }
    | { kind: 'FAILED'; failure: AgentIdentityGraphFailure };

/**
 * Read one agent identity's `accountEnabled`. An answer that does not carry a
 * boolean `accountEnabled` is UNEXPECTED, never "enabled": unknown is not yes.
 */
export async function readAgentIdentity(token: string, objectId: string): Promise<AgentIdentityReadResult> {
    if (!ENTRA_GUID_SHAPE.test(objectId)) return { kind: 'FAILED', failure: 'REJECTED' };
    const res = await send(`${GRAPH_ORIGIN}/v1.0/servicePrincipals/${objectId}?$select=id,appId,accountEnabled`, {
        method: 'GET',
        headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
    });
    if (!res) return { kind: 'FAILED', failure: 'UNREACHABLE' };
    const body = await readCappedJson(res, MAX_BODY_BYTES);
    if (res.status === 404) return { kind: 'NOT_FOUND' };
    if (res.status !== 200) return { kind: 'FAILED', failure: failureOf(res.status) };
    const enabled = typeof body === 'object' && body !== null ? (body as { accountEnabled?: unknown }).accountEnabled : undefined;
    if (typeof enabled !== 'boolean' || stringField(body, 'id')?.toLowerCase() !== objectId.toLowerCase()) {
        return { kind: 'FAILED', failure: 'UNEXPECTED_RESPONSE' };
    }
    return { kind: 'FOUND', accountEnabled: enabled };
}

/**
 * Delete one agent identity. A 404 is success: the identity the row names is
 * gone either way, and a person removing it must not be told it failed because
 * somebody removed it in Entra first.
 */
export async function deleteAgentIdentity(
    token: string,
    objectId: string,
): Promise<{ ok: true; alreadyGone: boolean } | { ok: false; failure: AgentIdentityGraphFailure }> {
    if (!ENTRA_GUID_SHAPE.test(objectId)) return { ok: false, failure: 'REJECTED' };
    const res = await send(`${GRAPH_ORIGIN}/beta/servicePrincipals/${objectId}`, {
        method: 'DELETE',
        headers: { authorization: `Bearer ${token}` },
    });
    if (!res) return { ok: false, failure: 'UNREACHABLE' };
    await res.body?.cancel().catch(() => undefined);
    if (res.status === 204 || res.status === 200) return { ok: true, alreadyGone: false };
    if (res.status === 404) return { ok: true, alreadyGone: true };
    return { ok: false, failure: failureOf(res.status) };
}

/**
 * Disable one agent identity (`accountEnabled: false`). A 404 is reported as
 * NOT_FOUND, never as disabled: the row then says the identity is gone, which
 * is a different fact.
 */
export async function disableAgentIdentity(
    token: string,
    objectId: string,
): Promise<{ ok: true } | { ok: false; failure: AgentIdentityGraphFailure | 'NOT_FOUND' }> {
    if (!ENTRA_GUID_SHAPE.test(objectId)) return { ok: false, failure: 'REJECTED' };
    const res = await send(`${GRAPH_ORIGIN}/beta/servicePrincipals/${objectId}`, {
        method: 'PATCH',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ accountEnabled: false }),
    });
    if (!res) return { ok: false, failure: 'UNREACHABLE' };
    await res.body?.cancel().catch(() => undefined);
    if (res.status === 204 || res.status === 200) return { ok: true };
    if (res.status === 404) return { ok: false, failure: 'NOT_FOUND' };
    return { ok: false, failure: failureOf(res.status) };
}

async function send(url: string, init: RequestInit): Promise<Response | null> {
    try {
        return await safeFetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch {
        return null;
    }
}

function failureOf(status: number): AgentIdentityGraphFailure {
    if (status === 401 || status === 403) return 'FORBIDDEN';
    if (status === 429) return 'RATE_LIMITED';
    if (status >= 500) return 'UNREACHABLE';
    if (status === 400 || status === 404 || status === 409) return 'REJECTED';
    return 'UNEXPECTED_RESPONSE';
}

function stringField(body: unknown, key: string): string | null {
    if (typeof body !== 'object' || body === null) return null;
    const v = (body as Record<string, unknown>)[key];
    return typeof v === 'string' && v ? v : null;
}
