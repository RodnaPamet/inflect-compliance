/**
 * Microsoft Agent 365, Step 6b: a message in Teams or Outlook starts the
 * agent's run as the member who sent it, on real rows.
 *
 * Microsoft's token is the verifier's own unit test; here it is faked, and
 * what is held is what the usecase does with it:
 *   - the token is checked for the ADDRESSED identity: its two ids are the only
 *     audiences offered, and a refusal stores nothing;
 *   - MEMBERS ONLY (owner decision 1): a sender who is not an active member
 *     starts nothing, and the refusal is recorded and audited;
 *   - one MESSAGE trigger (decision 2): a version that does not allow it starts
 *     nothing; one that does starts a run on its `:message` key, as the member,
 *     with the message as the run's one declared input;
 *   - a redelivered activity starts nothing more, and a decided record is
 *     frozen for every writer.
 * Runs are admitted and enqueued, never executed: admission is the subject.
 */
const envOverride: Record<string, string | undefined> = { AGENT_PROFILES: '1', AGENT_DRIVER_TOOL_RUNNER: '1' };
jest.mock('@/env', () => {
    const actual = jest.requireActual('@/env') as { env: Record<string, unknown> };
    return {
        env: new Proxy(actual.env, {
            get: (target, key) => (typeof key === 'string' && key in envOverride ? envOverride[key] : Reflect.get(target, key)),
        }),
    };
});
jest.mock('@/app-layer/jobs/queue', () => ({
    ...jest.requireActual('@/app-layer/jobs/queue'),
    enqueue: jest.fn(async () => undefined),
}));
const mockVerify = jest.fn();
jest.mock('@/app-layer/integrations/providers/microsoft-agent-365/bot-framework-token', () => ({
    verifyBotFrameworkToken: (...a: unknown[]) => mockVerify(...a),
}));

// Run admission asks Graph whether the agent's Entra identity is still enabled;
// that read is 5's subject, not this one's.
jest.mock('@/app-layer/usecases/agent-entra-identity', () => ({
    ...jest.requireActual('@/app-layer/usecases/agent-entra-identity'),
    agentEntraIdentityRunRefusal: async () => null,
}));

import { MembershipStatus, PrismaClient, Role } from '@prisma/client';
import { randomUUID } from 'crypto';

import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { createTenantWithDek } from '@/lib/security/tenant-key-manager';
import { sealTenantSecret } from '@/lib/security/tenant-sealed';
import { handleInboundAgent365Message } from '@/app-layer/usecases/agent-365-messages';
import {
    approveAgentProfileVersion,
    createAgentProfile,
    createAgentProfileVersion,
    submitAgentProfileVersion,
} from '@/app-layer/usecases/agent-profiles';
import { resolvePinnedRunDefinition } from '@/app-layer/usecases/agent-profile-runs';
import { runInTenantContext } from '@/lib/db-context';
import type { AgentProfileVersionInput } from '@/app-layer/schemas/agent-profile.schemas';
import type { WritableProfileTrigger } from '@/lib/agentic/agent-profile';
import type { RequestContext } from '@/app-layer/types';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const SUITE = randomUUID().slice(0, 8);
const T = `a365m-${SUITE}`;
/** A second workspace, for isolation: it holds no identity of T's. */
const T2 = `a365m2-${SUITE}`;
const ENTRA_TENANT = '11111111-2222-4333-8444-555555555555';
const BLUEPRINT = 'bbbbbbbb-cccc-4ddd-8eee-ffffffffffff';
const AGENT_APP = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const MEMBER_OID = '0f0f0f0f-1111-4222-8333-444444444444';
const STRANGER_OID = '0e0e0e0e-1111-4222-8333-444444444444';
const SERVICE_URL = 'https://smba.trafficmanager.net/amer/';

const EMAILS = { author: `author@${T}.test`, reviewer: `reviewer@${T}.test`, member: `member@${T}.test`, stranger: `stranger@${T}.test` };
const ids: Record<string, string> = {};

const ctxFor = (role: string, userId: string): RequestContext => makeRequestContext(role, { tenantId: T, tenantSlug: T, userId });
const version = (allowedTriggers: WritableProfileTrigger[]): AgentProfileVersionInput => ({
    instructions: 'Answer the question from the open risks.',
    toolNames: ['list_risks'],
    skillRefs: [],
    modelTier: 'balanced',
    effort: 'medium',
    maxTurns: 10,
    outputKind: 'ANSWER_ONLY',
    allowedTriggers,
});

let activitySeq = 0;
function activity(over: Record<string, unknown> = {}, from: Record<string, unknown> = { aadObjectId: MEMBER_OID }) {
    activitySeq += 1;
    return {
        type: 'message',
        id: `act-${SUITE}-${activitySeq}`,
        channelId: 'agents',
        serviceUrl: SERVICE_URL,
        text: 'Which risks are open?',
        conversation: { id: `conv-${SUITE}`, tenantId: ENTRA_TENANT },
        from,
        recipient: { agenticAppId: AGENT_APP, tenantId: ENTRA_TENANT, role: 'agenticUser' },
        ...over,
    };
}
const deliver = (body: unknown, tenantSlug = T) =>
    handleInboundAgent365Message({ tenantSlug, authorization: 'Bearer a.b.c', body: JSON.stringify(body), requestId: `req-${SUITE}` });

async function seed(): Promise<void> {
    await createTenantWithDek({ id: T, name: T, slug: T });
    await createTenantWithDek({ id: T2, name: T2, slug: T2 });
    const roles: Array<[keyof typeof EMAILS, Role | null]> = [
        ['author', Role.OWNER],
        ['reviewer', Role.ADMIN],
        ['member', Role.EDITOR],
        ['stranger', null],
    ];
    for (const [name, role] of roles) {
        const user = await prisma.user.create({ data: { email: EMAILS[name], emailHash: hashForLookup(EMAILS[name]) } });
        ids[name] = user.id;
        if (role) await prisma.tenantMembership.create({ data: { tenantId: T, userId: user.id, role, status: MembershipStatus.ACTIVE } });
    }
    await prisma.tenantSecuritySettings.create({ data: { tenantId: T, agentDriver: 'TOOL_RUNNER' } });
    const connection = await prisma.integrationConnection.create({
        data: {
            tenantId: T,
            provider: 'microsoft-agent-365',
            name: 'Agent 365',
            isEnabled: true,
            configJson: { tenantId: ENTRA_TENANT, clientId: BLUEPRINT },
            secretEncrypted: await sealTenantSecret(T, JSON.stringify({ clientSecret: 'fixture' })), // pragma: allowlist secret — a fixture
        },
    });
    const directory = await prisma.integrationConnection.create({
        data: { tenantId: T, provider: 'entra-id', name: 'Entra', isEnabled: true, configJson: { tenantId: ENTRA_TENANT, clientId: BLUEPRINT } },
    });
    for (const [oid, email] of [[MEMBER_OID, EMAILS.member], [STRANGER_OID, EMAILS.stranger]] as const) {
        await prisma.connectedIdentityAccount.create({
            data: { tenantId: T, provider: 'entra-id', connectionId: directory.id, externalUserId: oid, email, syncedAt: new Date() },
        });
    }
    const aiSystem = await prisma.aiSystem.create({ data: { tenantId: T, name: `sys-${T}` } });
    const agent = await prisma.registeredAgent.create({
        data: {
            tenantId: T,
            aiSystemId: aiSystem.id,
            name: `agent ${T}`,
            autonomyLevel: 1,
            dataAccessScope: 'READ_TENANT_DATA',
            reversibility: 'REVERSIBLE',
            provenance: 'FIRST_PARTY',
            ownerUserId: ids.author,
            status: 'ACTIVE',
            riskTier: 'LOW',
            riskTierScoredAt: new Date(),
        },
    });
    ids.agent = agent.id;
    await prisma.registeredAgentTool.create({ data: { tenantId: T, agentId: agent.id, toolName: 'list_risks', grantedByUserId: ids.author } });
    const identity = await prisma.agentEntraIdentity.create({
        data: {
            tenantId: T,
            registeredAgentId: agent.id,
            connectionId: connection.id,
            state: 'ACTIVE',
            entraTenantId: ENTRA_TENANT,
            blueprintAppId: BLUEPRINT,
            entraObjectId: randomUUID(),
            entraAppId: AGENT_APP,
            registeredByUserId: ids.author,
            registeredAt: new Date(),
        },
    });
    ids.identity = identity.id;
    // Version 1 allows the Ask page only.
    const created = await createAgentProfile(ctxFor('OWNER', ids.author), agent.id, version(['ASK']));
    await submitAgentProfileVersion(ctxFor('OWNER', ids.author), agent.id, 1);
    await approveAgentProfileVersion(ctxFor('ADMIN', ids.reviewer), agent.id, 1, { instructionsHash: created.instructionsHash });
    ids.profile = created.profileId;
}

async function clear(): Promise<void> {
    const t = { tenantId: T };
    await prisma.agent365Message.deleteMany({ where: t });
    await prisma.workflowStep.deleteMany({ where: t });
    await prisma.aiDecisionLog.deleteMany({ where: t });
    await prisma.workflowRun.deleteMany({ where: t });
    await prisma.agentEntraIdentity.deleteMany({ where: t });
    await prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
        await tx.$executeRawUnsafe(`DELETE FROM "AgentProfileVersion" WHERE "tenantId" = $1`, T);
        await tx.$executeRawUnsafe(`DELETE FROM "AgentProfile" WHERE "tenantId" = $1`, T);
        await tx.$executeRawUnsafe(`DELETE FROM "TenantMembership" WHERE "tenantId" = $1`, T);
    });
    await prisma.registeredAgentTool.deleteMany({ where: t });
    await prisma.registeredAgent.deleteMany({ where: t });
    await prisma.aiSystem.deleteMany({ where: t });
    await prisma.connectedIdentityAccount.deleteMany({ where: t });
    await prisma.integrationConnection.deleteMany({ where: t });
    await prisma.tenantSecuritySettings.deleteMany({ where: t });
    await deleteAuditRowsForTenants(prisma, [T]);
    await prisma.user.deleteMany({ where: { emailHash: { in: Object.values(EMAILS).map((e) => hashForLookup(e)) } } });
    await prisma.tenant.deleteMany({ where: { id: { in: [T, T2] } } });
}

beforeAll(async () => {
    await clear();
    await seed();
});
beforeEach(() => {
    mockVerify.mockReset();
    mockVerify.mockResolvedValue({ ok: true, audience: AGENT_APP, claims: {} });
});
afterAll(async () => {
    await clear();
    await prisma.$disconnect();
});

const runsOfAgent = () => prisma.workflowRun.count({ where: { tenantId: T, agentId: ids.agent } });

describe('who may knock', () => {
    it('refuses a workspace that does not exist, before reading the activity', async () => {
        expect(await deliver(activity(), `no-such-${SUITE}`)).toEqual({ accepted: false, malformed: false, refusal: 'UNKNOWN_TENANT' });
        expect(mockVerify).not.toHaveBeenCalled();
    });

    it('refuses a message to an identity Inflect did not create, without checking any token', async () => {
        const r = await deliver(activity({ recipient: { agenticAppId: '12121212-1111-4222-8333-444444444444', tenantId: ENTRA_TENANT } }));
        expect(r).toEqual({ accepted: false, malformed: false, refusal: 'UNKNOWN_AGENT_IDENTITY' });
        expect(mockVerify).not.toHaveBeenCalled();
    });

    it("offers the token exactly the addressed identity's two ids, and stores nothing when it is refused", async () => {
        mockVerify.mockResolvedValue({ ok: false, refusal: 'AUDIENCE_NOT_OURS' });
        const before = await prisma.agent365Message.count({ where: { tenantId: T } });
        expect(await deliver(activity())).toEqual({ accepted: false, malformed: false, refusal: 'TOKEN_REFUSED' });
        expect(mockVerify).toHaveBeenCalledWith(
            expect.objectContaining({ acceptedAudiences: [BLUEPRINT, AGENT_APP], activityServiceUrl: SERVICE_URL, activityChannelId: 'agents' }),
        );
        expect(await prisma.agent365Message.count({ where: { tenantId: T } })).toBe(before);
    });

    it("refuses an activity naming another Entra tenant than the identity's", async () => {
        const other = '77777777-2222-4333-8444-555555555555';
        const r = await deliver(activity({ conversation: { id: 'c', tenantId: other }, recipient: { agenticAppId: AGENT_APP, tenantId: other } }));
        expect(r).toEqual({ accepted: false, malformed: false, refusal: 'TENANT_MISMATCH' });
    });

    it('ignores what is not a message', async () => {
        expect(await deliver(activity({ type: 'conversationUpdate' }))).toEqual({ accepted: true, handled: 'IGNORED' });
    });
});

describe('members only (owner decision 1)', () => {
    it('refuses a sender who is in the directory but not a member, records it and audits it', async () => {
        const r = await deliver(activity({}, { aadObjectId: STRANGER_OID }));
        expect(r).toMatchObject({ accepted: true, handled: 'DECIDED', outcome: 'REFUSED_NOT_A_MEMBER', runId: null });
        const row = await prisma.agent365Message.findUniqueOrThrow({ where: { id: (r as { messageId: string }).messageId } });
        expect(row).toMatchObject({ outcome: 'REFUSED_NOT_A_MEMBER', userId: null, senderObjectId: STRANGER_OID, runId: null });
        const audit = await prisma.auditLog.findFirst({ where: { tenantId: T, action: 'AGENT365_MESSAGE_REFUSED', entityId: row.id } });
        expect(audit?.detailsJson).toMatchObject({ after: { outcome: 'REFUSED_NOT_A_MEMBER', senderRefusal: 'NOT_AN_ACTIVE_MEMBER' } });
        expect(JSON.stringify(audit?.detailsJson)).not.toContain('Which risks');
    });

    it('refuses a sender the activity names no object id for', async () => {
        expect(await deliver(activity({}, { id: 'someone' }))).toMatchObject({ outcome: 'REFUSED_NOT_A_MEMBER' });
    });

    it('a deactivated member is no longer a member', async () => {
        await prisma.tenantMembership.update({ where: { tenantId_userId: { tenantId: T, userId: ids.member } }, data: { status: 'DEACTIVATED' } });
        try {
            expect(await deliver(activity())).toMatchObject({ outcome: 'REFUSED_NOT_A_MEMBER' });
        } finally {
            await prisma.tenantMembership.update({ where: { tenantId_userId: { tenantId: T, userId: ids.member } }, data: { status: 'ACTIVE' } });
        }
    });
});

describe('a member, one MESSAGE trigger (owner decision 2)', () => {
    it('refuses an empty message and one too long for a run', async () => {
        expect(await deliver(activity({ text: '   ' }))).toMatchObject({ outcome: 'REFUSED_EMPTY' });
        expect(await deliver(activity({ text: 'x'.repeat(4_001) }))).toMatchObject({ outcome: 'REFUSED_TOO_LONG' });
    });

    it('holds a message to 4,000 characters, not the 512 of an identifier (owner decision)', async () => {
        // Past 512 and inside 4,000: not too long. It goes on to the next check,
        // which refuses here because the version in force does not allow MESSAGE.
        expect(await deliver(activity({ text: 'x'.repeat(4_000) }))).toMatchObject({ outcome: 'REFUSED_TRIGGER_NOT_ALLOWED' });
    });

    it('refuses while the version in force does not allow MESSAGE', async () => {
        const runs = await runsOfAgent();
        expect(await deliver(activity())).toMatchObject({ outcome: 'REFUSED_TRIGGER_NOT_ALLOWED', runId: null });
        expect(await runsOfAgent()).toBe(runs);
    });

    it('starts a run as the member, on the message key, once the version allows it; a redelivery starts nothing', async () => {
        const created = await createAgentProfileVersion(ctxFor('OWNER', ids.author), ids.agent, version(['ASK', 'MESSAGE']));
        await submitAgentProfileVersion(ctxFor('OWNER', ids.author), ids.agent, 2);
        await approveAgentProfileVersion(ctxFor('ADMIN', ids.reviewer), ids.agent, 2, { instructionsHash: created.instructionsHash });

        const body = activity();
        const r = await deliver(body);
        const decided = await prisma.agent365Message.findUniqueOrThrow({ where: { id: (r as { messageId: string }).messageId } });
        // The refusal code beside the outcome, so a refused admission names itself.
        expect({ ...r, refusalCode: decided.refusalCode }).toMatchObject({ accepted: true, handled: 'DECIDED', outcome: 'STARTED', refusalCode: null });
        const runId = (r as { runId: string }).runId;
        const run = await prisma.workflowRun.findUniqueOrThrow({ where: { id: runId } });
        expect(run).toMatchObject({ tenantId: T, agentId: ids.agent, startedByUserId: ids.member, workflowKey: `agent-profile:${ids.profile}@v2:message` });

        // The worker rebuilds the same definition from what admission pinned:
        // the message is its one declared input.
        const def = await resolvePinnedRunDefinition(ctxFor('EDITOR', ids.member), run);
        expect(def?.requiredInput).toEqual(['message']);

        const row = await prisma.agent365Message.findFirstOrThrow({ where: { tenantId: T, runId } });
        expect(row).toMatchObject({ outcome: 'STARTED', userId: ids.member, channel: 'TEAMS', serviceUrl: SERVICE_URL });
        const audit = await prisma.auditLog.findFirst({ where: { tenantId: T, action: 'AGENT365_MESSAGE_RUN_STARTED', entityId: row.id } });
        expect(audit?.detailsJson).toMatchObject({ targetUserId: ids.member, after: { outcome: 'STARTED', runId } });

        const runs = await runsOfAgent();
        expect(await deliver(body)).toEqual({ accepted: true, handled: 'DUPLICATE' });
        expect(await runsOfAgent()).toBe(runs);
    });

    it('refuses while the agent is not ACTIVE', async () => {
        await prisma.registeredAgent.update({ where: { id: ids.agent }, data: { status: 'SUSPENDED' } });
        try {
            expect(await deliver(activity())).toMatchObject({ outcome: 'REFUSED_AGENT_UNAVAILABLE', runId: null });
        } finally {
            await prisma.registeredAgent.update({ where: { id: ids.agent }, data: { status: 'ACTIVE' } });
        }
    });
});

describe('one workspace never reaches another', () => {
    it("a delivery to another workspace's endpoint does not find this workspace's identity, and records nothing", async () => {
        const before = await prisma.agent365Message.count({ where: { tenantId: { in: [T, T2] } } });
        expect(await deliver(activity(), T2)).toEqual({ accepted: false, malformed: false, refusal: 'UNKNOWN_AGENT_IDENTITY' });
        expect(mockVerify).not.toHaveBeenCalled();
        expect(await prisma.agent365Message.count({ where: { tenantId: { in: [T, T2] } } })).toBe(before);
    });

    it("another workspace's context reads none of this workspace's message records", async () => {
        expect(await prisma.agent365Message.count({ where: { tenantId: T } })).toBeGreaterThan(0);
        const fromT2 = await runInTenantContext(makeRequestContext('OWNER', { tenantId: T2, tenantSlug: T2, userId: ids.author }), (db) =>
            db.agent365Message.count({ where: {} }),
        );
        expect(fromT2).toBe(0);
        const fromT = await runInTenantContext(ctxFor('OWNER', ids.author), (db) => db.agent365Message.count({ where: {} }));
        expect(fromT).toBeGreaterThan(0);
    });
});

describe('the record', () => {
    it('a decided message is frozen, for every writer', async () => {
        const row = await prisma.agent365Message.findFirstOrThrow({ where: { tenantId: T, outcome: { not: 'RECEIVED' } } });
        await expect(prisma.agent365Message.update({ where: { id: row.id }, data: { outcome: 'RECEIVED' } })).rejects.toThrow(/AGENT365_MESSAGE_DECIDED/);
    });

    it('the generic start path cannot use a message key', async () => {
        const { startWorkflowRun } = await import('@/app-layer/usecases/workflow-runs');
        const key = `agent-profile:${ids.profile}@v2:message`;
        await expect(
            startWorkflowRun({ ...ctxFor('EDITOR', ids.member), agentId: ids.agent }, key, { message: 'hi' }, { profileTrigger: 'ASK' }),
        ).rejects.toMatchObject({ details: { reason: 'PROFILE_MESSAGE_KEY' } });
        await expect(
            startWorkflowRun({ ...ctxFor('EDITOR', ids.member), agentId: ids.agent }, `agent-profile:${ids.profile}@v2`, {}, { profileTrigger: 'MESSAGE' }),
        ).rejects.toMatchObject({ details: { reason: 'PROFILE_MESSAGE_KEY' } });
    });
});
