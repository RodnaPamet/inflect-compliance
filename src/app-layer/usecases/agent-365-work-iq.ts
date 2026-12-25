/**
 * A member's Microsoft sign-in for Work IQ (Microsoft Agent 365, Step 5a).
 * The ONLY writer of `Agent365WorkIqToken`; the run-settle trigger deletes.
 *
 * Owner decisions of 2026-12-13:
 *   2. The member signs in through the CUSTOMER'S own client app, named on
 *      the Agent 365 connection (`workIqClientId` / `workIqClientSecret`).
 *   3. The token is held for ONE run: staged until the member's next run
 *      claims it, erased when that run settles, never refreshed.
 *   5. The Microsoft account must be the member's OWN: its object id must
 *      equal the member's account in the Entra directory sync of the
 *      blueprint's tenant (exact email, one account), the match the sponsor
 *      uses. Any other account is refused and nothing is stored.
 *
 * Who may connect: a PERSON (never an API key, an agent or a job) holding the
 * role-tier write, the same floor starting a run has. The routes add the run
 * pages' view keys.
 *
 * What is never stored or shown: the token (encrypted by the Epic B manifest,
 * returned only to the run that claimed it, through `readWorkIqTokenForRun`),
 * Entra's error text, and the member's address.
 */
import type { RequestContext } from '../types';
import { EXTERNAL_TOOL_PREFIX, parseExternalToolName } from '@/lib/mcp/external-tool-name';
import { MCP_SERVER_PROVIDER_ID } from '../integrations/providers/mcp-server-provider';
import { isWorkIqServerUrl } from '../integrations/providers/microsoft-agent-365/work-iq-server';
import type { PrismaTx } from '@/lib/db-context';
import { runInTenantContext, runInGlobalContext } from '@/lib/db-context';
import { badRequest, forbidden } from '@/lib/errors/types';
import { openTenantSecret } from '@/lib/security/tenant-sealed';
import { assertCanWrite } from '../policies/common';
import { logEvent } from '../events/audit';
import { ENTRA_GUID_SHAPE } from '../integrations/config-schema';
import { MICROSOFT_AGENT_365_PROVIDER_ID } from '../integrations/providers/microsoft-agent-365';
import {
    buildWorkIqAuthorizeUrl,
    exchangeWorkIqCode,
    workIqUserScopeOf,
    type WorkIqExchangeRefusal,
} from '../integrations/providers/microsoft-agent-365/work-iq-consent';
import {
    requestWorkIqOboToken,
    type WorkIqOboRefusal,
} from '../integrations/providers/microsoft-agent-365/work-iq-obo';
import type { TransientFailure } from '../integrations/providers/microsoft-agent-365/entra-token-exchange';
import {
    readAgent365Connection,
    resolveOwnerSponsor,
    type Agent365ConnectionRefusal,
    type SponsorRefusal,
    type WithDb,
} from './agent-entra-identity';

/** Why Work IQ cannot be connected in this workspace. */
export type WorkIqAvailability =
    | 'AVAILABLE'
    | 'NO_CONNECTION'
    | 'AMBIGUOUS_CONNECTION'
    | 'CONNECTION_UNREADABLE'
    | 'NOT_CONFIGURED';

/** How a "Connect Microsoft for Work IQ" round trip ended. Closed: each is one sentence in the UI. */
export const WORK_IQ_CONNECT_OUTCOMES = [
    'connected',
    'flow_invalid',
    'declined',
    'not_available',
    'consent_required',
    'exchange_failed',
    'not_your_account',
    'no_directory_match',
] as const;
export type WorkIqConnectOutcome = (typeof WORK_IQ_CONNECT_OUTCOMES)[number];

export interface WorkIqStatus {
    availability: WorkIqAvailability;
    /** The member's staged token, if any: when it stops working. Never the token. */
    staged: { expiresAt: string } | null;
    /** Whether this viewer may connect (a person with the role-tier write). */
    mayConnect: boolean;
}

export interface WorkIqClient {
    connectionId: string;
    entraTenantId: string;
    blueprintAppId: string;
    clientId: string;
    clientSecret: string;
    scope: string;
}

export const tenantDb = (ctx: RequestContext): WithDb => (fn) => runInTenantContext(ctx, fn);

export function isPerson(ctx: RequestContext): boolean {
    return !ctx.apiKeyId && !ctx.agentId && (ctx.actorType === undefined || ctx.actorType === 'USER');
}

function assertPersonWithWrite(ctx: RequestContext): void {
    if (!isPerson(ctx)) {
        throw forbidden(
            'Connecting Microsoft for Work IQ is a person\'s act; an API key, an agent or a job cannot perform it.',
            { reason: 'WORK_IQ_NOT_A_PERSON' },
        );
    }
    assertCanWrite(ctx);
}

/**
 * The workspace's one enabled Agent 365 connection with a Work IQ sign-in app.
 * Read with the connection's own rule (exactly one enabled connection).
 */
export async function readWorkIqClient(
    withDb: WithDb,
    tenantId: string,
): Promise<{ ok: true; client: WorkIqClient } | { ok: false; availability: Exclude<WorkIqAvailability, 'AVAILABLE'> }> {
    const rows = await withDb((db) =>
        db.integrationConnection.findMany({
            where: { tenantId, provider: MICROSOFT_AGENT_365_PROVIDER_ID, isEnabled: true },
            select: { id: true, configJson: true, secretEncrypted: true },
            take: 2,
            orderBy: { id: 'asc' },
        }),
    );
    if (rows.length === 0) return { ok: false, availability: 'NO_CONNECTION' };
    if (rows.length > 1) return { ok: false, availability: 'AMBIGUOUS_CONNECTION' };
    const row = rows[0];
    const config = (row.configJson ?? {}) as Record<string, unknown>;
    const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
    const entraTenantId = text(config.tenantId);
    const blueprintAppId = text(config.clientId);
    const clientId = text(config.workIqClientId);
    if (!clientId) return { ok: false, availability: 'NOT_CONFIGURED' };

    let clientSecret = '';
    try {
        const secrets: unknown = row.secretEncrypted ? JSON.parse(await openTenantSecret(tenantId, row.secretEncrypted)) : null;
        clientSecret = text((secrets as { workIqClientSecret?: unknown } | null)?.workIqClientSecret);
    } catch {
        return { ok: false, availability: 'CONNECTION_UNREADABLE' };
    }
    const scope = workIqUserScopeOf(config, blueprintAppId);
    if (
        !ENTRA_GUID_SHAPE.test(entraTenantId) ||
        !ENTRA_GUID_SHAPE.test(blueprintAppId) ||
        !ENTRA_GUID_SHAPE.test(clientId) ||
        !clientSecret ||
        !scope
    ) {
        return { ok: false, availability: clientSecret ? 'CONNECTION_UNREADABLE' : 'NOT_CONFIGURED' };
    }
    return { ok: true, client: { connectionId: row.id, entraTenantId, blueprintAppId, clientId, clientSecret, scope } };
}

/** Drop this member's staged token if it has expired. */
async function dropExpiredStaged(db: PrismaTx, tenantId: string, userId: string, now: Date): Promise<void> {
    await db.agent365WorkIqToken.deleteMany({ where: { tenantId, userId, runId: null, expiresAt: { lte: now } } });
}

export async function getWorkIqStatus(ctx: RequestContext, now: Date = new Date()): Promise<WorkIqStatus> {
    const client = await readWorkIqClient(tenantDb(ctx), ctx.tenantId);
    const staged = await runInTenantContext(ctx, async (db) => {
        await dropExpiredStaged(db, ctx.tenantId, ctx.userId, now);
        return db.agent365WorkIqToken.findFirst({
            where: { tenantId: ctx.tenantId, userId: ctx.userId, runId: null },
            select: { expiresAt: true },
        });
    });
    return {
        availability: client.ok ? 'AVAILABLE' : client.availability,
        staged: staged ? { expiresAt: staged.expiresAt.toISOString() } : null,
        mayConnect: isPerson(ctx) && Boolean(ctx.permissions?.canWrite),
    };
}

/** The Microsoft sign-in URL for this member. Refused unless Work IQ is available. */
export async function startWorkIqConsent(
    ctx: RequestContext,
    input: { redirectUri: string; state: string; codeChallenge: string },
): Promise<{ authorizeUrl: string }> {
    assertPersonWithWrite(ctx);
    const client = await readWorkIqClient(tenantDb(ctx), ctx.tenantId);
    if (!client.ok) {
        throw badRequest('Work IQ is not set up on this workspace\'s Microsoft Agent 365 connection.', {
            reason: 'WORK_IQ_NOT_AVAILABLE',
            availability: client.availability,
        });
    }
    return {
        authorizeUrl: buildWorkIqAuthorizeUrl({
            entraTenantId: client.client.entraTenantId,
            clientId: client.client.clientId,
            redirectUri: input.redirectUri,
            scope: client.client.scope,
            state: input.state,
            codeChallenge: input.codeChallenge,
        }),
    };
}

export const EXCHANGE_OUTCOME: Record<WorkIqExchangeRefusal, Exclude<WorkIqConnectOutcome, 'connected'>> = {
    EXCHANGE_REFUSED: 'exchange_failed',
    CONSENT_REQUIRED: 'consent_required',
    UNREACHABLE: 'exchange_failed',
    WRONG_TENANT: 'not_your_account',
    NOT_FOR_THE_BLUEPRINT: 'exchange_failed',
    NOT_DELEGATED: 'exchange_failed',
    UNREADABLE: 'exchange_failed',
};

export const SPONSOR_OUTCOME: Record<SponsorRefusal, Exclude<WorkIqConnectOutcome, 'connected'>> = {
    OWNER_HAS_NO_ADDRESS: 'no_directory_match',
    NO_ENTRA_DIRECTORY_SYNC: 'no_directory_match',
    OWNER_NOT_IN_DIRECTORY: 'no_directory_match',
    OWNER_AMBIGUOUS_IN_DIRECTORY: 'no_directory_match',
};

/**
 * The callback's work: exchange the code, hold the token to the member's own
 * account, and stage it, replacing any staged token of theirs. Returns the
 * outcome; every failure is audited with its code and nothing is stored.
 */
export async function completeWorkIqConsent(
    ctx: RequestContext,
    input: { code: string; codeVerifier: string; redirectUri: string; now?: () => number },
): Promise<WorkIqConnectOutcome> {
    assertPersonWithWrite(ctx);
    const client = await readWorkIqClient(tenantDb(ctx), ctx.tenantId);
    if (!client.ok) return recordFailure(ctx, 'not_available', client.availability);

    const exchanged = await exchangeWorkIqCode({
        entraTenantId: client.client.entraTenantId,
        clientId: client.client.clientId,
        clientSecret: client.client.clientSecret,
        code: input.code,
        redirectUri: input.redirectUri,
        codeVerifier: input.codeVerifier,
        scope: client.client.scope,
        now: input.now,
    });
    if (!exchanged.ok) return recordFailure(ctx, EXCHANGE_OUTCOME[exchanged.refusal], exchanged.refusal);

    // The member's own account (decision 5): the directory sync's account for
    // their address, in the blueprint's tenant, exactly one.
    const own = await resolveOwnerSponsor(tenantDb(ctx), ctx.tenantId, ctx.userId, client.client.entraTenantId);
    if (!own.ok) return recordFailure(ctx, SPONSOR_OUTCOME[own.reason], own.reason);
    if (own.sponsorObjectId.toLowerCase() !== exchanged.objectId) {
        return recordFailure(ctx, 'not_your_account', 'ACCOUNT_IS_NOT_THE_MEMBERS');
    }

    await runInTenantContext(ctx, async (db) => {
        await db.agent365WorkIqToken.deleteMany({ where: { tenantId: ctx.tenantId, userId: ctx.userId, runId: null } });
        const row = await db.agent365WorkIqToken.create({
            data: {
                tenantId: ctx.tenantId,
                userId: ctx.userId,
                connectionId: client.client.connectionId,
                entraObjectId: exchanged.objectId,
                tokenEncrypted: exchanged.accessToken,
                expiresAt: exchanged.expiresAt,
            },
            select: { id: true, expiresAt: true },
        });
        await logEvent(db, ctx, {
            action: 'AGENT365_WORK_IQ_CONNECTED',
            entityType: 'Agent365WorkIqToken',
            entityId: row.id,
            details: 'Connected Microsoft for Work IQ, for the next agent run',
            detailsJson: {
                category: 'custom',
                entityName: 'Agent365WorkIqToken',
                operation: 'work_iq_connected',
                after: { connectionId: client.client.connectionId, expiresAt: row.expiresAt.toISOString() },
            },
        });
    });
    return 'connected';
}

async function recordFailure(ctx: RequestContext, outcome: WorkIqConnectOutcome, code: string): Promise<WorkIqConnectOutcome> {
    // Both values are closed codes of ours (an outcome and a refusal name);
    // nothing Entra wrote and no token reaches the row.
    const failure = { outcome, code };
    await runInTenantContext(ctx, (db) => logEvent(db, ctx, {
        action: 'AGENT365_WORK_IQ_CONNECT_FAILED',
        entityType: 'Agent365WorkIqToken',
        entityId: ctx.userId,
        details: `Connecting Microsoft for Work IQ failed: ${failure.outcome}`,
        detailsJson: {
            category: 'custom',
            entityName: 'Agent365WorkIqToken',
            operation: 'work_iq_connect_failed',
            after: { outcome: failure.outcome, code: failure.code },
        },
    }));
    return outcome;
}

/** Forget the member's staged token. A token a run has claimed stays with that run. */
export async function disconnectWorkIq(ctx: RequestContext): Promise<{ removed: boolean }> {
    if (!isPerson(ctx)) {
        throw forbidden('Only the person who connected can disconnect.', { reason: 'WORK_IQ_NOT_A_PERSON' });
    }
    const removed = await runInTenantContext(ctx, async (db) => {
        const result = await db.agent365WorkIqToken.deleteMany({
            where: { tenantId: ctx.tenantId, userId: ctx.userId, runId: null },
        });
        if (result.count > 0) {
            await logEvent(db, ctx, {
                action: 'AGENT365_WORK_IQ_DISCONNECTED',
                entityType: 'Agent365WorkIqToken',
                entityId: ctx.userId,
                details: 'Disconnected Microsoft for Work IQ',
                detailsJson: { category: 'custom', entityName: 'Agent365WorkIqToken', operation: 'work_iq_disconnected' },
            });
        }
        return result.count;
    });
    return { removed: removed > 0 };
}

export type WorkIqClaimRefusal = 'NOT_CONNECTED' | 'EXPIRED' | 'RUN_ALREADY_HOLDS_ONE';

/**
 * A run started by the member takes their staged token (Step 5b calls this at
 * admission, in the run's own transaction). Conditional on the row still
 * being staged and live, so two runs never share one token.
 */
export async function claimWorkIqTokenForRun(
    db: PrismaTx,
    ctx: Pick<RequestContext, 'tenantId' | 'userId'>,
    runId: string,
    now: Date = new Date(),
): Promise<{ ok: true; expiresAt: Date } | { ok: false; reason: WorkIqClaimRefusal }> {
    await dropExpiredStaged(db, ctx.tenantId, ctx.userId, now);
    const staged = await db.agent365WorkIqToken.findFirst({
        where: { tenantId: ctx.tenantId, userId: ctx.userId, runId: null },
        select: { id: true, expiresAt: true },
    });
    if (!staged) return { ok: false, reason: 'NOT_CONNECTED' };
    try {
        const claimed = await db.agent365WorkIqToken.updateMany({
            where: { id: staged.id, tenantId: ctx.tenantId, runId: null, expiresAt: { gt: now } },
            data: { runId, claimedAt: now },
        });
        if (claimed.count === 0) return { ok: false, reason: 'EXPIRED' };
    } catch (err) {
        if ((err as { code?: string }).code === 'P2002') return { ok: false, reason: 'RUN_ALREADY_HOLDS_ONE' };
        throw err;
    }
    return { ok: true, expiresAt: staged.expiresAt };
}

/**
 * Whether a run may claim its starter's Work IQ sign-in (owner decision
 * 2026-12-13, Step 5b3): only a run the member starts themselves, as the
 * agent. An Ask, a Test run or a run started by hand qualifies; a run an
 * automation rule, an API key, an A2A delivery or a job starts never does,
 * whoever it is attributed to, because the member is not there when it fires.
 * Nor does a run a module asks for (`DELEGATION`): the module may start it
 * long after the member handed the work over, and its answer goes to everybody
 * who sees the record, which a person's own mail and files must not.
 */
export function runMayClaimWorkIq(
    ctx: Pick<RequestContext, 'agentId' | 'apiKeyId' | 'actorType' | 'a2aInbound'>,
    start: { parentExecutionId?: string | null; profileTrigger?: string },
): boolean {
    if (!ctx.agentId) return false;
    if (ctx.apiKeyId || ctx.a2aInbound) return false;
    if (ctx.actorType !== undefined && ctx.actorType !== 'USER') return false;
    if (start.parentExecutionId) return false;
    return start.profileTrigger !== 'AUTOMATION' && start.profileTrigger !== 'DELEGATION';
}

/**
 * Whether an agent holds a grant on a tool of an enabled Work IQ connection.
 * A run claims its member's sign-in only then, so a run that cannot use Work
 * IQ never spends it.
 */
async function agentHoldsWorkIqGrant(db: PrismaTx, tenantId: string, agentId: string): Promise<boolean> {
    const grants = await db.registeredAgentTool.findMany({
        where: { tenantId, agentId, toolName: { startsWith: EXTERNAL_TOOL_PREFIX } },
        select: { toolName: true },
        take: 500,
    });
    const connectionIds = [
        ...new Set(grants.map((g) => parseExternalToolName(g.toolName)?.connectionId).filter((id): id is string => !!id)),
    ];
    if (connectionIds.length === 0) return false;
    const connections = await db.integrationConnection.findMany({
        where: { tenantId, id: { in: connectionIds }, provider: MCP_SERVER_PROVIDER_ID, isEnabled: true },
        select: { configJson: true },
        take: connectionIds.length,
    });
    return connections.some((c) => isWorkIqServerUrl((c.configJson as { url?: unknown } | null)?.url));
}

export type WorkIqAdmissionOutcome = 'CLAIMED' | 'NO_WORK_IQ_GRANT' | WorkIqClaimRefusal;

/**
 * The claim at run admission (Step 5b3), inside the transaction that creates
 * the run, for a run `runMayClaimWorkIq` admitted. The run starts whatever the
 * answer: without a claimed sign-in it is simply offered no Work IQ tool.
 */
export async function claimWorkIqAtAdmission(
    db: PrismaTx,
    ctx: Pick<RequestContext, 'tenantId' | 'userId' | 'agentId'>,
    runId: string,
    now: Date = new Date(),
): Promise<WorkIqAdmissionOutcome> {
    if (!ctx.agentId || !(await agentHoldsWorkIqGrant(db, ctx.tenantId, ctx.agentId))) return 'NO_WORK_IQ_GRANT';
    const claimed = await claimWorkIqTokenForRun(db, ctx, runId, now);
    return claimed.ok ? 'CLAIMED' : claimed.reason;
}

/** The token a run holds, while it still works. The only read of the token. */
export async function readWorkIqTokenForRun(
    db: PrismaTx,
    tenantId: string,
    runId: string,
    now: Date = new Date(),
): Promise<{ accessToken: string; entraObjectId: string; expiresAt: Date } | null> {
    const row = await db.agent365WorkIqToken.findFirst({
        where: { tenantId, runId, expiresAt: { gt: now } },
        select: { tokenEncrypted: true, entraObjectId: true, expiresAt: true },
    });
    return row ? { accessToken: row.tokenEncrypted, entraObjectId: row.entraObjectId, expiresAt: row.expiresAt } : null;
}

export type WorkIqRunTokenRefusal =
    | 'NO_MEMBER_TOKEN'
    | 'RUN_HAS_NO_AGENT'
    | 'AGENT_IDENTITY_NOT_ACTIVE'
    | `CONNECTION_${Agent365ConnectionRefusal}`
    | 'CONNECTION_NOT_THE_IDENTITYS'
    | WorkIqOboRefusal;

export type WorkIqRunTokenResult =
    | { ok: true; token: string; memberObjectId: string; memberTokenExpiresAt: Date }
    | { ok: false; transient: TransientFailure }
    | { ok: false; refusal: WorkIqRunTokenRefusal };

/**
 * The Work IQ token a run acts with (Step 5b1): the member's claimed sign-in
 * token, exchanged on-behalf-of by the run's agent identity.
 *
 * Nothing here is stored: the exchanged token lives in the caller's memory for
 * the call it is asked for, and is asked for again on the next one. The run's
 * own token row is read, never written, and the reads finish before any
 * request leaves (no transaction is held across Entra).
 *
 * Refused, by name, unless the run holds a live token (the erase trigger
 * deletes it when the run settles), the run is an agent's, the agent's Entra
 * identity is ACTIVE, and the blueprint connection is the one the identity was
 * made through, in the same tenant and with the same blueprint.
 */
export async function workIqTokenForRun(
    ctx: RequestContext,
    runId: string,
    now: Date = new Date(),
): Promise<WorkIqRunTokenResult> {
    type RunRead =
        | { refusal: 'NO_MEMBER_TOKEN' | 'RUN_HAS_NO_AGENT' | 'AGENT_IDENTITY_NOT_ACTIVE' }
        | {
              member: { accessToken: string; entraObjectId: string; expiresAt: Date };
              identity: { connectionId: string; entraTenantId: string; blueprintAppId: string; entraAppId: string };
          };
    const read = await runInTenantContext(ctx, async (db): Promise<RunRead> => {
        const member = await readWorkIqTokenForRun(db, ctx.tenantId, runId, now);
        if (!member) return { refusal: 'NO_MEMBER_TOKEN' };
        const run = await db.workflowRun.findFirst({
            where: { id: runId, tenantId: ctx.tenantId },
            select: { agentId: true },
        });
        if (!run?.agentId) return { refusal: 'RUN_HAS_NO_AGENT' };
        const identity = await db.agentEntraIdentity.findFirst({
            where: { tenantId: ctx.tenantId, registeredAgentId: run.agentId },
            select: { state: true, connectionId: true, entraTenantId: true, blueprintAppId: true, entraAppId: true },
        });
        if (!identity || identity.state !== 'ACTIVE' || !identity.entraAppId) {
            return { refusal: 'AGENT_IDENTITY_NOT_ACTIVE' };
        }
        return {
            member,
            identity: {
                connectionId: identity.connectionId,
                entraTenantId: identity.entraTenantId,
                blueprintAppId: identity.blueprintAppId,
                entraAppId: identity.entraAppId,
            },
        };
    });
    if ('refusal' in read) return { ok: false, refusal: read.refusal };

    const withDb: WithDb = (fn) => runInTenantContext(ctx, fn);
    const conn = await readAgent365Connection(withDb, ctx.tenantId, { connectionId: read.identity.connectionId });
    if (!conn.ok) return { ok: false, refusal: `CONNECTION_${conn.reason}` };
    if (
        conn.connection.entraTenantId.toLowerCase() !== read.identity.entraTenantId.toLowerCase()
        || conn.connection.blueprintAppId.toLowerCase() !== read.identity.blueprintAppId.toLowerCase()
    ) {
        return { ok: false, refusal: 'CONNECTION_NOT_THE_IDENTITYS' };
    }

    const issued = await requestWorkIqOboToken({
        entraTenantId: conn.connection.entraTenantId,
        blueprintAppId: conn.connection.blueprintAppId,
        clientSecret: conn.connection.clientSecret,
        agentAppId: read.identity.entraAppId,
        memberAccessToken: read.member.accessToken,
        memberObjectId: read.member.entraObjectId,
    });
    if (!issued.ok) return issued;
    return {
        ok: true,
        token: issued.token,
        memberObjectId: read.member.entraObjectId,
        memberTokenExpiresAt: read.member.expiresAt,
    };
}

/** Remove expired tokens, staged or claimed, across every tenant. Run by the data-lifecycle job. */
export async function deleteExpiredWorkIqTokens(now: Date = new Date()): Promise<number> {
    const removed = await runInGlobalContext((db) =>
        db.agent365WorkIqToken.deleteMany({ where: { expiresAt: { lte: now } } }),
    );
    return removed.count;
}
