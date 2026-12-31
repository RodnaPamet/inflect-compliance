/**
 * A MESSAGE IN TEAMS OR OUTLOOK STARTS AN AGENT'S RUN (Agent 365 Step 6b).
 *
 * Microsoft delivers what somebody wrote to an agent's Entra identity to the
 * workspace's messaging endpoint. This decides, in order, and records the
 * outcome of every message it gets that far with:
 *
 *   1. the workspace exists and its edition admits the door;
 *   2. the activity is a message addressed to an agent identity Inflect
 *      created, ACTIVE, in this workspace;
 *   3. Microsoft's token is real and was issued for that identity
 *      (`verifyBotFrameworkToken`: issuer, keys, time, serviceUrl claim, and an
 *      audience that is either of the identity's two ids, owner decision of
 *      2026-12-13), and the activity names the identity's own Entra tenant;
 *   4. the identity's connection still names the tenant and the blueprint the
 *      identity was made through;
 *   5. the message is claimed (`RECEIVED`), so a redelivery starts nothing;
 *   6. the sender is a MEMBER (owner decision 1): their Entra object id maps
 *      to exactly one account in the workspace's Entra directory sync, that
 *      account's address to exactly one user, that user to an ACTIVE
 *      membership in a role that runs agents, and back again, through 5a's own
 *      rule (`resolveOwnerSponsor`), to the same object id. Anyone else gets
 *      one fixed reply (6c) and nothing runs; the refusal is audited;
 *   7. the message has words, and fits a run's input;
 *   8. the agent is ACTIVE, not stopped by a kill switch or a latched breaker;
 *   9. its profile has an approved version in force that allows MESSAGE;
 *  10. the run starts as that member, with the agent bound, on the profile's
 *      message key, with the message as its one input. Everything a run is
 *      admitted with (the budget, the engine, the Work IQ claim for a
 *      person-started run, owner decision 3) is `startWorkflowRun`'s.
 *
 * THE MESSAGE GRANTS NOTHING. The run holds exactly the member's own authority
 * intersected with the agent's grants, as an Ask does. Steps 1 to 4 decide
 * whether Microsoft is speaking; only step 6 decides who for.
 *
 * Nothing the sender wrote is stored here or logged: a started run seals the
 * message in its own context, and a refused message's text is dropped.
 *
 * @module app-layer/usecases/agent-365-messages
 */
import { runInGlobalContext } from '@/lib/db/rls-middleware';
import { runInTenantContext } from '@/lib/db-context';
import { hashForLookup } from '@/lib/security/encryption';
import { emailKey } from '@/lib/identity/email-key';
import { resolveKillState } from '@/lib/agentic/kill-switch';
import { readBreakerLatch } from '@/lib/agentic/circuit-breaker-store';
import { MAX_LONG_TEXT_INPUT_CHARS } from '@/lib/agentic/flue/run-message';
import { PROFILE_MESSAGE_INPUT_KEY, profileRunKey } from '@/lib/agentic/agent-profile';
import { sideDoorTenantWhere } from '@/lib/edition/edition';
import { AppError } from '@/lib/errors/types';
import { logger } from '@/lib/observability/logger';
import { CONFINED_ROLES } from '@/lib/roles';
import { buildSystemContext, resolveMemberContextWithReason } from '../context-system';
import { logEvent } from '../events/audit';
import type { RequestContext } from '../types';
import { ENTRA_GUID_SHAPE } from '../integrations/config-schema';
import { readAgentActivity, type AgentMessageActivity } from '../integrations/providers/microsoft-agent-365/activity';
import { verifyBotFrameworkToken } from '../integrations/providers/microsoft-agent-365/bot-framework-token';
import { readAgent365Connection, resolveOwnerSponsor, type WithDb } from './agent-entra-identity';
import { escapeLike } from '@/lib/db/like-text';

/** The roles that run no agent: their reach is a namespace of their own, or the projects that name them. */
const ROLES_THAT_RUN_NO_AGENT: ReadonlySet<string> = new Set(CONFINED_ROLES);

/** The Entra directory provider whose sync matches a sender to a member. */
const ENTRA_DIRECTORY_PROVIDER = 'entra-id';

/** At most this many synced accounts are read for one object id. */
const SENDER_ACCOUNT_CAP = 10;

export type Agent365MessageOutcome =
    | 'STARTED'
    | 'REFUSED_NOT_A_MEMBER'
    | 'REFUSED_AGENT_UNAVAILABLE'
    | 'REFUSED_NO_PROFILE'
    | 'REFUSED_TRIGGER_NOT_ALLOWED'
    | 'REFUSED_EMPTY'
    | 'REFUSED_TOO_LONG'
    | 'REFUSED_RUN';

/** Why a delivery was not accepted at all. Logged as a code, never answered with detail. */
export type Agent365DeliveryRefusal =
    | 'UNKNOWN_TENANT'
    | 'NOT_AN_ACTIVITY'
    | 'UNKNOWN_AGENT_IDENTITY'
    | 'TOKEN_REFUSED'
    | 'TENANT_MISMATCH'
    | 'CONNECTION_NOT_THE_IDENTITYS';

export interface InboundAgent365MessageRequest {
    readonly tenantSlug: string;
    readonly authorization: string | null;
    readonly body: string;
    readonly requestId: string;
}

/**
 * What became of a delivery. `accepted` deliveries are answered as received
 * (an ignored activity, a redelivery, a decided message); a refused one is
 * answered with nothing but the fact, `malformed` telling the route whether it
 * was the request's shape or its credential.
 */
export type InboundAgent365MessageResult =
    | { readonly accepted: true; readonly handled: 'IGNORED' | 'DUPLICATE' }
    | { readonly accepted: true; readonly handled: 'DECIDED'; readonly messageId: string; readonly outcome: Agent365MessageOutcome; readonly runId: string | null }
    | { readonly accepted: false; readonly malformed: boolean; readonly refusal: Agent365DeliveryRefusal };

interface IdentityRow {
    id: string;
    registeredAgentId: string;
    connectionId: string;
    entraTenantId: string;
    blueprintAppId: string;
    entraAppId: string | null;
}

/**
 * A delivery refused before anything was recorded. The log line carries the
 * door's code, a closed code from the check that refused (the token's or the
 * activity's), and the workspace id: never the activity or the token.
 */
function refusedDelivery(
    refusal: Agent365DeliveryRefusal,
    where: { tenantId?: string; detail?: string } = {},
): InboundAgent365MessageResult {
    logger.warn('agent365 message refused at the door', {
        component: 'agent365-messages',
        reason: refusal,
        tenantId: where.tenantId ?? null,
        detail: where.detail ?? null,
    });
    return { accepted: false, malformed: refusal === 'NOT_AN_ACTIVITY', refusal };
}

export async function handleInboundAgent365Message(req: InboundAgent365MessageRequest): Promise<InboundAgent365MessageResult> {
    // ── 1. The workspace, with the edition's side door asked in the lookup ──
    const tenant = await runInGlobalContext((db) =>
        db.tenant.findFirst({
            where: { slug: req.tenantSlug, deletedAt: null, ...sideDoorTenantWhere('agent365-message') },
            select: { id: true, slug: true },
        }),
    );
    if (!tenant) return refusedDelivery('UNKNOWN_TENANT');

    // ── 2. The activity ─────────────────────────────────────────────────────
    const reading = readAgentActivity(req.body);
    if (!reading.ok) return refusedDelivery('NOT_AN_ACTIVITY', { detail: reading.reason, tenantId: tenant.id });
    if (reading.activity.kind === 'IGNORED') return { accepted: true, handled: 'IGNORED' };
    const activity = reading.activity;

    const sys = buildSystemContext({
        tenantId: tenant.id,
        tenantSlug: tenant.slug,
        job: 'agent365-message',
        requestId: req.requestId,
        permissions: { canRead: true, canWrite: true, canAdmin: false, canAudit: false, canExport: false },
    });
    const tenantDb: WithDb = (fn) => runInTenantContext(sys, fn);

    const identity = await tenantDb((db) =>
        db.agentEntraIdentity.findFirst({
            where: { tenantId: tenant.id, state: 'ACTIVE', entraAppId: { equals: escapeLike(activity.recipientAppId), mode: 'insensitive' } },
            select: { id: true, registeredAgentId: true, connectionId: true, entraTenantId: true, blueprintAppId: true, entraAppId: true },
        }),
    );
    if (!identity || !identity.entraAppId) return refusedDelivery('UNKNOWN_AGENT_IDENTITY', { tenantId: tenant.id });

    // ── 3. Microsoft's token, for this identity ─────────────────────────────
    const verified = await verifyBotFrameworkToken({
        authorization: req.authorization,
        activityServiceUrl: activity.serviceUrl,
        activityChannelId: activity.channelId,
        acceptedAudiences: [identity.blueprintAppId, identity.entraAppId],
    });
    if (!verified.ok) return refusedDelivery('TOKEN_REFUSED', { detail: verified.refusal, tenantId: tenant.id });
    if (activity.entraTenantId !== identity.entraTenantId.toLowerCase()) {
        return refusedDelivery('TENANT_MISMATCH', { tenantId: tenant.id });
    }

    // ── 4. The connection the identity was made through, unchanged ──────────
    if (!(await connectionStillTheIdentitys(tenantDb, tenant.id, identity))) {
        return refusedDelivery('CONNECTION_NOT_THE_IDENTITYS', { tenantId: tenant.id });
    }

    // ── 5. The claim ────────────────────────────────────────────────────────
    const claim = await claimMessage(sys, identity, activity);
    if (!claim) return { accepted: true, handled: 'DUPLICATE' };

    // ── 6 to 10. The decision ───────────────────────────────────────────────
    const decision = await decide(sys, tenant, identity, activity);
    await recordDecision(sys, claim, identity, activity, decision);
    return {
        accepted: true,
        handled: 'DECIDED',
        messageId: claim,
        outcome: decision.outcome,
        runId: decision.outcome === 'STARTED' ? decision.runId : null,
    };
}

async function connectionStillTheIdentitys(withDb: WithDb, tenantId: string, identity: IdentityRow): Promise<boolean> {
    const read = await readAgent365Connection(withDb, tenantId, { connectionId: identity.connectionId });
    if (!read.ok) return false;
    return (
        read.connection.entraTenantId.toLowerCase() === identity.entraTenantId.toLowerCase() &&
        read.connection.blueprintAppId.toLowerCase() === identity.blueprintAppId.toLowerCase()
    );
}

/** Insert the RECEIVED row. Null when this activity was already delivered. */
async function claimMessage(sys: RequestContext, identity: IdentityRow, activity: AgentMessageActivity): Promise<string | null> {
    try {
        const row = await runInTenantContext(sys, (db) =>
            db.agent365Message.create({
                data: {
                    tenantId: sys.tenantId,
                    identityId: identity.id,
                    channel: activity.channel,
                    activityId: activity.activityId,
                    conversationId: activity.conversationId,
                    serviceUrl: activity.serviceUrl,
                    senderObjectId: activity.senderObjectId,
                    outcome: 'RECEIVED',
                },
                select: { id: true },
            }),
        );
        return row.id;
    } catch (err) {
        if ((err as { code?: unknown })?.code === 'P2002') return null;
        throw err;
    }
}

type Decision =
    | { outcome: 'STARTED'; userId: string; runId: string }
    | { outcome: 'REFUSED_NOT_A_MEMBER'; userId: null; reason: SenderRefusal }
    | { outcome: Exclude<Agent365MessageOutcome, 'STARTED' | 'REFUSED_NOT_A_MEMBER' | 'REFUSED_RUN'>; userId: string }
    | { outcome: 'REFUSED_RUN'; userId: string; refusalCode: string };

async function decide(
    sys: RequestContext,
    tenant: { id: string; slug: string },
    identity: IdentityRow,
    activity: AgentMessageActivity,
): Promise<Decision> {
    const tenantDb: WithDb = (fn) => runInTenantContext(sys, fn);
    const sender = await resolveSenderMember(tenantDb, tenant.id, identity.entraTenantId, activity.senderObjectId);
    if (!sender.ok) return { outcome: 'REFUSED_NOT_A_MEMBER', userId: null, reason: sender.reason };
    const userId = sender.userId;

    if (activity.text.length === 0) return { outcome: 'REFUSED_EMPTY', userId };
    if (activity.text.length > MAX_LONG_TEXT_INPUT_CHARS) return { outcome: 'REFUSED_TOO_LONG', userId };

    const agentId = identity.registeredAgentId;
    const agent = await tenantDb((db) =>
        db.registeredAgent.findFirst({ where: { id: agentId, tenantId: tenant.id, deletedAt: null }, select: { status: true } }),
    );
    if (!agent || agent.status !== 'ACTIVE') return { outcome: 'REFUSED_AGENT_UNAVAILABLE', userId };
    if (await resolveKillState(tenant.id, agentId)) return { outcome: 'REFUSED_AGENT_UNAVAILABLE', userId };
    if ((await readBreakerLatch(tenant.id, agentId))?.state === 'OPEN') return { outcome: 'REFUSED_AGENT_UNAVAILABLE', userId };

    const profile = await tenantDb((db) =>
        db.agentProfile.findFirst({ where: { tenantId: tenant.id, agentId }, select: { id: true, currentApprovedVersion: true } }),
    );
    if (!profile || profile.currentApprovedVersion === null) return { outcome: 'REFUSED_NO_PROFILE', userId };
    const version = await tenantDb((db) =>
        db.agentProfileVersion.findFirst({
            where: { tenantId: tenant.id, profileId: profile.id, version: profile.currentApprovedVersion! },
            select: { allowedTriggers: true },
        }),
    );
    if (!version || !version.allowedTriggers.includes('MESSAGE')) return { outcome: 'REFUSED_TRIGGER_NOT_ALLOWED', userId };

    // The member's own context, the agent bound: the authority an Ask carries.
    const member = sender.ctx;
    try {
        const { startWorkflowRun } = await import('./workflow-runs');
        const started = await startWorkflowRun(
            { ...member, agentId },
            profileRunKey(profile.id, profile.currentApprovedVersion, { message: true }),
            { [PROFILE_MESSAGE_INPUT_KEY]: activity.text },
            { profileTrigger: 'MESSAGE' },
        );
        return { outcome: 'STARTED', userId, runId: started.runId };
    } catch (err) {
        if (err instanceof AppError) return { outcome: 'REFUSED_RUN', userId, refusalCode: refusalCodeOf(err) };
        throw err;
    }
}

/** A closed code for an admission refusal: the error's named reason, or its code. */
function refusalCodeOf(err: AppError): string {
    const reason = (err.details as { reason?: unknown } | undefined)?.reason;
    const code = typeof reason === 'string' && /^[A-Z][A-Z0-9_]{1,80}$/.test(reason) ? reason : err.code;
    return code.slice(0, 96);
}

export type SenderRefusal =
    | 'NO_SENDER_OBJECT_ID'
    | 'NO_ENTRA_DIRECTORY_SYNC'
    | 'NOT_IN_DIRECTORY'
    | 'AMBIGUOUS_IN_DIRECTORY'
    | 'NO_USER'
    | 'NOT_AN_ACTIVE_MEMBER'
    | 'ROLE_RUNS_NO_AGENT'
    | 'NOT_THE_SAME_ACCOUNT_BACK';

/**
 * The member a sender's Entra object id names, or why none.
 *
 * Exact both ways. Forwards: the object id → the synced accounts carrying it
 * in a directory of the identity's own Entra tenant → one address → one user →
 * an ACTIVE membership in a role that runs agents. Back: 5a's own rule
 * (`resolveOwnerSponsor`) for that user must give the same object id, so the
 * match is the one the rest of Agent 365 already relies on, and a second
 * account carrying the address makes it ambiguous rather than a guess.
 */
export async function resolveSenderMember(
    withDb: WithDb,
    tenantId: string,
    entraTenantId: string,
    senderObjectId: string | null,
): Promise<{ ok: true; userId: string; ctx: RequestContext } | { ok: false; reason: SenderRefusal }> {
    if (!senderObjectId || !ENTRA_GUID_SHAPE.test(senderObjectId)) return { ok: false, reason: 'NO_SENDER_OBJECT_ID' };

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

    const accounts = await withDb((db) =>
        db.connectedIdentityAccount.findMany({
            where: {
                tenantId,
                provider: ENTRA_DIRECTORY_PROVIDER,
                connectionId: { in: sameTenant },
                status: 'ACTIVE',
                externalUserId: { equals: escapeLike(senderObjectId), mode: 'insensitive' },
            },
            select: { email: true },
            take: SENDER_ACCOUNT_CAP,
        }),
    );
    const keys = new Set(accounts.map((a) => emailKey(a.email)).filter((k): k is string => k !== null));
    if (keys.size === 0) return { ok: false, reason: 'NOT_IN_DIRECTORY' };
    if (keys.size > 1) return { ok: false, reason: 'AMBIGUOUS_IN_DIRECTORY' };
    const key = [...keys][0];

    const user = await withDb((db) => db.user.findUnique({ where: { emailHash: hashForLookup(key) }, select: { id: true } }));
    if (!user) return { ok: false, reason: 'NO_USER' };

    const member = await resolveMemberContextWithReason({ tenantId, userId: user.id, job: 'agent365-message' });
    if (!member.ok) return { ok: false, reason: 'NOT_AN_ACTIVE_MEMBER' };
    const membership = await withDb((db) =>
        db.tenantMembership.findUnique({ where: { tenantId_userId: { tenantId, userId: user.id } }, select: { role: true } }),
    );
    if (!membership || ROLES_THAT_RUN_NO_AGENT.has(membership.role)) return { ok: false, reason: 'ROLE_RUNS_NO_AGENT' };

    const back = await resolveOwnerSponsor(withDb, tenantId, user.id, entraTenantId);
    if (!back.ok || back.sponsorObjectId !== senderObjectId.toLowerCase()) return { ok: false, reason: 'NOT_THE_SAME_ACCOUNT_BACK' };

    return { ok: true, userId: user.id, ctx: member.ctx };
}

/** Move the claim to its decision, once, and audit it. */
async function recordDecision(
    sys: RequestContext,
    messageId: string,
    identity: IdentityRow,
    activity: AgentMessageActivity,
    decision: Decision,
): Promise<void> {
    await runInTenantContext(sys, async (db) => {
        const moved = await db.agent365Message.updateMany({
            where: { id: messageId, tenantId: sys.tenantId, outcome: 'RECEIVED' },
            data: {
                outcome: decision.outcome,
                userId: decision.userId,
                runId: decision.outcome === 'STARTED' ? decision.runId : null,
                refusalCode: decision.outcome === 'REFUSED_RUN' ? decision.refusalCode : null,
            },
        });
        if (moved.count !== 1) {
            logger.error('agent365 message claim was not moved to its decision', { component: 'agent365-messages', messageId });
            return;
        }
        const channel = activity.channel === 'OUTLOOK' ? 'Outlook' : 'Teams';
        // Ids and closed codes only: never the message, never an address. A
        // sender who is no member has no user id, so their refusal is its own
        // row, naming the record and the refusal and nobody else.
        if (decision.outcome === 'REFUSED_NOT_A_MEMBER') {
            await logEvent(db, sys, {
                action: 'AGENT365_MESSAGE_REFUSED',
                entityType: 'Agent365Message',
                entityId: messageId,
                details: `A ${channel} message to an agent was refused: the sender is not a member`,
                detailsJson: {
                    category: 'custom',
                    entityName: 'Agent365Message',
                    operation: 'agent365_message_refused',
                    after: {
                        outcome: decision.outcome,
                        channel: activity.channel,
                        identityId: identity.id,
                        agentId: identity.registeredAgentId,
                        senderRefusal: decision.reason,
                    },
                },
            });
            return;
        }
        const started = decision.outcome === 'STARTED';
        await logEvent(db, sys, {
            action: started ? 'AGENT365_MESSAGE_RUN_STARTED' : 'AGENT365_MESSAGE_REFUSED',
            entityType: 'Agent365Message',
            entityId: messageId,
            details: started ? `A ${channel} message started an agent run` : `A ${channel} message to an agent was refused: ${decision.outcome}`,
            detailsJson: {
                category: 'custom',
                entityName: 'Agent365Message',
                operation: started ? 'agent365_message_run_started' : 'agent365_message_refused',
                targetUserId: decision.userId,
                after: {
                    outcome: decision.outcome,
                    channel: activity.channel,
                    identityId: identity.id,
                    agentId: identity.registeredAgentId,
                    runId: decision.outcome === 'STARTED' ? decision.runId : null,
                    refusalCode: decision.outcome === 'REFUSED_RUN' ? decision.refusalCode : null,
                },
            },
        });
    });
}
