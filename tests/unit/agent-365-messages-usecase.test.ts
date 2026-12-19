/* eslint-disable @typescript-eslint/no-explicit-any -- standard
 * test-mock pattern; per-line typing has poor cost/benefit ratio. */
/**
 * Microsoft Agent 365, Step 6b: the door's decisions, one at a time.
 *
 * The integration suite drives a message end to end over real rows and a
 * faux token issuer. This suite answers each read directly, so every
 * outcome the door can reach is pinned to the condition that causes it:
 *
 *   - a body that is no activity is refused as malformed; a connection that
 *     no longer reads, or names another tenant or blueprint, refuses the
 *     delivery before anything is recorded;
 *   - a redelivery (the unique claim) starts nothing, and any other failure
 *     of the claim is not swallowed;
 *   - each way a sender fails to be a member is its own closed reason;
 *   - a kill switch, a latched breaker and a profile with nothing approved
 *     each refuse before a run is asked for;
 *   - an admission refusal is recorded with a closed code, its named reason
 *     when it has one, and anything else the run start throws is not;
 *   - a decision the claim lost to another writer is logged and audits
 *     nothing; an Outlook message is audited as one.
 */
const mockGlobalDb = { tenant: { findFirst: jest.fn() } };
const mockDb = {
    agentEntraIdentity: { findFirst: jest.fn() },
    agent365Message: { create: jest.fn(), updateMany: jest.fn() },
    registeredAgent: { findFirst: jest.fn() },
    agentProfile: { findFirst: jest.fn() },
    agentProfileVersion: { findFirst: jest.fn() },
    integrationConnection: { findMany: jest.fn() },
    connectedIdentityAccount: { findMany: jest.fn() },
    user: { findUnique: jest.fn() },
    tenantMembership: { findUnique: jest.fn() },
};
jest.mock('@/lib/db/rls-middleware', () => ({
    runInGlobalContext: (fn: (db: unknown) => unknown) => fn(mockGlobalDb),
}));
jest.mock('@/lib/db-context', () => ({
    runInTenantContext: (_ctx: unknown, fn: (db: unknown) => unknown) => fn(mockDb),
}));
jest.mock('@/lib/security/encryption', () => ({
    hashForLookup: (v: string) => `hash:${v}`,
}));
jest.mock('@/lib/edition/edition', () => ({
    sideDoorTenantWhere: () => ({}),
}));

const mockResolveKillState = jest.fn();
jest.mock('@/lib/agentic/kill-switch', () => ({
    resolveKillState: (...a: unknown[]) => mockResolveKillState(...a),
}));
const mockReadBreakerLatch = jest.fn();
jest.mock('@/lib/agentic/circuit-breaker-store', () => ({
    readBreakerLatch: (...a: unknown[]) => mockReadBreakerLatch(...a),
}));

const mockResolveMember = jest.fn();
jest.mock('@/app-layer/context-system', () => ({
    buildSystemContext: (input: { tenantId: string; tenantSlug?: string; job: string }) => ({
        tenantId: input.tenantId,
        tenantSlug: input.tenantSlug,
        requestId: `job:${input.job}`,
    }),
    resolveMemberContextWithReason: (...a: unknown[]) => mockResolveMember(...a),
}));

const mockLogEvent = jest.fn();
jest.mock('@/app-layer/events/audit', () => ({
    logEvent: (...a: unknown[]) => mockLogEvent(...a),
}));

const mockReadActivity = jest.fn();
jest.mock('@/app-layer/integrations/providers/microsoft-agent-365/activity', () => ({
    readAgentActivity: (...a: unknown[]) => mockReadActivity(...a),
}));
const mockVerifyToken = jest.fn();
jest.mock('@/app-layer/integrations/providers/microsoft-agent-365/bot-framework-token', () => ({
    verifyBotFrameworkToken: (...a: unknown[]) => mockVerifyToken(...a),
}));

const mockReadConnection = jest.fn();
const mockResolveSponsor = jest.fn();
jest.mock('@/app-layer/usecases/agent-entra-identity', () => ({
    readAgent365Connection: (...a: unknown[]) => mockReadConnection(...a),
    resolveOwnerSponsor: (...a: unknown[]) => mockResolveSponsor(...a),
}));

const mockStartRun = jest.fn();
jest.mock('@/app-layer/usecases/workflow-runs', () => ({
    startWorkflowRun: (...a: unknown[]) => mockStartRun(...a),
}));

const mockWarn = jest.fn();
const mockError = jest.fn();
jest.mock('@/lib/observability/logger', () => ({
    logger: { info: jest.fn(), debug: jest.fn(), warn: (...a: unknown[]) => mockWarn(...a), error: (...a: unknown[]) => mockError(...a) },
}));

import { handleInboundAgent365Message, resolveSenderMember } from '@/app-layer/usecases/agent-365-messages';
import { AppError, ForbiddenError } from '@/lib/errors/types';

const ENTRA_TENANT = '11111111-2222-3333-4444-555555555555';
const BLUEPRINT = 'aaaaaaaa-0000-0000-0000-000000000001';
const AGENT_APP = 'aaaaaaaa-0000-0000-0000-000000000002';
const SENDER = 'bbbbbbbb-0000-0000-0000-000000000003';

const REQUEST = { tenantSlug: 'acme', authorization: 'Bearer t', body: '{}', requestId: 'req-1' };

function activity(over: Record<string, unknown> = {}) {
    return {
        kind: 'MESSAGE',
        activityId: 'act-1',
        channelId: 'msteams',
        channel: 'TEAMS',
        serviceUrl: 'https://smba.trafficmanager.net/emea/',
        conversationId: 'conv-1',
        recipientAppId: AGENT_APP,
        entraTenantId: ENTRA_TENANT,
        senderObjectId: SENDER,
        text: 'Summarise the open risks',
        ...over,
    };
}

const memberCtx = { tenantId: 'tenant-1', userId: 'user-9', requestId: 'job:agent365-message' };

/** Every read answered for a member whose message starts a run. */
function aMemberWhoseMessageStarts(over: { activity?: Record<string, unknown> } = {}) {
    mockGlobalDb.tenant.findFirst.mockResolvedValue({ id: 'tenant-1', slug: 'acme' });
    mockReadActivity.mockReturnValue({ ok: true, activity: activity(over.activity) });
    mockDb.agentEntraIdentity.findFirst.mockResolvedValue({
        id: 'ident-1',
        registeredAgentId: 'agent-1',
        connectionId: 'conn-1',
        entraTenantId: ENTRA_TENANT.toUpperCase(),
        blueprintAppId: BLUEPRINT,
        entraAppId: AGENT_APP,
    });
    mockVerifyToken.mockResolvedValue({ ok: true });
    mockReadConnection.mockResolvedValue({
        ok: true,
        connection: { entraTenantId: ENTRA_TENANT, blueprintAppId: BLUEPRINT.toUpperCase() },
    });
    mockDb.agent365Message.create.mockResolvedValue({ id: 'msg-1' });
    mockDb.agent365Message.updateMany.mockResolvedValue({ count: 1 });

    mockDb.integrationConnection.findMany.mockResolvedValue([
        { id: 'dir-other', configJson: { tenantId: '99999999-0000-0000-0000-000000000000' } },
        { id: 'dir-none', configJson: null },
        { id: 'dir-1', configJson: { tenantId: ` ${ENTRA_TENANT.toUpperCase()} ` } },
    ]);
    mockDb.connectedIdentityAccount.findMany.mockResolvedValue([{ email: 'Ana@Acme.test' }, { email: 'ana@acme.test ' }]);
    mockDb.user.findUnique.mockResolvedValue({ id: 'user-9' });
    mockResolveMember.mockResolvedValue({ ok: true, ctx: memberCtx });
    mockDb.tenantMembership.findUnique.mockResolvedValue({ role: 'EDITOR' });
    mockResolveSponsor.mockResolvedValue({ ok: true, sponsorObjectId: SENDER });

    mockDb.registeredAgent.findFirst.mockResolvedValue({ status: 'ACTIVE' });
    mockResolveKillState.mockResolvedValue(null);
    mockReadBreakerLatch.mockResolvedValue(null);
    mockDb.agentProfile.findFirst.mockResolvedValue({ id: 'prof-1', currentApprovedVersion: 3 });
    mockDb.agentProfileVersion.findFirst.mockResolvedValue({ allowedTriggers: ['ASK', 'MESSAGE'] });
    mockStartRun.mockResolvedValue({ runId: 'run-1' });
}

/** The decision recorded on the claimed row. */
function recordedDecision() {
    expect(mockDb.agent365Message.updateMany).toHaveBeenCalledTimes(1);
    return mockDb.agent365Message.updateMany.mock.calls[0][0];
}

beforeEach(() => {
    jest.clearAllMocks();
    aMemberWhoseMessageStarts();
});

describe('the door', () => {
    it('a body that is no activity is refused as malformed, naming the reader’s reason', async () => {
        mockReadActivity.mockReturnValue({ ok: false, reason: 'NOT_JSON' });

        const result = await handleInboundAgent365Message(REQUEST);

        expect(result).toEqual({ accepted: false, malformed: true, refusal: 'NOT_AN_ACTIVITY' });
        expect(mockWarn).toHaveBeenCalledWith(
            'agent365 message refused at the door',
            expect.objectContaining({ reason: 'NOT_AN_ACTIVITY', detail: 'NOT_JSON', tenantId: 'tenant-1' }),
        );
        expect(mockDb.agentEntraIdentity.findFirst).not.toHaveBeenCalled();
    });

    it('an identity with no app id of its own is unknown, and no token is checked', async () => {
        mockDb.agentEntraIdentity.findFirst.mockResolvedValue({
            id: 'ident-1',
            registeredAgentId: 'agent-1',
            connectionId: 'conn-1',
            entraTenantId: ENTRA_TENANT,
            blueprintAppId: BLUEPRINT,
            entraAppId: null,
        });

        const result = await handleInboundAgent365Message(REQUEST);

        expect(result).toEqual({ accepted: false, malformed: false, refusal: 'UNKNOWN_AGENT_IDENTITY' });
        expect(mockVerifyToken).not.toHaveBeenCalled();
    });

    it('a connection that no longer reads refuses the delivery before anything is recorded', async () => {
        mockReadConnection.mockResolvedValue({ ok: false, reason: 'NOT_FOUND' });

        const result = await handleInboundAgent365Message(REQUEST);

        expect(result).toEqual({ accepted: false, malformed: false, refusal: 'CONNECTION_NOT_THE_IDENTITYS' });
        expect(mockReadConnection).toHaveBeenCalledWith(expect.any(Function), 'tenant-1', { connectionId: 'conn-1' });
        expect(mockDb.agent365Message.create).not.toHaveBeenCalled();
    });

    it.each([
        ['another Entra tenant', { entraTenantId: '99999999-0000-0000-0000-000000000000', blueprintAppId: BLUEPRINT }],
        ['another blueprint', { entraTenantId: ENTRA_TENANT, blueprintAppId: 'aaaaaaaa-0000-0000-0000-00000000ffff' }],
    ])('a connection re-pointed at %s refuses the delivery', async (_label, connection) => {
        mockReadConnection.mockResolvedValue({ ok: true, connection });

        const result = await handleInboundAgent365Message(REQUEST);

        expect(result).toEqual({ accepted: false, malformed: false, refusal: 'CONNECTION_NOT_THE_IDENTITYS' });
        expect(mockDb.agent365Message.create).not.toHaveBeenCalled();
    });

    it('a redelivery loses the unique claim and starts nothing', async () => {
        mockDb.agent365Message.create.mockRejectedValue(Object.assign(new Error('unique'), { code: 'P2002' }));

        const result = await handleInboundAgent365Message(REQUEST);

        expect(result).toEqual({ accepted: true, handled: 'DUPLICATE' });
        expect(mockDb.integrationConnection.findMany).not.toHaveBeenCalled();
        expect(mockStartRun).not.toHaveBeenCalled();
    });

    it('any other failure of the claim is not swallowed', async () => {
        mockDb.agent365Message.create.mockRejectedValue(new Error('connection reset'));

        await expect(handleInboundAgent365Message(REQUEST)).rejects.toThrow('connection reset');
        expect(mockStartRun).not.toHaveBeenCalled();
    });
});

describe('a member’s message starts a run', () => {
    it('as the member, with the agent bound, on the version in force’s message key', async () => {
        const result = await handleInboundAgent365Message(REQUEST);

        expect(result).toEqual({ accepted: true, handled: 'DECIDED', messageId: 'msg-1', outcome: 'STARTED', runId: 'run-1' });
        expect(mockStartRun).toHaveBeenCalledWith(
            { ...memberCtx, agentId: 'agent-1' },
            'agent-profile:prof-1@v3:message',
            { message: 'Summarise the open risks' },
            { profileTrigger: 'MESSAGE' },
        );
        expect(recordedDecision()).toEqual({
            where: { id: 'msg-1', tenantId: 'tenant-1', outcome: 'RECEIVED' },
            data: { outcome: 'STARTED', userId: 'user-9', runId: 'run-1', refusalCode: null },
        });
        expect(mockLogEvent).toHaveBeenCalledWith(
            mockDb,
            expect.anything(),
            expect.objectContaining({
                action: 'AGENT365_MESSAGE_RUN_STARTED',
                details: 'A Teams message started an agent run',
            }),
        );
    });

    it('an Outlook message is audited as one', async () => {
        aMemberWhoseMessageStarts({ activity: { channel: 'OUTLOOK' } });

        await handleInboundAgent365Message(REQUEST);

        expect(mockLogEvent.mock.calls[0][2].details).toBe('A Outlook message started an agent run');
        expect(mockLogEvent.mock.calls[0][2].detailsJson.after.channel).toBe('OUTLOOK');
    });

    it('a breaker that is latched but not OPEN does not stop the run', async () => {
        mockReadBreakerLatch.mockResolvedValue({ state: 'HALF_OPEN' });

        const result = await handleInboundAgent365Message(REQUEST);

        expect(result).toMatchObject({ outcome: 'STARTED' });
    });
});

describe('the agent and its profile', () => {
    it('a kill switch in force makes the agent unavailable, before the profile is read', async () => {
        mockResolveKillState.mockResolvedValue({ scope: 'AGENT' });

        const result = await handleInboundAgent365Message(REQUEST);

        expect(result).toMatchObject({ outcome: 'REFUSED_AGENT_UNAVAILABLE', runId: null });
        expect(mockResolveKillState).toHaveBeenCalledWith('tenant-1', 'agent-1');
        expect(mockDb.agentProfile.findFirst).not.toHaveBeenCalled();
        expect(mockStartRun).not.toHaveBeenCalled();
    });

    it('an OPEN breaker latch makes the agent unavailable', async () => {
        mockReadBreakerLatch.mockResolvedValue({ state: 'OPEN' });

        const result = await handleInboundAgent365Message(REQUEST);

        expect(result).toMatchObject({ outcome: 'REFUSED_AGENT_UNAVAILABLE' });
        expect(mockStartRun).not.toHaveBeenCalled();
    });

    it('an agent the register no longer holds is unavailable', async () => {
        mockDb.registeredAgent.findFirst.mockResolvedValue(null);

        const result = await handleInboundAgent365Message(REQUEST);

        expect(result).toMatchObject({ outcome: 'REFUSED_AGENT_UNAVAILABLE' });
        expect(mockResolveKillState).not.toHaveBeenCalled();
    });

    it.each([
        ['no profile', null],
        ['a profile with no approved version', { id: 'prof-1', currentApprovedVersion: null }],
    ])('%s refuses the message', async (_label, profile) => {
        mockDb.agentProfile.findFirst.mockResolvedValue(profile);

        const result = await handleInboundAgent365Message(REQUEST);

        expect(result).toMatchObject({ outcome: 'REFUSED_NO_PROFILE' });
        expect(mockDb.agentProfileVersion.findFirst).not.toHaveBeenCalled();
        expect(recordedDecision().data).toEqual({ outcome: 'REFUSED_NO_PROFILE', userId: 'user-9', runId: null, refusalCode: null });
    });

    it('a version in force that cannot be read does not allow MESSAGE', async () => {
        mockDb.agentProfileVersion.findFirst.mockResolvedValue(null);

        const result = await handleInboundAgent365Message(REQUEST);

        expect(result).toMatchObject({ outcome: 'REFUSED_TRIGGER_NOT_ALLOWED' });
        expect(mockLogEvent.mock.calls[0][2].details).toBe(
            'A Teams message to an agent was refused: REFUSED_TRIGGER_NOT_ALLOWED',
        );
    });
});

describe('an admission refusal is recorded with a closed code', () => {
    it('the refusal’s named reason, when it is one', async () => {
        mockStartRun.mockRejectedValue(new ForbiddenError('refused', { reason: 'PROFILE_ENGINE_CANNOT_RUN_PROFILES' }));

        const result = await handleInboundAgent365Message(REQUEST);

        expect(result).toMatchObject({ outcome: 'REFUSED_RUN', runId: null });
        expect(recordedDecision().data).toEqual({
            outcome: 'REFUSED_RUN',
            userId: 'user-9',
            runId: null,
            refusalCode: 'PROFILE_ENGINE_CANNOT_RUN_PROFILES',
        });
        expect(mockLogEvent.mock.calls[0][2].detailsJson.after.refusalCode).toBe('PROFILE_ENGINE_CANNOT_RUN_PROFILES');
    });

    it.each([
        ['no details', undefined],
        ['a reason that is not a code', { reason: 'the agent is busy' }],
        ['a reason that is not a string', { reason: 42 }],
    ])('the error’s own code, when it carries %s', async (_label, details) => {
        mockStartRun.mockRejectedValue(new AppError('refused', 'BUDGET_EXHAUSTED', 409, true, details));

        await handleInboundAgent365Message(REQUEST);

        expect(recordedDecision().data.refusalCode).toBe('BUDGET_EXHAUSTED');
    });

    it('cut to the column’s length', async () => {
        mockStartRun.mockRejectedValue(new AppError('refused', 'X'.repeat(120), 409));

        await handleInboundAgent365Message(REQUEST);

        expect(recordedDecision().data.refusalCode).toBe('X'.repeat(96));
    });

    it('a failure that is no refusal is not recorded as one', async () => {
        mockStartRun.mockRejectedValue(new TypeError('worker unreachable'));

        await expect(handleInboundAgent365Message(REQUEST)).rejects.toThrow('worker unreachable');
        expect(mockDb.agent365Message.updateMany).not.toHaveBeenCalled();
    });
});

describe('the record', () => {
    it('a claim another writer already moved is logged, and audits nothing', async () => {
        mockDb.agent365Message.updateMany.mockResolvedValue({ count: 0 });

        const result = await handleInboundAgent365Message(REQUEST);

        expect(result).toMatchObject({ handled: 'DECIDED', outcome: 'STARTED' });
        expect(mockError).toHaveBeenCalledWith(
            'agent365 message claim was not moved to its decision',
            expect.objectContaining({ messageId: 'msg-1' }),
        );
        expect(mockLogEvent).not.toHaveBeenCalled();
    });

    it('a sender who is no member is audited by the record alone, with the closed reason', async () => {
        mockDb.integrationConnection.findMany.mockResolvedValue([]);

        const result = await handleInboundAgent365Message(REQUEST);

        expect(result).toMatchObject({ outcome: 'REFUSED_NOT_A_MEMBER', runId: null });
        expect(recordedDecision().data).toEqual({ outcome: 'REFUSED_NOT_A_MEMBER', userId: null, runId: null, refusalCode: null });
        const audit = mockLogEvent.mock.calls[0][2];
        expect(audit.action).toBe('AGENT365_MESSAGE_REFUSED');
        expect(audit.detailsJson.after.senderRefusal).toBe('NO_ENTRA_DIRECTORY_SYNC');
        expect(audit.detailsJson).not.toHaveProperty('targetUserId');
    });
});

describe('resolveSenderMember: exact both ways', () => {
    const withDb = (fn: (db: any) => unknown) => fn(mockDb) as any;
    const resolve = (objectId: string | null = SENDER) => resolveSenderMember(withDb, 'tenant-1', ENTRA_TENANT, objectId);

    it('reads only the synced accounts of directories of the identity’s own tenant', async () => {
        await expect(resolve()).resolves.toEqual({ ok: true, userId: 'user-9', ctx: memberCtx });

        expect(mockDb.connectedIdentityAccount.findMany.mock.calls[0][0].where.connectionId).toEqual({ in: ['dir-1'] });
        expect(mockDb.user.findUnique).toHaveBeenCalledWith({ where: { emailHash: 'hash:ana@acme.test' }, select: { id: true } });
    });

    it('an object id that is no GUID names nobody, and nothing is read', async () => {
        await expect(resolve('not-a-guid')).resolves.toEqual({ ok: false, reason: 'NO_SENDER_OBJECT_ID' });
        expect(mockDb.integrationConnection.findMany).not.toHaveBeenCalled();
    });

    it('a directory of another tenant, or one naming none, is no directory sync', async () => {
        mockDb.integrationConnection.findMany.mockResolvedValue([
            { id: 'dir-other', configJson: { tenantId: '99999999-0000-0000-0000-000000000000' } },
            { id: 'dir-none', configJson: null },
            { id: 'dir-number', configJson: { tenantId: 7 } },
        ]);

        await expect(resolve()).resolves.toEqual({ ok: false, reason: 'NO_ENTRA_DIRECTORY_SYNC' });
        expect(mockDb.connectedIdentityAccount.findMany).not.toHaveBeenCalled();
    });

    it('no synced account with an address is not in the directory', async () => {
        mockDb.connectedIdentityAccount.findMany.mockResolvedValue([{ email: '  ' }, { email: null }]);

        await expect(resolve()).resolves.toEqual({ ok: false, reason: 'NOT_IN_DIRECTORY' });
        expect(mockDb.user.findUnique).not.toHaveBeenCalled();
    });

    it('two addresses for one object id are ambiguous, never a guess', async () => {
        mockDb.connectedIdentityAccount.findMany.mockResolvedValue([{ email: 'ana@acme.test' }, { email: 'ana.k@acme.test' }]);

        await expect(resolve()).resolves.toEqual({ ok: false, reason: 'AMBIGUOUS_IN_DIRECTORY' });
        expect(mockDb.user.findUnique).not.toHaveBeenCalled();
    });

    it('an address no account holds names no user', async () => {
        mockDb.user.findUnique.mockResolvedValue(null);

        await expect(resolve()).resolves.toEqual({ ok: false, reason: 'NO_USER' });
        expect(mockResolveMember).not.toHaveBeenCalled();
    });

    it.each([
        ['no membership row', null],
        ['a Client', { role: 'CLIENT' }],
        ['an External auditor', { role: 'EXTERNAL_AUDITOR' }],
    ])('%s runs no agent', async (_label, membership) => {
        mockDb.tenantMembership.findUnique.mockResolvedValue(membership);

        await expect(resolve()).resolves.toEqual({ ok: false, reason: 'ROLE_RUNS_NO_AGENT' });
        expect(mockResolveSponsor).not.toHaveBeenCalled();
    });

    it.each([
        ['5a’s rule finds no account for the member', { ok: false, reason: 'NO_ACCOUNT' }],
        ['5a’s rule finds another account', { ok: true, sponsorObjectId: 'cccccccc-0000-0000-0000-000000000004' }],
    ])('%s: not the same account back', async (_label, back) => {
        mockResolveSponsor.mockResolvedValue(back);

        await expect(resolve()).resolves.toEqual({ ok: false, reason: 'NOT_THE_SAME_ACCOUNT_BACK' });
        expect(mockResolveSponsor).toHaveBeenCalledWith(withDb, 'tenant-1', 'user-9', ENTRA_TENANT);
    });

    it('the way back compares the object id in lower case, whichever case the activity gave', async () => {
        await expect(resolve(SENDER.toUpperCase())).resolves.toMatchObject({ ok: true, userId: 'user-9' });
        expect(mockDb.connectedIdentityAccount.findMany.mock.calls[0][0].where.externalUserId).toEqual({
            equals: SENDER.toUpperCase(),
            mode: 'insensitive',
        });
    });
});
