/**
 * The Agent 365 reply sweep over a fake store and a fake Bot Framework: each
 * queued reply settles once, with the status and reason its step decided
 * (held while switched off, expired, cancelled, refused, rejected, sent), a
 * transient failure is retried with back-off until the attempts run out, and
 * the reply's words come from stored rows through the egress scan. No socket.
 */
jest.mock('@/lib/db/rls-middleware', () => ({
    runInGlobalContext: (fn: (db: unknown) => unknown) => fn(mockDb),
    withRlsTripwireExtension: <T,>(client: T): T => client,
}));
jest.mock('@/lib/db-context', () => ({
    runInTenantContext: (_ctx: unknown, fn: (db: unknown) => unknown) => fn(mockDb),
}));
jest.mock('@/lib/i18n/workspace-text', () => ({
    readWorkspaceLocale: async () => 'en',
    workspaceTranslator: async () => (key: string, values?: Record<string, string | number>) =>
        (values ? `${key}${JSON.stringify(values)}` : key),
}));
jest.mock('@/lib/observability/logger', () => ({
    logger: { info: jest.fn(), warn: (...a: unknown[]) => mockWarn(...a), error: jest.fn(), debug: jest.fn() },
}));
jest.mock('@/lib/observability/integration-metrics', () => ({
    recordAgent365MessageReply: (...a: unknown[]) => mockMetric(...a),
}));
jest.mock('@/app-layer/ai/guard', () => ({
    guardEgress: (...a: unknown[]) => mockGuardEgress(...a),
}));
jest.mock('@/app-layer/context-system', () => ({
    buildSystemContext: (input: { tenantId: string; tenantSlug?: string }) => ({ tenantId: input.tenantId, tenantSlug: input.tenantSlug }),
}));
jest.mock('@/app-layer/integrations/providers/microsoft-agent-365/bot-framework-reply', () => ({
    checkReplyServiceUrl: (...a: unknown[]) => mockCheckUrl(...a),
    postReplyActivity: (...a: unknown[]) => mockPost(...a),
    requestAgentBotFrameworkToken: (...a: unknown[]) => mockToken(...a),
}));
jest.mock('@/app-layer/integrations/providers/microsoft-agent-365/reply-activation', () => ({
    agent365RepliesActive: () => mockActive(),
}));
jest.mock('@/app-layer/usecases/a2a-run-answer', () => ({
    settledRunAnswerText: (...a: unknown[]) => mockAnswerText(...a),
}));
jest.mock('@/app-layer/usecases/agent-entra-identity', () => ({
    readAgent365Connection: (...a: unknown[]) => mockReadConnection(...a),
}));

import {
    BACKOFF_MS,
    CLAIM_LEASE_MS,
    MAX_ATTEMPTS,
    REPLY_MAX_AGE_MS,
    composeReplyText,
    sendDueAgent365Replies,
} from '@/app-layer/usecases/agent-365-message-replies';
import type { RequestContext } from '@/app-layer/types';

const NOW = new Date('2026-12-20T10:00:00Z');
const TENANT = 'tenant-1';

interface ReplyRow {
    id: string; tenantId: string; kind: string; status: string; attempts: number;
    nextAttemptAt: Date; createdAt: Date; outcomeReason?: string | null; settledAt?: Date;
    message: {
        outcome: string; activityId: string; conversationId: string; serviceUrl: string; runId: string | null;
        identity: { state: string; connectionId: string; entraTenantId: string; blueprintAppId: string; entraAppId: string | null };
    };
}

const store = {
    replies: [] as ReplyRow[],
    runs: new Map<string, string>(),
    pendingProposals: 0,
    /** Makes the read after the claim find nothing (a row removed meanwhile). */
    hideAfterClaim: false,
    /** Makes the retry's write find the row taken by another worker. */
    loseRetryMove: false,
    dueQueries: [] as Array<Record<string, unknown>>,
};

function matches(row: ReplyRow, where: { id?: string; status?: string; nextAttemptAt?: { lte: Date } }): boolean {
    return (!where.id || row.id === where.id)
        && (!where.status || row.status === where.status)
        && (!where.nextAttemptAt || row.nextAttemptAt.getTime() <= where.nextAttemptAt.lte.getTime());
}

const mockDb = {
    agent365MessageReply: {
        findMany: jest.fn(async (args: { where: { id?: string; status?: string; nextAttemptAt?: { lte: Date }; tenantId?: string } }) => {
            store.dueQueries.push(args.where);
            return store.replies
                .filter((r) => matches(r, args.where) && (!args.where.tenantId || r.tenantId === args.where.tenantId))
                .map((r) => ({ id: r.id, tenantId: r.tenantId, kind: r.kind, tenant: { slug: 'acme' } }));
        }),
        updateMany: jest.fn(async (args: { where: { id: string; status?: string; nextAttemptAt?: { lte: Date } }; data: Record<string, unknown> }) => {
            const row = store.replies.find((r) => matches(r, args.where));
            if (!row) return { count: 0 };
            const data = args.data as { attempts?: { increment: number }; nextAttemptAt?: Date; status?: string; outcomeReason?: string | null; settledAt?: Date };
            if (data.attempts) {
                row.attempts += data.attempts.increment;
                row.nextAttemptAt = data.nextAttemptAt as Date;
                return { count: 1 };
            }
            if (data.status === undefined && store.loseRetryMove) return { count: 0 };
            Object.assign(row, data);
            return { count: 1 };
        }),
        findFirst: jest.fn(async (args: { where: { id: string; status?: string }; select: Record<string, unknown> }) => {
            const row = store.replies.find((r) => matches(r, args.where));
            if (!row) return null;
            if ('attempts' in args.select) return { attempts: row.attempts };
            if (store.hideAfterClaim) return null;
            return { createdAt: row.createdAt, message: row.message };
        }),
    },
    workflowRun: {
        findFirst: jest.fn(async (args: { where: { id: string } }) => {
            const status = store.runs.get(args.where.id);
            return status ? { status } : null;
        }),
    },
    agentProposal: {
        count: jest.fn(async () => store.pendingProposals),
    },
};

const mockWarn = jest.fn();
const mockMetric = jest.fn();
const mockGuardEgress = jest.fn(async (..._a: unknown[]) => ({ blocked: false, reviewRequired: false }));
type UrlCheck = { ok: true; base: string } | { ok: false; refusal: string; host: string | null };
const mockCheckUrl = jest.fn((..._a: unknown[]): UrlCheck => ({ ok: true, base: 'https://smba.trafficmanager.net/emea' }));
type PostResult = { ok: true } | { ok: false; transient: string } | { ok: false; refused: string } | { ok: false; rejected: string };
const mockPost = jest.fn(async (..._a: unknown[]): Promise<PostResult> => ({ ok: true }));
type TokenResult = { ok: true; token: string } | { ok: false; transient: string } | { ok: false; refusal: string };
const mockToken = jest.fn(async (..._a: unknown[]): Promise<TokenResult> => ({ ok: true, token: 'bf-token' }));
const mockActive = jest.fn(() => true);
const mockAnswerText = jest.fn(async (..._a: unknown[]): Promise<string | null> => 'The control is in place.');
type ConnResult = { ok: true; connection: { entraTenantId: string; blueprintAppId: string; clientSecret: string } } | { ok: false; reason: string };
const mockReadConnection = jest.fn(async (..._a: unknown[]): Promise<ConnResult> => ({
    ok: true,
    connection: { entraTenantId: 'ENTRA-T', blueprintAppId: 'BLUEPRINT', clientSecret: 'shh' }, // pragma: allowlist secret -- a placeholder
}));

function reply(overrides: Omit<Partial<ReplyRow>, 'message'> & { message?: Partial<ReplyRow['message']> } = {}): ReplyRow {
    const { message, ...rest } = overrides;
    return {
        id: 'reply-1', tenantId: TENANT, kind: 'ANSWER', status: 'PENDING', attempts: 0,
        nextAttemptAt: new Date(NOW.getTime() - 1_000), createdAt: new Date(NOW.getTime() - 60_000),
        ...rest,
        message: {
            outcome: 'STARTED', activityId: 'act-1', conversationId: 'conv-1',
            serviceUrl: 'https://smba.trafficmanager.net/emea/', runId: 'run-1',
            identity: { state: 'ACTIVE', connectionId: 'conn-1', entraTenantId: 'entra-t', blueprintAppId: 'blueprint', entraAppId: 'agent-app' },
            ...message,
        },
    };
}

const only = () => store.replies[0];

beforeEach(() => {
    jest.clearAllMocks();
    Object.assign(store, { replies: [], runs: new Map([['run-1', 'COMPLETED']]), pendingProposals: 0, hideAfterClaim: false, loseRetryMove: false, dueQueries: [] });
    mockActive.mockImplementation(() => true);
    process.env.APP_URL = 'https://app.example.test//';
});
afterAll(() => {
    delete process.env.APP_URL;
});

describe('sendDueAgent365Replies — the steps that settle a reply', () => {
    it('with nothing due, reads every tenant and sends nothing', async () => {
        expect(await sendDueAgent365Replies()).toEqual({ due: 0, sent: 0, retrying: 0, settledOther: 0 });
        expect(store.dueQueries[0]).not.toHaveProperty('tenantId');
    });

    it('switched off, a claimed reply settles HELD with REPLIES_NOT_ACTIVE and no token is asked for', async () => {
        mockActive.mockImplementation(() => false);
        store.replies = [reply()];
        const out = await sendDueAgent365Replies({ now: NOW, tenantId: TENANT });
        expect(out).toEqual({ due: 1, sent: 0, retrying: 0, settledOther: 1 });
        expect(only()).toMatchObject({ status: 'HELD', outcomeReason: 'REPLIES_NOT_ACTIVE', attempts: 1, settledAt: NOW });
        expect(store.dueQueries[0]).toMatchObject({ tenantId: TENANT });
        expect(mockToken).not.toHaveBeenCalled();
        expect(mockMetric).toHaveBeenCalledWith({ outcome: 'HELD', kind: 'ANSWER', reason: 'REPLIES_NOT_ACTIVE' });
    });

    it('a reply another worker claimed first is skipped and counted nowhere', async () => {
        store.replies = [reply()];
        mockDb.agent365MessageReply.updateMany.mockImplementationOnce(async () => ({ count: 0 }));
        expect(await sendDueAgent365Replies({ now: NOW })).toEqual({ due: 1, sent: 0, retrying: 0, settledOther: 0 });
        expect(only().status).toBe('PENDING');
    });

    it('a reply that cannot be read after its claim is skipped', async () => {
        store.replies = [reply()];
        store.hideAfterClaim = true;
        expect(await sendDueAgent365Replies({ now: NOW })).toEqual({ due: 1, sent: 0, retrying: 0, settledOther: 0 });
        expect(only().attempts).toBe(1);
    });

    it(`a reply older than ${REPLY_MAX_AGE_MS / 60_000} minutes is EXPIRED, TOO_LATE`, async () => {
        store.replies = [reply({ createdAt: new Date(NOW.getTime() - REPLY_MAX_AGE_MS - 1) })];
        await sendDueAgent365Replies({ now: NOW });
        expect(only()).toMatchObject({ status: 'EXPIRED', outcomeReason: 'TOO_LATE' });
    });

    it.each([
        ['an identity that is no longer ACTIVE', { state: 'RETIRED' }],
        ['an identity with no agent app id', { entraAppId: null }],
    ])('%s is CANCELLED, IDENTITY_NOT_ACTIVE', async (_label, identity) => {
        store.replies = [reply({ message: { identity: { ...reply().message.identity, ...identity } } })];
        await sendDueAgent365Replies({ now: NOW });
        expect(only()).toMatchObject({ status: 'CANCELLED', outcomeReason: 'IDENTITY_NOT_ACTIVE' });
        expect(mockReadConnection).not.toHaveBeenCalled();
    });

    it('a connection that cannot be read is retried after the first back-off, naming its reason', async () => {
        store.replies = [reply()];
        mockReadConnection.mockImplementationOnce(async () => ({ ok: false, reason: 'NO_CONNECTION' }));
        expect(await sendDueAgent365Replies({ now: NOW })).toEqual({ due: 1, sent: 0, retrying: 1, settledOther: 0 });
        expect(only()).toMatchObject({ status: 'PENDING', outcomeReason: 'CONNECTION_NO_CONNECTION' });
        expect(only().nextAttemptAt).toEqual(new Date(NOW.getTime() + BACKOFF_MS[0]));
        expect(mockReadConnection.mock.calls[0][2]).toEqual({ connectionId: 'conn-1' });
        expect(mockMetric).toHaveBeenCalledWith({ outcome: 'RETRYING', kind: 'ANSWER', reason: 'CONNECTION_NO_CONNECTION' });
    });

    it('the back-off grows with the attempts', async () => {
        store.replies = [reply({ attempts: 2 })];
        mockReadConnection.mockImplementationOnce(async () => ({ ok: false, reason: 'AMBIGUOUS_CONNECTION' }));
        await sendDueAgent365Replies({ now: NOW });
        expect(only().nextAttemptAt).toEqual(new Date(NOW.getTime() + BACKOFF_MS[2]));
    });

    it(`the ${MAX_ATTEMPTS}th failed attempt settles FAILED with its reason`, async () => {
        store.replies = [reply({ attempts: MAX_ATTEMPTS - 1 })];
        mockReadConnection.mockImplementationOnce(async () => ({ ok: false, reason: 'NO_CONNECTION' }));
        await sendDueAgent365Replies({ now: NOW });
        expect(only()).toMatchObject({ status: 'FAILED', outcomeReason: 'CONNECTION_NO_CONNECTION' });
    });

    it('a retry whose row was taken meanwhile is skipped', async () => {
        store.replies = [reply()];
        store.loseRetryMove = true;
        mockReadConnection.mockImplementationOnce(async () => ({ ok: false, reason: 'NO_CONNECTION' }));
        expect(await sendDueAgent365Replies({ now: NOW })).toEqual({ due: 1, sent: 0, retrying: 0, settledOther: 0 });
        // The claim's lease stands: nothing moved it.
        expect(only().nextAttemptAt).toEqual(new Date(NOW.getTime() + CLAIM_LEASE_MS));
    });

    it('a retry whose row is no longer PENDING is skipped', async () => {
        store.replies = [reply()];
        mockReadConnection.mockImplementationOnce(async () => {
            only().status = 'CANCELLED';
            return { ok: false, reason: 'NO_CONNECTION' };
        });
        expect(await sendDueAgent365Replies({ now: NOW })).toEqual({ due: 1, sent: 0, retrying: 0, settledOther: 0 });
    });

    it('a settle that finds the row already settled is skipped', async () => {
        store.replies = [reply({ createdAt: new Date(NOW.getTime() - REPLY_MAX_AGE_MS - 1) })];
        mockDb.agent365MessageReply.findFirst.mockImplementationOnce(async () => {
            const row = only();
            row.status = 'SENT';
            return { createdAt: row.createdAt, message: row.message };
        });
        expect(await sendDueAgent365Replies({ now: NOW })).toEqual({ due: 1, sent: 0, retrying: 0, settledOther: 0 });
        expect(mockMetric).not.toHaveBeenCalled();
    });

    it('a connection now naming another directory or blueprint is CANCELLED, CONNECTION_NOT_THE_IDENTITYS', async () => {
        store.replies = [reply(), reply({ id: 'reply-2' })];
        mockReadConnection
            .mockImplementationOnce(async () => ({ ok: true, connection: { entraTenantId: 'other', blueprintAppId: 'blueprint', clientSecret: 's' } }))
            .mockImplementationOnce(async () => ({ ok: true, connection: { entraTenantId: 'entra-t', blueprintAppId: 'other', clientSecret: 's' } }));
        await sendDueAgent365Replies({ now: NOW });
        expect(store.replies.map((r) => [r.status, r.outcomeReason])).toEqual([
            ['CANCELLED', 'CONNECTION_NOT_THE_IDENTITYS'],
            ['CANCELLED', 'CONNECTION_NOT_THE_IDENTITYS'],
        ]);
    });

    it('a service URL off the list is REFUSED with its reason, and only the host is logged', async () => {
        store.replies = [reply()];
        mockCheckUrl.mockImplementationOnce(() => ({ ok: false, refusal: 'SERVICE_HOST_NOT_ALLOWED', host: 'evil.example.test' }));
        await sendDueAgent365Replies({ now: NOW });
        expect(only()).toMatchObject({ status: 'REFUSED', outcomeReason: 'SERVICE_HOST_NOT_ALLOWED' });
        expect(mockWarn).toHaveBeenCalledWith('agent365 reply: service URL refused', expect.objectContaining({ host: 'evil.example.test', reason: 'SERVICE_HOST_NOT_ALLOWED' }));
        expect(mockToken).not.toHaveBeenCalled();
    });

    it('a reply with nothing to say is CANCELLED, NOTHING_TO_SAY', async () => {
        store.replies = [reply({ message: { runId: null } }), reply({ id: 'reply-2', kind: 'OTHER' }), reply({ id: 'reply-3', message: { runId: 'run-missing' } })];
        await sendDueAgent365Replies({ now: NOW });
        expect(store.replies.map((r) => r.outcomeReason)).toEqual(['NOTHING_TO_SAY', 'NOTHING_TO_SAY', 'NOTHING_TO_SAY']);
    });

    it('a token refusal is REFUSED; a transient token failure is retried', async () => {
        store.replies = [reply(), reply({ id: 'reply-2' })];
        mockToken
            .mockImplementationOnce(async () => ({ ok: false, refusal: 'TOKEN_NOT_FOR_THIS_AGENT' }))
            .mockImplementationOnce(async () => ({ ok: false, transient: 'RATE_LIMITED' }));
        expect(await sendDueAgent365Replies({ now: NOW })).toEqual({ due: 2, sent: 0, retrying: 1, settledOther: 1 });
        expect(store.replies.map((r) => [r.status, r.outcomeReason])).toEqual([
            ['REFUSED', 'TOKEN_NOT_FOR_THIS_AGENT'],
            ['PENDING', 'RATE_LIMITED'],
        ]);
        expect(mockToken.mock.calls[0][0]).toEqual({ entraTenantId: 'ENTRA-T', blueprintAppId: 'BLUEPRINT', clientSecret: 'shh', agentAppId: 'agent-app' });
    });

    it('the post settles SENT, retries a transient failure, and settles a refusal or a rejection by name', async () => {
        store.replies = ['a', 'b', 'c', 'd'].map((id) => reply({ id }));
        mockPost
            .mockImplementationOnce(async () => ({ ok: true }))
            .mockImplementationOnce(async () => ({ ok: false, transient: 'SERVICE_UNAVAILABLE' }))
            .mockImplementationOnce(async () => ({ ok: false, refused: 'BOT_FRAMEWORK_REFUSED_CREDENTIAL' }))
            .mockImplementationOnce(async () => ({ ok: false, rejected: 'CONVERSATION_NOT_FOUND' }));
        expect(await sendDueAgent365Replies({ now: NOW })).toEqual({ due: 4, sent: 1, retrying: 1, settledOther: 2 });
        expect(store.replies.map((r) => [r.status, r.outcomeReason ?? null])).toEqual([
            ['SENT', null],
            ['PENDING', 'SERVICE_UNAVAILABLE'],
            ['REFUSED', 'BOT_FRAMEWORK_REFUSED_CREDENTIAL'],
            ['REJECTED', 'CONVERSATION_NOT_FOUND'],
        ]);
        expect(mockPost.mock.calls[0][0]).toMatchObject({
            base: 'https://smba.trafficmanager.net/emea', conversationId: 'conv-1', activityId: 'act-1', token: 'bf-token',
        });
        expect(mockMetric).toHaveBeenCalledWith({ outcome: 'SENT', kind: 'ANSWER', reason: 'NONE' });
    });

    it.each([
        ['an Error', new Error('socket hang up'), 'socket hang up'],
        ['a non-Error', 'odd', 'non-Error thrown'],
    ])('a step that throws %s is logged and retried as ERROR', async (_label, thrown, logged) => {
        store.replies = [reply()];
        mockReadConnection.mockImplementationOnce(async () => { throw thrown; });
        expect(await sendDueAgent365Replies({ now: NOW })).toEqual({ due: 1, sent: 0, retrying: 1, settledOther: 0 });
        expect(only().outcomeReason).toBe('ERROR');
        expect(mockWarn).toHaveBeenCalledWith('agent365 reply: a reply threw', expect.objectContaining({ error: logged, replyId: 'reply-1' }));
    });
});

describe('composeReplyText — the words of a reply', () => {
    const sys = { tenantId: TENANT, tenantSlug: 'acme corp' } as RequestContext;

    it('a refusal is the fixed sentence for its outcome, and an unknown outcome reads as the run refusal', async () => {
        expect(await composeReplyText(sys, { kind: 'REFUSAL', outcome: 'REFUSED_NOT_A_MEMBER', runId: null })).toBe('refused.notAMember');
        expect(await composeReplyText(sys, { kind: 'REFUSAL', outcome: 'SOMETHING_NEW', runId: null })).toBe('refused.run');
    });

    it('a finished run\'s clean answer, the proposals waiting, and the run\'s link', async () => {
        store.pendingProposals = 2;
        const text = await composeReplyText(sys, { kind: 'ANSWER', outcome: 'STARTED', runId: 'run-1' });
        expect(text).toBe([
            'The control is in place.',
            'proposalsWaiting{"count":2}',
            'openRun{"url":"https://app.example.test/t/acme%20corp/agents/runs/run-1"}',
        ].join('\n\n'));
        expect(mockGuardEgress).toHaveBeenCalledWith(sys, 'The control is in place.', { source: 'agent365-reply:answer' });
    });

    it.each([
        ['blocked', { blocked: true, reviewRequired: false }],
        ['held for review', { blocked: false, reviewRequired: true }],
    ])('an answer the scan %s is replaced by the withheld sentence', async (_label, verdict) => {
        mockGuardEgress.mockImplementationOnce(async () => verdict);
        delete process.env.APP_URL;
        expect(await composeReplyText(sys, { kind: 'ANSWER', outcome: 'STARTED', runId: 'run-1' })).toBe('answerWithheld');
    });

    it('a finished run with no answer says so, and no link is written without a workspace slug', async () => {
        mockAnswerText.mockImplementationOnce(async () => null);
        const text = await composeReplyText({ tenantId: TENANT } as RequestContext, { kind: 'ANSWER', outcome: 'STARTED', runId: 'run-1' });
        expect(text).toBe('answerMissing');
        expect(mockGuardEgress).not.toHaveBeenCalled();
    });

    it('a run that did not finish says so, and reads no answer', async () => {
        store.runs.set('run-1', 'FAILED');
        process.env.APP_URL = '   ';
        expect(await composeReplyText(sys, { kind: 'ANSWER', outcome: 'STARTED', runId: 'run-1' })).toBe('runDidNotFinish');
        expect(mockAnswerText).not.toHaveBeenCalled();
    });
});
