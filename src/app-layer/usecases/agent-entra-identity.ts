/**
 * Entra agent identities for registered agents — Microsoft Agent 365, Step 2
 * (docs/microsoft-agent-365-integration-design.md, #6337).
 *
 * The ONLY writer of `AgentEntraIdentity`. Owner decisions of 2026-12-12:
 *
 *   1. EXPLICIT PER AGENT. A person holding the agent-register key registers
 *      one agent at a time. Nothing creates an identity on its own.
 *   2. THE OWNER IS THE SPONSOR, OR NOTHING IS CREATED. Entra requires a
 *      sponsor. The owner's Entra account is found through the Entra
 *      directory sync: exact `emailKey` equality, exactly one ACTIVE account,
 *      synced by an `entra-id` connection for the SAME Entra tenant as the
 *      blueprint. No match, two matches, or a match in another directory
 *      refuses by name. A sponsor is never guessed.
 *   3. AN IDENTITY ENTRA REPORTS DISABLED REFUSES RUNS, and changes nothing in
 *      Inflect. `agentEntraIdentityRunRefusal` is read at run admission and at
 *      every queued segment; disabled, deleted or unreadable refuses the run.
 *      Re-enabling the identity in Entra restores it. An agent with no ACTIVE
 *      identity row is not gated at all.
 *   4. NO WRITE LADDER. The connection is the consent: create and delete are
 *      direct Graph writes, each audited.
 *   5. RETIREMENT DISABLES THE IDENTITY (`accountEnabled: false`) right after
 *      the retirement commits (`disableEntraIdentityAfterRetirement`). It never
 *      fails the retirement: a disable Graph did not confirm leaves the row
 *      ACTIVE, and the agent page offers a retry. The identity stays visible,
 *      disabled, in the customer's admin center.
 *
 * AUTHORITY ONLY NARROWS. The identity grants nothing in Inflect: no tool, no
 * scope, no rung. It can only stop a run.
 *
 * THE CLAIM. A create is a Graph call outside any transaction, so the agent is
 * claimed first with a PENDING row (the unique key on the agent makes a second
 * concurrent register lose), the identity is created, and the row moves to
 * ACTIVE. A failed create deletes the PENDING row. A PENDING row older than
 * `PENDING_CLAIM_WINDOW_MS` is a process that died mid-create and may be
 * claimed again; its identity, if Graph made one, is named with the agent's id
 * (`displayNameFor`) so an administrator can find it.
 *
 * @module app-layer/usecases/agent-entra-identity
 */

import type { RequestContext } from '../types';
import type { PrismaTx } from '@/lib/db-context';
import { runInTenantContext, runInGlobalContext } from '@/lib/db-context';
import { forbidden, notFound, ConflictError } from '@/lib/errors/types';
import { openTenantSecret } from '@/lib/security/tenant-sealed';
import { emailKey } from '@/lib/identity/email-key';
import { assertAgentGovernanceWrite, meetsAgentGovernanceWrite } from '../policies/agent-governance.policies';
import { assertCanRead } from '../policies/common';
import { logEvent } from '../events/audit';
import { ENTRA_GUID_SHAPE } from '../integrations/config-schema';
import {
    MICROSOFT_AGENT_365_PROVIDER_ID,
    requestBlueprintToken,
    type BlueprintTokenRefusal,
} from '../integrations/providers/microsoft-agent-365';
import {
    createAgentIdentity,
    deleteAgentIdentity,
    disableAgentIdentity,
    readAgentIdentity,
    type AgentIdentityGraphFailure,
} from '../integrations/providers/microsoft-agent-365/agent-identity';
import { escapeLike } from '@/lib/db/like-text';

/** The provider whose accounts carry Entra object ids (`externalUserId`). */
const ENTRA_DIRECTORY_PROVIDER = 'entra-id';

/** How long a PENDING claim is held before another register may take it. */
export const PENDING_CLAIM_WINDOW_MS = 15 * 60 * 1000;

/** At most this many directory accounts are read for one owner's address. */
const SPONSOR_CANDIDATE_CAP = 5;

/**
 * How a read reaches the database: the caller's tenant context for a person's
 * act, the global context for the run gate, which a worker calls with a
 * tenant id and no request context (as `runAgentStillInService` does).
 */
export type WithDb = <T>(fn: (db: PrismaTx) => Promise<T>) => Promise<T>;
const tenantDb = (ctx: RequestContext): WithDb => (fn) => runInTenantContext(ctx, fn);
const globalDb: WithDb = (fn) => runInGlobalContext(fn);

/** Why there is no usable blueprint connection. */
export type Agent365ConnectionRefusal = 'NO_CONNECTION' | 'AMBIGUOUS_CONNECTION' | 'CONNECTION_UNREADABLE';

/** Why the owner could not be made the sponsor. */
export type SponsorRefusal =
    | 'OWNER_HAS_NO_ADDRESS'
    | 'NO_ENTRA_DIRECTORY_SYNC'
    | 'OWNER_NOT_IN_DIRECTORY'
    | 'OWNER_AMBIGUOUS_IN_DIRECTORY';

export interface Agent365Connection {
    connectionId: string;
    entraTenantId: string;
    blueprintAppId: string;
    clientSecret: string;
}

/**
 * The tenant's ONE enabled `microsoft-agent-365` connection, decrypted. One
 * past the answer is read, so "more than one" is a fact held, not inferred.
 * `connectionId` pins a specific row (the run gate reads the row the identity
 * was made through, enabled or not is decided by the caller).
 */
export async function readAgent365Connection(
    withDb: WithDb,
    tenantId: string,
    opts: { connectionId?: string } = {},
): Promise<{ ok: true; connection: Agent365Connection } | { ok: false; reason: Agent365ConnectionRefusal }> {
    const rows = await withDb((db) =>
        db.integrationConnection.findMany({
            where: {
                tenantId,
                provider: MICROSOFT_AGENT_365_PROVIDER_ID,
                isEnabled: true,
                ...(opts.connectionId ? { id: opts.connectionId } : {}),
            },
            select: { id: true, configJson: true, secretEncrypted: true },
            take: 2,
            orderBy: { id: 'asc' },
        }),
    );
    if (rows.length === 0) return { ok: false, reason: 'NO_CONNECTION' };
    if (rows.length > 1) return { ok: false, reason: 'AMBIGUOUS_CONNECTION' };
    const row = rows[0];
    const config = (row.configJson ?? {}) as Record<string, unknown>;
    const entraTenantId = typeof config.tenantId === 'string' ? config.tenantId.trim() : '';
    const blueprintAppId = typeof config.clientId === 'string' ? config.clientId.trim() : '';
    let clientSecret = '';
    try {
        const secrets: unknown = row.secretEncrypted ? JSON.parse(await openTenantSecret(tenantId, row.secretEncrypted)) : null;
        const value = (secrets as { clientSecret?: unknown } | null)?.clientSecret;
        clientSecret = typeof value === 'string' ? value.trim() : '';
    } catch {
        return { ok: false, reason: 'CONNECTION_UNREADABLE' };
    }
    if (!ENTRA_GUID_SHAPE.test(entraTenantId) || !ENTRA_GUID_SHAPE.test(blueprintAppId) || !clientSecret) {
        return { ok: false, reason: 'CONNECTION_UNREADABLE' };
    }
    return { ok: true, connection: { connectionId: row.id, entraTenantId, blueprintAppId, clientSecret } };
}

/**
 * The owner's Entra user object id, from the Entra directory sync (owner
 * decision 2). Only accounts synced by an enabled `entra-id` connection whose
 * configured tenant IS the blueprint's tenant count: an object id from another
 * directory would name nobody in this one.
 */
export async function resolveOwnerSponsor(
    withDb: WithDb,
    tenantId: string,
    ownerUserId: string,
    entraTenantId: string,
): Promise<{ ok: true; sponsorObjectId: string } | { ok: false; reason: SponsorRefusal }> {
    const owner = await withDb((db) =>
        db.user.findUnique({ where: { id: ownerUserId }, select: { email: true } }),
    );
    const key = emailKey(owner?.email ?? null);
    if (!key) return { ok: false, reason: 'OWNER_HAS_NO_ADDRESS' };

    const directories = await withDb((db) =>
        db.integrationConnection.findMany({
            where: { tenantId, provider: ENTRA_DIRECTORY_PROVIDER, isEnabled: true },
            select: { id: true, configJson: true },
            take: 20,
            orderBy: { id: 'asc' },
        }),
    );
    const sameTenant = directories
        .filter((d) => {
            const t = ((d.configJson ?? {}) as Record<string, unknown>).tenantId;
            return typeof t === 'string' && t.trim().toLowerCase() === entraTenantId.toLowerCase();
        })
        .map((d) => d.id);
    if (sameTenant.length === 0) return { ok: false, reason: 'NO_ENTRA_DIRECTORY_SYNC' };

    const candidates = await withDb((db) =>
        db.connectedIdentityAccount.findMany({
            where: {
                tenantId,
                provider: ENTRA_DIRECTORY_PROVIDER,
                connectionId: { in: sameTenant },
                status: 'ACTIVE',
                email: { equals: escapeLike(key), mode: 'insensitive' },
            },
            select: { externalUserId: true, email: true },
            take: SPONSOR_CANDIDATE_CAP,
        }),
    );
    // Exact `emailKey` equality after the case-insensitive narrowing, and the
    // object id must be a GUID before it can go anywhere near a Graph URL.
    const ids = new Set(
        candidates
            .filter((c) => emailKey(c.email) === key && ENTRA_GUID_SHAPE.test(c.externalUserId))
            .map((c) => c.externalUserId.toLowerCase()),
    );
    if (ids.size === 0) return { ok: false, reason: 'OWNER_NOT_IN_DIRECTORY' };
    if (ids.size > 1) return { ok: false, reason: 'OWNER_AMBIGUOUS_IN_DIRECTORY' };
    return { ok: true, sponsorObjectId: [...ids][0] };
}

/** The name the identity carries in Entra: the agent's name and its Inflect id. */
export function displayNameFor(agent: { id: string; name: string }): string {
    const name = agent.name.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 200);
    return `Inflect: ${name} (${agent.id})`;
}

/** What the register page shows about one agent's Entra identity. */
export interface AgentEntraIdentityView {
    state: 'NONE' | 'PENDING' | 'ACTIVE' | 'DISABLED' | 'DELETED';
    entraObjectId: string | null;
    entraAppId: string | null;
    entraTenantId: string | null;
    blueprintAppId: string | null;
    sponsorObjectId: string | null;
    registeredAt: string | null;
    deletedAt: string | null;
    disabledAt: string | null;
}

/**
 * The agent page's whole answer: the identity, whether the workspace has a
 * blueprint connection, and what THIS viewer is offered, decided here so the
 * card computes none of it.
 */
export interface AgentEntraIdentityPageView {
    identity: AgentEntraIdentityView;
    connection: 'CONNECTED' | 'NONE' | 'AMBIGUOUS';
    agentRetired: boolean;
    offers: { register: boolean; remove: boolean; retryDisable: boolean };
}

const VIEW_SELECT = {
    state: true,
    entraObjectId: true,
    entraAppId: true,
    entraTenantId: true,
    blueprintAppId: true,
    sponsorObjectId: true,
    registeredAt: true,
    deletedAt: true,
    disabledAt: true,
} as const;

function toView(row: {
    state: string;
    entraObjectId: string | null;
    entraAppId: string | null;
    entraTenantId: string;
    blueprintAppId: string;
    sponsorObjectId: string | null;
    registeredAt: Date | null;
    deletedAt: Date | null;
    disabledAt: Date | null;
} | null): AgentEntraIdentityView {
    if (!row) {
        return {
            state: 'NONE', entraObjectId: null, entraAppId: null, entraTenantId: null,
            blueprintAppId: null, sponsorObjectId: null, registeredAt: null, deletedAt: null, disabledAt: null,
        };
    }
    return {
        state: row.state as AgentEntraIdentityView['state'],
        entraObjectId: row.entraObjectId,
        entraAppId: row.entraAppId,
        entraTenantId: row.entraTenantId,
        blueprintAppId: row.blueprintAppId,
        sponsorObjectId: row.sponsorObjectId,
        registeredAt: row.registeredAt?.toISOString() ?? null,
        deletedAt: row.deletedAt?.toISOString() ?? null,
        disabledAt: row.disabledAt?.toISOString() ?? null,
    };
}

/**
 * The register's view of one agent's identity, and what this viewer may do
 * with it. No Graph call and no decryption: the connection is counted, not
 * opened.
 */
export async function getAgentEntraIdentity(ctx: RequestContext, agentId: string): Promise<AgentEntraIdentityPageView> {
    assertCanRead(ctx);
    const { agent, row, connections } = await runInTenantContext(ctx, async (db) => {
        const agent = await db.registeredAgent.findFirst({
            where: { id: agentId, tenantId: ctx.tenantId, deletedAt: null },
            select: { id: true, status: true },
        });
        if (!agent) throw notFound('Agent not found');
        const row = await db.agentEntraIdentity.findFirst({
            where: { tenantId: ctx.tenantId, registeredAgentId: agentId },
            select: VIEW_SELECT,
        });
        const connections = await db.integrationConnection.findMany({
            where: { tenantId: ctx.tenantId, provider: MICROSOFT_AGENT_365_PROVIDER_ID, isEnabled: true },
            select: { id: true },
            take: 2,
        });
        return { agent, row, connections };
    });
    const identity = toView(row);
    const connection = connections.length === 0 ? 'NONE' : connections.length > 1 ? 'AMBIGUOUS' : 'CONNECTED';
    const agentRetired = agent.status === 'RETIRED';
    const mayManage = meetsAgentGovernanceWrite(ctx, 'agent_registry') && !ctx.apiKeyId && !ctx.agentId;
    return {
        identity,
        connection,
        agentRetired,
        offers: {
            register: mayManage && !agentRetired && connection === 'CONNECTED'
                && (identity.state === 'NONE' || identity.state === 'DELETED'),
            remove: mayManage && (identity.state === 'ACTIVE' || identity.state === 'DISABLED'),
            retryDisable: mayManage && agentRetired && identity.state === 'ACTIVE',
        },
    };
}

function assertPerson(ctx: RequestContext, act: string): void {
    if (ctx.apiKeyId || ctx.agentId) {
        throw forbidden(`${act} is a person's act; an API key or an agent cannot perform it.`, {
            reason: 'AGENT_365_PERSON_ONLY',
        });
    }
}

/**
 * Register one agent with Agent 365: create its Entra agent identity in the
 * customer's tenant, with the owner as sponsor (owner decisions 1, 2 and 4).
 */
export async function registerAgentWithAgent365(ctx: RequestContext, agentId: string): Promise<AgentEntraIdentityView> {
    assertAgentGovernanceWrite(ctx, 'agent_registry');
    assertPerson(ctx, 'Registering an agent with Microsoft Agent 365');

    const agent = await runInTenantContext(ctx, (db) =>
        db.registeredAgent.findFirst({
            where: { id: agentId, tenantId: ctx.tenantId, deletedAt: null },
            select: { id: true, name: true, status: true, ownerUserId: true },
        }),
    );
    if (!agent) throw notFound('Agent not found');
    if (agent.status === 'RETIRED') {
        throw new ConflictError('A retired agent cannot be registered with Microsoft Agent 365.', {
            reason: 'AGENT_RETIRED',
        });
    }

    const conn = await readAgent365Connection(tenantDb(ctx), ctx.tenantId);
    if (!conn.ok) {
        throw new ConflictError(CONNECTION_REFUSAL_MESSAGE[conn.reason], { reason: conn.reason });
    }
    const sponsor = await resolveOwnerSponsor(tenantDb(ctx), ctx.tenantId, agent.ownerUserId, conn.connection.entraTenantId);
    if (!sponsor.ok) {
        throw new ConflictError(SPONSOR_REFUSAL_MESSAGE[sponsor.reason], { reason: sponsor.reason });
    }

    const claimId = await claim(ctx, agent.id, conn.connection, sponsor.sponsorObjectId);

    const issued = await requestBlueprintToken({
        tenantId: conn.connection.entraTenantId,
        clientId: conn.connection.blueprintAppId,
        clientSecret: conn.connection.clientSecret,
    });
    if (!issued.ok) {
        await releaseClaim(ctx, claimId);
        throw new ConflictError(tokenRefusalMessage(issued.outcome), { reason: `TOKEN_${issued.outcome}` });
    }
    const created = await createAgentIdentity(issued.token, {
        displayName: displayNameFor(agent),
        blueprintAppId: conn.connection.blueprintAppId,
        sponsorObjectId: sponsor.sponsorObjectId,
    });
    if (!created.ok) {
        await releaseClaim(ctx, claimId);
        throw new ConflictError(graphFailureMessage(created.failure, 'create'), { reason: `GRAPH_${created.failure}` });
    }

    const row = await runInTenantContext(ctx, async (db) => {
        const updated = await db.agentEntraIdentity.update({
            where: { id: claimId },
            data: {
                state: 'ACTIVE',
                entraObjectId: created.identity.objectId,
                entraAppId: created.identity.appId,
                registeredAt: new Date(),
                registeredByUserId: ctx.userId,
                deletedAt: null,
                deletedByUserId: null,
                disabledAt: null,
            },
            select: VIEW_SELECT,
        });
        await logEvent(db, ctx, {
            action: 'AGENT_ENTRA_IDENTITY_CREATED',
            entityType: 'RegisteredAgent',
            entityId: agent.id,
            details: 'Created the agent\'s Entra agent identity for Microsoft Agent 365',
            detailsJson: {
                category: 'access',
                operation: 'grant',
                summary: 'Entra agent identity created in the customer\'s tenant',
            },
            metadata: {
                connectionId: conn.connection.connectionId,
                entraObjectId: created.identity.objectId,
                entraAppId: created.identity.appId,
            },
        });
        return updated;
    });
    return toView(row);
}

/**
 * Remove one agent's Entra agent identity: delete it in Entra, then mark the
 * row DELETED. A 404 from Graph is success (somebody removed it first).
 */
export async function removeAgentEntraIdentity(ctx: RequestContext, agentId: string): Promise<AgentEntraIdentityView> {
    assertAgentGovernanceWrite(ctx, 'agent_registry');
    assertPerson(ctx, 'Removing an agent\'s Microsoft Agent 365 identity');

    const row = await runInTenantContext(ctx, (db) =>
        db.agentEntraIdentity.findFirst({
            where: { tenantId: ctx.tenantId, registeredAgentId: agentId },
            select: { id: true, state: true, connectionId: true, entraObjectId: true },
        }),
    );
    if (!row || (row.state !== 'ACTIVE' && row.state !== 'DISABLED') || !row.entraObjectId) {
        throw new ConflictError('This agent has no Microsoft Agent 365 identity to remove.', { reason: 'NO_ACTIVE_IDENTITY' });
    }
    const conn = await readAgent365Connection(tenantDb(ctx), ctx.tenantId, { connectionId: row.connectionId });
    if (!conn.ok) {
        throw new ConflictError(CONNECTION_REFUSAL_MESSAGE[conn.reason], { reason: conn.reason });
    }
    const issued = await requestBlueprintToken({
        tenantId: conn.connection.entraTenantId,
        clientId: conn.connection.blueprintAppId,
        clientSecret: conn.connection.clientSecret,
    });
    if (!issued.ok) {
        throw new ConflictError(tokenRefusalMessage(issued.outcome), { reason: `TOKEN_${issued.outcome}` });
    }
    const deleted = await deleteAgentIdentity(issued.token, row.entraObjectId);
    if (!deleted.ok) {
        throw new ConflictError(graphFailureMessage(deleted.failure, 'delete'), { reason: `GRAPH_${deleted.failure}` });
    }

    const updated = await runInTenantContext(ctx, async (db) => {
        const out = await db.agentEntraIdentity.update({
            where: { id: row.id },
            data: { state: 'DELETED', deletedAt: new Date(), deletedByUserId: ctx.userId, disabledAt: null },
            select: VIEW_SELECT,
        });
        await logEvent(db, ctx, {
            action: 'AGENT_ENTRA_IDENTITY_DELETED',
            entityType: 'RegisteredAgent',
            entityId: agentId,
            details: 'Deleted the agent\'s Entra agent identity',
            detailsJson: {
                category: 'access',
                operation: 'revoke',
                summary: 'Entra agent identity deleted in the customer\'s tenant',
            },
            metadata: { entraObjectId: row.entraObjectId, alreadyGone: deleted.alreadyGone },
        });
        return out;
    });
    return toView(updated);
}

/**
 * Claim the agent with a PENDING row, or refuse. A DELETED row and a PENDING
 * row older than the claim window are taken over; an ACTIVE row or a fresh
 * PENDING one refuses. The unique key on the agent makes a concurrent claim
 * lose at the database.
 */
async function claim(
    ctx: RequestContext,
    agentId: string,
    conn: Agent365Connection,
    sponsorObjectId: string,
): Promise<string> {
    const staleBefore = new Date(Date.now() - PENDING_CLAIM_WINDOW_MS);
    const fresh = {
        state: 'PENDING',
        connectionId: conn.connectionId,
        entraTenantId: conn.entraTenantId,
        blueprintAppId: conn.blueprintAppId,
        sponsorObjectId,
        entraObjectId: null,
        entraAppId: null,
        registeredAt: null,
        registeredByUserId: ctx.userId,
        deletedAt: null,
        deletedByUserId: null,
        disabledAt: null,
    };
    return runInTenantContext(ctx, async (db) => {
        const existing = await db.agentEntraIdentity.findFirst({
            where: { tenantId: ctx.tenantId, registeredAgentId: agentId },
            select: { id: true, state: true, updatedAt: true },
        });
        if (!existing) {
            try {
                const row = await db.agentEntraIdentity.create({
                    data: { tenantId: ctx.tenantId, registeredAgentId: agentId, ...fresh },
                    select: { id: true },
                });
                return row.id;
            } catch (err) {
                if ((err as { code?: string }).code === 'P2002') throw alreadyClaimed();
                throw err;
            }
        }
        if (existing.state === 'ACTIVE') {
            throw new ConflictError('This agent is already registered with Microsoft Agent 365.', { reason: 'ALREADY_REGISTERED' });
        }
        // Conditional: only the row as it was read, so two takeovers cannot both win.
        const taken = await db.agentEntraIdentity.updateMany({
            where: {
                id: existing.id,
                OR: [{ state: 'DELETED' }, { state: 'PENDING', updatedAt: { lt: staleBefore } }],
                updatedAt: existing.updatedAt,
            },
            data: fresh,
        });
        if (taken.count !== 1) throw alreadyClaimed();
        return existing.id;
    });
}

function alreadyClaimed(): ConflictError {
    return new ConflictError('A registration for this agent is already in progress. Try again in a few minutes.', {
        reason: 'REGISTRATION_IN_PROGRESS',
    });
}

async function releaseClaim(ctx: RequestContext, claimId: string): Promise<void> {
    await runInTenantContext(ctx, (db) =>
        db.agentEntraIdentity.deleteMany({ where: { id: claimId, tenantId: ctx.tenantId, state: 'PENDING' } }),
    );
}

// ── Retirement (owner decision 5) ───────────────────────────────────────────

/** How the retirement's disable ended. */
export type RetirementDisableOutcome = 'NO_IDENTITY' | 'DISABLED' | 'ALREADY_GONE' | 'FAILED';

/**
 * Disable the agent's Entra identity after its retirement committed. Called by
 * `retireRegisteredAgent` with the retirement's own context, whose register
 * key is the authorisation: the disable is part of that act. NEVER THROWS: the
 * retirement has already happened, and a disable Graph did not confirm leaves
 * the row ACTIVE for the agent page's retry, never marked DISABLED.
 */
export async function disableEntraIdentityAfterRetirement(
    ctx: RequestContext,
    agentId: string,
): Promise<RetirementDisableOutcome> {
    try {
        return await disableActiveIdentity(ctx, agentId);
    } catch {
        return 'FAILED';
    }
}

/**
 * The agent page's retry of a retirement disable that did not complete: a
 * person with the register key, on a RETIRED agent whose identity is still
 * ACTIVE. Refuses by name when Graph does not confirm.
 */
export async function retryRetirementDisable(ctx: RequestContext, agentId: string): Promise<AgentEntraIdentityView> {
    assertAgentGovernanceWrite(ctx, 'agent_registry');
    assertPerson(ctx, 'Disabling an agent\'s Microsoft Agent 365 identity');
    const agent = await runInTenantContext(ctx, (db) =>
        db.registeredAgent.findFirst({
            where: { id: agentId, tenantId: ctx.tenantId, deletedAt: null },
            select: { status: true },
        }),
    );
    if (!agent) throw notFound('Agent not found');
    if (agent.status !== 'RETIRED') {
        throw new ConflictError('Only a retired agent\'s identity is disabled from here.', { reason: 'AGENT_NOT_RETIRED' });
    }
    const outcome = await disableActiveIdentity(ctx, agentId);
    if (outcome === 'NO_IDENTITY') {
        throw new ConflictError('This agent has no active Microsoft Agent 365 identity to disable.', { reason: 'NO_ACTIVE_IDENTITY' });
    }
    if (outcome === 'FAILED') {
        throw new ConflictError(
            'Microsoft Entra did not confirm the disable. Check the Microsoft Agent 365 connection and try again.',
            { reason: 'DISABLE_NOT_CONFIRMED' },
        );
    }
    const row = await runInTenantContext(ctx, (db) =>
        db.agentEntraIdentity.findFirst({ where: { tenantId: ctx.tenantId, registeredAgentId: agentId }, select: VIEW_SELECT }),
    );
    return toView(row);
}

async function disableActiveIdentity(ctx: RequestContext, agentId: string): Promise<RetirementDisableOutcome> {
    const row = await runInTenantContext(ctx, (db) =>
        db.agentEntraIdentity.findFirst({
            where: { tenantId: ctx.tenantId, registeredAgentId: agentId, state: 'ACTIVE' },
            select: { id: true, registeredAgentId: true, connectionId: true, entraObjectId: true },
        }),
    );
    if (!row || !row.entraObjectId) return 'NO_IDENTITY';
    const conn = await readAgent365Connection(tenantDb(ctx), ctx.tenantId, { connectionId: row.connectionId });
    if (!conn.ok) return 'FAILED';
    const issued = await requestBlueprintToken({
        tenantId: conn.connection.entraTenantId,
        clientId: conn.connection.blueprintAppId,
        clientSecret: conn.connection.clientSecret,
    });
    if (!issued.ok) return 'FAILED';
    const disabled = await disableAgentIdentity(issued.token, row.entraObjectId);
    const gone = !disabled.ok && disabled.failure === 'NOT_FOUND';
    if (!disabled.ok && !gone) return 'FAILED';

    await runInTenantContext(ctx, async (db) => {
        // Conditional on ACTIVE: a person removing it meanwhile wins.
        await db.agentEntraIdentity.updateMany({
            where: { id: row.id, state: 'ACTIVE' },
            data: gone
                ? { state: 'DELETED', deletedAt: new Date(), deletedByUserId: ctx.userId }
                : { state: 'DISABLED', disabledAt: new Date() },
        });
        await logEvent(db, ctx, {
            action: gone ? 'AGENT_ENTRA_IDENTITY_DELETED' : 'AGENT_ENTRA_IDENTITY_DISABLED',
            entityType: 'RegisteredAgent',
            entityId: row.registeredAgentId,
            details: gone
                ? 'The retired agent\'s Entra agent identity was already gone from Microsoft Entra'
                : 'Disabled the retired agent\'s Entra agent identity',
            detailsJson: {
                category: 'access',
                operation: 'revoke',
                summary: gone
                    ? 'Entra agent identity found already deleted at retirement'
                    : 'Entra agent identity disabled after the agent was retired',
            },
            metadata: { entraObjectId: row.entraObjectId, alreadyGone: !disabled.ok },
        });
    });
    return gone ? 'ALREADY_GONE' : 'DISABLED';
}

// ── The run gate (owner decision 3) ─────────────────────────────────────────

/** Why a run of an agent with an Entra identity is refused. */
export type AgentEntraIdentityRunRefusal =
    | 'IDENTITY_DISABLED'
    | 'IDENTITY_DELETED'
    | 'IDENTITY_UNREADABLE'
    | 'CONNECTION_UNAVAILABLE';

/**
 * Null when the run may go ahead; a reason when it must not. An agent with no
 * ACTIVE identity row is not gated: only an agent somebody registered with
 * Agent 365 answers to Entra. Every failure to read refuses: unknown is not
 * enabled.
 */
export async function agentEntraIdentityRunRefusal(
    tenantId: string,
    agentId: string | null | undefined,
): Promise<AgentEntraIdentityRunRefusal | null> {
    if (!agentId) return null;
    const row = await runInGlobalContext((db) =>
        db.agentEntraIdentity.findFirst({
            where: { tenantId, registeredAgentId: agentId, state: 'ACTIVE' },
            select: { connectionId: true, entraObjectId: true },
        }),
    );
    if (!row || !row.entraObjectId) return null;

    const conn = await readAgent365Connection(globalDb, tenantId, { connectionId: row.connectionId });
    if (!conn.ok) return 'CONNECTION_UNAVAILABLE';
    const issued = await requestBlueprintToken({
        tenantId: conn.connection.entraTenantId,
        clientId: conn.connection.blueprintAppId,
        clientSecret: conn.connection.clientSecret,
    });
    if (!issued.ok) return 'IDENTITY_UNREADABLE';
    const read = await readAgentIdentity(issued.token, row.entraObjectId);
    if (read.kind === 'NOT_FOUND') return 'IDENTITY_DELETED';
    if (read.kind === 'FAILED') return 'IDENTITY_UNREADABLE';
    return read.accountEnabled ? null : 'IDENTITY_DISABLED';
}

/** The sentence a refused run is failed or refused with. */
export const RUN_REFUSAL_MESSAGE: Record<AgentEntraIdentityRunRefusal, string> = {
    IDENTITY_DISABLED:
        'agent_entra_identity_disabled: this agent\'s Entra agent identity is disabled in Microsoft Entra, '
        + 'so it does not run. Re-enable it in Entra to let it run again.',
    IDENTITY_DELETED:
        'agent_entra_identity_deleted: this agent\'s Entra agent identity no longer exists in Microsoft Entra, '
        + 'so it does not run. Remove it from the agent\'s Agent 365 section and register it again.',
    IDENTITY_UNREADABLE:
        'agent_entra_identity_unreadable: this agent\'s Entra agent identity could not be read from Microsoft '
        + 'Entra, so it is not known to be enabled and the agent does not run.',
    CONNECTION_UNAVAILABLE:
        'agent_entra_identity_connection_unavailable: the Microsoft Agent 365 connection this agent\'s identity '
        + 'was made through is disabled or unreadable, so the identity cannot be checked and the agent does not run.',
};

// ── Sentences ───────────────────────────────────────────────────────────────

const CONNECTION_REFUSAL_MESSAGE: Record<Agent365ConnectionRefusal, string> = {
    NO_CONNECTION: 'Connect your Microsoft Agent 365 blueprint on Admin → Integrations first.',
    AMBIGUOUS_CONNECTION:
        'More than one Microsoft Agent 365 connection is enabled. Keep one enabled, then try again.',
    CONNECTION_UNREADABLE:
        'The Microsoft Agent 365 connection could not be read. Open it on Admin → Integrations, check it and save it again.',
};

const SPONSOR_REFUSAL_MESSAGE: Record<SponsorRefusal, string> = {
    OWNER_HAS_NO_ADDRESS: 'The agent\'s owner has no email address, so their Entra account cannot be found to sponsor the identity.',
    NO_ENTRA_DIRECTORY_SYNC:
        'No Microsoft Entra directory connection for the blueprint\'s tenant is enabled, so the agent\'s owner '
        + 'cannot be found to sponsor the identity. Connect Microsoft Entra ID for that tenant and let it sync.',
    OWNER_NOT_IN_DIRECTORY:
        'The agent\'s owner was not found in the synced Microsoft Entra directory by their email address, so '
        + 'they cannot sponsor the identity. Every Entra agent identity needs its owner as a sponsor.',
    OWNER_AMBIGUOUS_IN_DIRECTORY:
        'More than one account in the synced Microsoft Entra directory has the owner\'s email address, so the '
        + 'sponsor is not certain and no identity is created.',
};

function tokenRefusalMessage(outcome: BlueprintTokenRefusal): string {
    switch (outcome) {
        case 'RATE_LIMITED':
            return 'Microsoft Entra is limiting requests. Try again in a minute.';
        case 'UNREACHABLE':
            return 'Could not reach Microsoft Entra. Try again later.';
        default:
            return 'Microsoft Entra did not issue the blueprint a token. Test the Microsoft Agent 365 connection on Admin → Integrations.';
    }
}

function graphFailureMessage(failure: AgentIdentityGraphFailure, act: 'create' | 'delete'): string {
    switch (failure) {
        case 'FORBIDDEN':
            return `Microsoft Graph refused to ${act} the agent identity. The blueprint needs the permission AgentIdentity.CreateAsManager, granted by an administrator.`;
        case 'REJECTED':
            return `Microsoft Graph rejected the request to ${act} the agent identity. Check that the blueprint is an agent identity blueprint and that the owner's Entra account exists.`;
        case 'RATE_LIMITED':
            return 'Microsoft Graph is limiting requests. Try again in a minute.';
        case 'UNREACHABLE':
            return 'Could not reach Microsoft Graph. Try again later.';
        default:
            return `Microsoft Graph answered in a way Inflect does not recognise when asked to ${act} the agent identity. Try again later.`;
    }
}
