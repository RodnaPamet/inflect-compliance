/**
 * Microsoft Agent 365, Step 3b: the exporter's decisions, one at a time.
 *
 * The integration suite drives the exporter end to end over a faux Entra
 * and a faux observability service. This suite holds each settlement on its
 * own, with the provider calls answered directly, so every outcome is pinned
 * to the condition that causes it:
 *
 *   - a lost claim, a vanished row, a turned-off opt-in and an identity that
 *     is no longer ACTIVE settle (or skip) before anything is read or sent;
 *   - a transient failure at any stage retries with the backoff for the
 *     attempt, and FAILS on the last attempt; a refusal never retries;
 *   - the first answer that is not SENT settles the row, and SENT sums the
 *     routed spans of every request;
 *   - a settlement or a retry that finds the row already moved is SKIPPED,
 *     because the owner's turn-off stands;
 *   - the spans are built from stored rows: a field the run never recorded
 *     goes as NOT_RECORDED, a text the egress scan does not pass goes as its
 *     digest, and the user is a person only when the starter resolves.
 */
const mockDb = {
    agent365TelemetryExport: { findMany: jest.fn(), updateMany: jest.fn(), findFirst: jest.fn() },
    tenantSecuritySettings: { findUnique: jest.fn() },
    workflowRun: { findFirst: jest.fn(), findMany: jest.fn() },
    aiDecisionLog: { findMany: jest.fn() },
    workflowStep: { findMany: jest.fn() },
};
jest.mock('@/lib/db-context', () => ({
    runInGlobalContext: (fn: (db: unknown) => unknown) => fn(mockDb),
    runInTenantContext: (_ctx: unknown, fn: (db: unknown) => unknown) => fn(mockDb),
}));

jest.mock('@/app-layer/context-system', () => ({
    buildSystemContext: (input: { tenantId: string; tenantSlug?: string; job: string; discriminator?: string }) => ({
        tenantId: input.tenantId,
        tenantSlug: input.tenantSlug,
        requestId: `job:${input.job}:${input.discriminator}`,
    }),
}));

const mockGuardEgress = jest.fn();
jest.mock('@/app-layer/ai/guard', () => ({
    guardEgress: (...a: unknown[]) => mockGuardEgress(...a),
}));

const mockRequestToken = jest.fn();
const mockReadEligibility = jest.fn();
const mockPostTraces = jest.fn();
jest.mock('@/app-layer/integrations/providers/microsoft-agent-365/observability', () => ({
    requestAgentObservabilityToken: (...a: unknown[]) => mockRequestToken(...a),
    readObservabilityEligibility: (...a: unknown[]) => mockReadEligibility(...a),
    postAgentTraces: (...a: unknown[]) => mockPostTraces(...a),
}));

const mockReadConnection = jest.fn();
const mockResolveSponsor = jest.fn();
jest.mock('@/app-layer/usecases/agent-entra-identity', () => ({
    readAgent365Connection: (...a: unknown[]) => mockReadConnection(...a),
    resolveOwnerSponsor: (...a: unknown[]) => mockResolveSponsor(...a),
}));

const mockBuildRunExport = jest.fn();
jest.mock('@/lib/agentic/agent365-otlp', () => ({
    buildRunExport: (...a: unknown[]) => mockBuildRunExport(...a),
}));

const mockRecordExport = jest.fn();
jest.mock('@/lib/observability/integration-metrics', () => ({
    recordAgent365TelemetryExport: (...a: unknown[]) => mockRecordExport(...a),
}));

const mockWarn = jest.fn();
jest.mock('@/lib/observability/logger', () => ({
    logger: { info: jest.fn(), warn: (...a: unknown[]) => mockWarn(...a), debug: jest.fn(), error: jest.fn() },
}));

import { createHash } from 'node:crypto';

import {
    BACKOFF_MS,
    CLAIM_LEASE_MS,
    exportDueAgent365Telemetry,
    MAX_ATTEMPTS,
    MAX_CALLS_READ,
} from '@/app-layer/usecases/agent-365-telemetry-export';
import type { RunExportFacts } from '@/lib/agentic/agent365-otlp';

const NOW = new Date('2026-12-10T12:00:00.000Z');
const ENTRA_TENANT = '11111111-2222-4333-8444-555555555555';
const BLUEPRINT = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const AGENT_APP = '77777777-2222-4333-8444-555555555555';
const SPONSOR_OID = '5a5a5a5a-1111-4222-8333-444444444444';
const STARTER_OID = '0f0f0f0f-1111-4222-8333-444444444444';

const sha256 = (t: string) => createHash('sha256').update(t, 'utf8').digest('hex');

type Identity = {
    state: string;
    connectionId: string | null;
    entraTenantId: string;
    blueprintAppId: string;
    entraAppId: string | null;
    sponsorObjectId: string | null;
    registeredAgent: { id: string; name: string };
};

const activeIdentity = (over: Partial<Identity> = {}): Identity => ({
    state: 'ACTIVE',
    connectionId: 'conn-1',
    entraTenantId: ENTRA_TENANT,
    blueprintAppId: BLUEPRINT,
    entraAppId: AGENT_APP,
    sponsorObjectId: SPONSOR_OID,
    registeredAgent: { id: 'agent-1', name: 'Reviewer' },
    ...over,
});

/** What the claim, the settlement and the retry's move answer, by the shape of their write. */
let claimCount: number;
let settleCount: number;
let moveCount: number;
/** The export row the exporter reads after its claim; null when it is gone. */
let exportRow: { runId: string; identity: Identity } | null;
/** The row retryOrFail reads; null when another writer moved it. */
let retryRow: { attempts: number } | null;

function settleWrite() {
    return mockDb.agent365TelemetryExport.updateMany.mock.calls
        .map((c) => c[0] as { where: { status: string }; data: Record<string, unknown> })
        .find((a) => 'status' in a.data);
}
function retryWrite() {
    return mockDb.agent365TelemetryExport.updateMany.mock.calls
        .map((c) => c[0] as { data: Record<string, unknown> })
        .find((a) => !('attempts' in a.data) && !('status' in a.data));
}

const RUN = {
    id: 'run-1',
    workflowKey: 'agent-profile:p1@v1',
    status: 'COMPLETED',
    startedAt: new Date('2026-12-10T11:00:00.000Z'),
    completedAt: new Date('2026-12-10T11:05:00.000Z') as Date | null,
    updatedAt: new Date('2026-12-10T11:06:00.000Z'),
    startedByUserId: null as string | null,
    contextJson: null as string | null,
    summary: null as string | null,
};

beforeEach(() => {
    jest.clearAllMocks();
    claimCount = 1;
    settleCount = 1;
    moveCount = 1;
    exportRow = { runId: 'run-1', identity: activeIdentity() };
    retryRow = { attempts: 1 };

    mockDb.agent365TelemetryExport.findMany.mockResolvedValue([{ id: 'exp-1', tenantId: 'tenant-1', tenant: { slug: 'acme' } }]);
    mockDb.agent365TelemetryExport.updateMany.mockImplementation(async (args: { data: Record<string, unknown> }) => {
        if ('attempts' in args.data) return { count: claimCount };
        if ('status' in args.data) return { count: settleCount };
        return { count: moveCount };
    });
    mockDb.agent365TelemetryExport.findFirst.mockImplementation(async (args: { select: Record<string, unknown> }) =>
        'identity' in args.select ? exportRow : retryRow,
    );
    mockDb.tenantSecuritySettings.findUnique.mockResolvedValue({ agent365TelemetryEnabled: true });
    mockDb.workflowRun.findFirst.mockResolvedValue({ ...RUN });
    // It read the workspace's own records only, so its text may go.
    mockDb.workflowRun.findMany.mockResolvedValue([{ id: RUN.id, readPersonalData: false, startedAt: RUN.startedAt, startedByUserId: null, triggeredViaKeyId: null }]);
    mockDb.aiDecisionLog.findMany.mockResolvedValue([]);
    mockDb.workflowStep.findMany.mockResolvedValue([]);

    mockReadConnection.mockResolvedValue({
        ok: true,
        connection: { entraTenantId: ENTRA_TENANT, blueprintAppId: BLUEPRINT, clientSecret: 'sec' },
    });
    mockRequestToken.mockResolvedValue({ ok: true, token: 'agent-token' });
    mockReadEligibility.mockResolvedValue({ ok: true, enabled: true });
    mockBuildRunExport.mockReturnValue([{ body: { b: 1 }, spanCount: 3 }]);
    mockPostTraces.mockResolvedValue({ kind: 'SENT', routedSpanCount: 3, correlationId: 'corr-1' });
    mockGuardEgress.mockResolvedValue({ blocked: false, reviewRequired: false });
    mockResolveSponsor.mockResolvedValue({ ok: false, reason: 'NO_DIRECTORY_MATCH' });
});

const sweep = () => exportDueAgent365Telemetry({ now: NOW });
const factsBuilt = (): RunExportFacts => mockBuildRunExport.mock.calls[0][0] as RunExportFacts;

describe('the sweep', () => {
    it('reads every tenant\'s due rows, at the current time, when given nothing', async () => {
        mockDb.agent365TelemetryExport.findMany.mockResolvedValue([]);
        const before = Date.now();
        const out = await exportDueAgent365Telemetry();
        expect(out).toEqual({ due: 0, sent: 0, retrying: 0, settledOther: 0 });
        const where = mockDb.agent365TelemetryExport.findMany.mock.calls[0][0].where;
        expect(where).not.toHaveProperty('tenantId');
        expect(where.status).toBe('PENDING');
        expect(where.nextAttemptAt.lte.getTime()).toBeGreaterThanOrEqual(before);
    });

    it('reads one tenant\'s rows when a tenant is named', async () => {
        mockDb.agent365TelemetryExport.findMany.mockResolvedValue([]);
        await exportDueAgent365Telemetry({ tenantId: 'tenant-9', now: NOW });
        const args = mockDb.agent365TelemetryExport.findMany.mock.calls[0][0];
        expect(args.where).toEqual({ status: 'PENDING', nextAttemptAt: { lte: NOW }, tenantId: 'tenant-9' });
        expect(args.take).toBe(50);
    });

    it('tallies each row by its outcome', async () => {
        mockDb.agent365TelemetryExport.findMany.mockResolvedValue([
            { id: 'sent', tenantId: 'tenant-1', tenant: { slug: 'acme' } },
            { id: 'retry', tenantId: 'tenant-1', tenant: { slug: 'acme' } },
            { id: 'cancel', tenantId: 'tenant-1', tenant: { slug: 'acme' } },
            { id: 'skip', tenantId: 'tenant-1', tenant: { slug: 'acme' } },
        ]);
        mockDb.agent365TelemetryExport.updateMany.mockImplementation(async (args: { where: { id: string }; data: Record<string, unknown> }) =>
            ({ count: 'attempts' in args.data && args.where.id === 'skip' ? 0 : 1 }),
        );
        mockDb.tenantSecuritySettings.findUnique
            .mockResolvedValueOnce({ agent365TelemetryEnabled: true })
            .mockResolvedValueOnce({ agent365TelemetryEnabled: true })
            .mockResolvedValueOnce({ agent365TelemetryEnabled: false });
        mockPostTraces
            .mockResolvedValueOnce({ kind: 'SENT', routedSpanCount: 3, correlationId: null })
            .mockResolvedValueOnce({ kind: 'TRANSIENT', reason: 'SERVICE_UNAVAILABLE' });
        const out = await sweep();
        expect(out).toEqual({ due: 4, sent: 1, retrying: 1, settledOther: 1 });
    });
});

describe('before anything is read', () => {
    it('skips a row another sweep claimed first', async () => {
        claimCount = 0;
        expect(await sweep()).toEqual({ due: 1, sent: 0, retrying: 0, settledOther: 0 });
        expect(mockDb.agent365TelemetryExport.findFirst).not.toHaveBeenCalled();
        const claim = mockDb.agent365TelemetryExport.updateMany.mock.calls[0][0];
        expect(claim.data).toEqual({ attempts: { increment: 1 }, nextAttemptAt: new Date(NOW.getTime() + CLAIM_LEASE_MS) });
    });

    it('skips a claimed row that is no longer there', async () => {
        exportRow = null;
        expect(await sweep()).toEqual({ due: 1, sent: 0, retrying: 0, settledOther: 0 });
        expect(mockDb.tenantSecuritySettings.findUnique).not.toHaveBeenCalled();
    });

    it.each([
        ['no settings row', null],
        ['the opt-in turned off', { agent365TelemetryEnabled: false }],
    ])('cancels the row with %s, and sends nothing', async (_label, settings) => {
        mockDb.tenantSecuritySettings.findUnique.mockResolvedValue(settings);
        expect(await sweep()).toEqual({ due: 1, sent: 0, retrying: 0, settledOther: 1 });
        expect(settleWrite()?.data).toMatchObject({ status: 'CANCELLED', outcomeReason: 'TELEMETRY_DISABLED', settledAt: NOW });
        expect(mockReadConnection).not.toHaveBeenCalled();
        expect(mockRecordExport).toHaveBeenCalledWith({ outcome: 'cancelled', reason: 'TELEMETRY_DISABLED' });
    });

    it.each([
        ['suspended', { state: 'SUSPENDED' }],
        ['without an app id', { entraAppId: null }],
        ['without a sponsor', { sponsorObjectId: null }],
    ])('cancels the row for an identity %s', async (_label, over) => {
        exportRow = { runId: 'run-1', identity: activeIdentity(over) };
        await sweep();
        expect(settleWrite()?.data).toMatchObject({ status: 'CANCELLED', outcomeReason: 'IDENTITY_NOT_ACTIVE' });
        expect(mockReadConnection).not.toHaveBeenCalled();
    });
});

describe('a failure that may pass retries; a refusal settles', () => {
    it('retries an unreadable connection, waiting the first backoff', async () => {
        mockReadConnection.mockResolvedValue({ ok: false, reason: 'NOT_CONNECTED' });
        expect(await sweep()).toEqual({ due: 1, sent: 0, retrying: 1, settledOther: 0 });
        expect(mockReadConnection).toHaveBeenCalledWith(expect.any(Function), 'tenant-1', { connectionId: 'conn-1' });
        expect(retryWrite()?.data).toEqual({ nextAttemptAt: new Date(NOW.getTime() + BACKOFF_MS[0]), outcomeReason: 'CONNECTION_NOT_CONNECTED' });
        expect(mockRecordExport).toHaveBeenCalledWith({ outcome: 'retrying', reason: 'CONNECTION_NOT_CONNECTED' });
        expect(mockRequestToken).not.toHaveBeenCalled();
    });

    it('waits longer with each attempt, and holds at the last backoff', async () => {
        retryRow = { attempts: MAX_ATTEMPTS - 1 };
        mockReadConnection.mockResolvedValue({ ok: false, reason: 'NOT_CONNECTED' });
        await sweep();
        expect(retryWrite()?.data.nextAttemptAt).toEqual(new Date(NOW.getTime() + BACKOFF_MS[BACKOFF_MS.length - 1]));
    });

    it('falls back to the first backoff for an attempt count below one', async () => {
        retryRow = { attempts: 0 };
        mockReadConnection.mockResolvedValue({ ok: false, reason: 'NOT_CONNECTED' });
        await sweep();
        expect(retryWrite()?.data.nextAttemptAt).toEqual(new Date(NOW.getTime() + BACKOFF_MS[0]));
    });

    it('fails the row on its last attempt instead of retrying', async () => {
        retryRow = { attempts: MAX_ATTEMPTS };
        mockReadConnection.mockResolvedValue({ ok: false, reason: 'NOT_CONNECTED' });
        expect(await sweep()).toEqual({ due: 1, sent: 0, retrying: 0, settledOther: 1 });
        expect(settleWrite()?.data).toMatchObject({ status: 'FAILED', outcomeReason: 'CONNECTION_NOT_CONNECTED' });
        expect(retryWrite()).toBeUndefined();
    });

    it('skips the retry when the row was settled meanwhile', async () => {
        retryRow = null;
        mockReadConnection.mockResolvedValue({ ok: false, reason: 'NOT_CONNECTED' });
        expect(await sweep()).toEqual({ due: 1, sent: 0, retrying: 0, settledOther: 0 });
        expect(retryWrite()).toBeUndefined();
    });

    it('skips the retry when the move finds the row already moved', async () => {
        moveCount = 0;
        mockReadConnection.mockResolvedValue({ ok: false, reason: 'NOT_CONNECTED' });
        expect(await sweep()).toEqual({ due: 1, sent: 0, retrying: 0, settledOther: 0 });
        expect(mockRecordExport).not.toHaveBeenCalled();
    });

    it('retries a token request that may pass', async () => {
        mockRequestToken.mockResolvedValue({ ok: false, transient: 'RATE_LIMITED' });
        await sweep();
        expect(mockRequestToken).toHaveBeenCalledWith({
            entraTenantId: ENTRA_TENANT,
            blueprintAppId: BLUEPRINT,
            clientSecret: 'sec',
            agentAppId: AGENT_APP,
        });
        expect(retryWrite()?.data.outcomeReason).toBe('RATE_LIMITED');
        expect(mockReadEligibility).not.toHaveBeenCalled();
    });

    it('settles a refused token REFUSED, never retrying', async () => {
        mockRequestToken.mockResolvedValue({ ok: false, refusal: 'TOKEN_NOT_FOR_THIS_AGENT' });
        await sweep();
        expect(settleWrite()?.data).toMatchObject({ status: 'REFUSED', outcomeReason: 'TOKEN_NOT_FOR_THIS_AGENT' });
        expect(retryWrite()).toBeUndefined();
    });

    it('retries an eligibility read that may pass', async () => {
        mockReadEligibility.mockResolvedValue({ ok: false, transient: 'SERVICE_UNAVAILABLE' });
        await sweep();
        expect(mockReadEligibility).toHaveBeenCalledWith('agent-token', ENTRA_TENANT);
        expect(retryWrite()?.data.outcomeReason).toBe('SERVICE_UNAVAILABLE');
    });

    it('settles a refused eligibility read REFUSED', async () => {
        mockReadEligibility.mockResolvedValue({ ok: false, refusal: 'MISSING_OTELWRITE_ROLE' });
        await sweep();
        expect(settleWrite()?.data).toMatchObject({ status: 'REFUSED', outcomeReason: 'MISSING_OTELWRITE_ROLE' });
    });

    it('settles an ineligible tenant NOT_ELIGIBLE before reading the run', async () => {
        mockReadEligibility.mockResolvedValue({ ok: true, enabled: false });
        await sweep();
        expect(settleWrite()?.data).toMatchObject({ status: 'NOT_ELIGIBLE', outcomeReason: 'TENANT_NOT_ELIGIBLE' });
        expect(mockDb.workflowRun.findFirst).not.toHaveBeenCalled();
    });

    it('cancels the row when its run is gone', async () => {
        mockDb.workflowRun.findFirst.mockResolvedValue(null);
        await sweep();
        expect(settleWrite()?.data).toMatchObject({ status: 'CANCELLED', outcomeReason: 'RUN_NOT_FOUND' });
        expect(mockDb.aiDecisionLog.findMany).not.toHaveBeenCalled();
        expect(mockPostTraces).not.toHaveBeenCalled();
    });

    it('retries an export that threw, naming the error in the log', async () => {
        mockReadConnection.mockRejectedValue(new Error('socket closed'));
        expect(await sweep()).toEqual({ due: 1, sent: 0, retrying: 1, settledOther: 0 });
        expect(mockWarn).toHaveBeenCalledWith('agent365 telemetry: an export threw', expect.objectContaining({ exportId: 'exp-1', error: 'socket closed' }));
        expect(retryWrite()?.data.outcomeReason).toBe('ERROR');
    });

    it('logs a thrown value that is not an Error without its contents', async () => {
        mockReadConnection.mockRejectedValue('secret-looking text');
        await sweep();
        expect(mockWarn).toHaveBeenCalledWith('agent365 telemetry: an export threw', expect.objectContaining({ error: 'non-Error thrown' }));
    });
});

describe('sending', () => {
    it('sends every request and settles SENT with the routed total', async () => {
        mockBuildRunExport.mockReturnValue([
            { body: { b: 1 }, spanCount: 2 },
            { body: { b: 2 }, spanCount: 4 },
        ]);
        mockPostTraces
            .mockResolvedValueOnce({ kind: 'SENT', routedSpanCount: 2, correlationId: 'corr-a' })
            .mockResolvedValueOnce({ kind: 'SENT', routedSpanCount: 3, correlationId: null });
        expect(await sweep()).toEqual({ due: 1, sent: 1, retrying: 0, settledOther: 0 });
        expect(mockPostTraces).toHaveBeenNthCalledWith(2, {
            token: 'agent-token',
            entraTenantId: ENTRA_TENANT,
            agentAppId: AGENT_APP,
            body: { b: 2 },
            spanCount: 4,
        });
        // The correlation id of an earlier answer is kept when a later one names none.
        expect(settleWrite()?.data).toMatchObject({ status: 'SENT', outcomeReason: null, spanCount: 6, routedSpanCount: 5, correlationId: 'corr-a' });
        expect(mockRecordExport).toHaveBeenCalledWith({ outcome: 'sent', reason: 'NONE' });
    });

    it('records no correlation id when no answer named one', async () => {
        mockPostTraces.mockResolvedValue({ kind: 'SENT', routedSpanCount: 3, correlationId: null });
        await sweep();
        expect(settleWrite()?.data).not.toHaveProperty('correlationId');
    });

    it('retries a transient send, keeping the span count', async () => {
        mockPostTraces.mockResolvedValue({ kind: 'TRANSIENT', reason: 'UNREACHABLE' });
        await sweep();
        expect(retryWrite()?.data.outcomeReason).toBe('UNREACHABLE');
    });

    it('fails a transient send on the last attempt, with the span count', async () => {
        retryRow = { attempts: MAX_ATTEMPTS };
        mockPostTraces.mockResolvedValue({ kind: 'TRANSIENT', reason: 'UNREACHABLE' });
        await sweep();
        expect(settleWrite()?.data).toMatchObject({ status: 'FAILED', outcomeReason: 'UNREACHABLE', spanCount: 3 });
    });

    it('settles a refused send REFUSED', async () => {
        mockPostTraces.mockResolvedValue({ kind: 'REFUSED', reason: 'SERVICE_REFUSED' });
        await sweep();
        expect(settleWrite()?.data).toMatchObject({ status: 'REFUSED', outcomeReason: 'SERVICE_REFUSED', spanCount: 3 });
    });

    it('settles a rejected request REJECTED and stops sending', async () => {
        mockBuildRunExport.mockReturnValue([
            { body: { b: 1 }, spanCount: 1 },
            { body: { b: 2 }, spanCount: 1 },
        ]);
        mockPostTraces.mockResolvedValue({ kind: 'REJECTED', reason: 'TOO_LARGE', correlationId: 'corr-r' });
        await sweep();
        expect(mockPostTraces).toHaveBeenCalledTimes(1);
        expect(settleWrite()?.data).toMatchObject({ status: 'REJECTED', outcomeReason: 'TOO_LARGE', correlationId: 'corr-r' });
    });

    it('settles an unrouted request NOT_ELIGIBLE: a 200 is not ingestion', async () => {
        mockPostTraces.mockResolvedValue({ kind: 'NOT_ROUTED', reason: 'NOT_ROUTED', correlationId: null });
        await sweep();
        expect(settleWrite()?.data).toMatchObject({ status: 'NOT_ELIGIBLE', outcomeReason: 'NOT_ROUTED' });
    });

    it('skips a settlement a turn-off reached first, counting nothing', async () => {
        settleCount = 0;
        expect(await sweep()).toEqual({ due: 1, sent: 0, retrying: 0, settledOther: 0 });
        expect(mockRecordExport).not.toHaveBeenCalled();
    });
});

describe('the spans come from stored rows', () => {
    it('ends the run at its last update when it never completed, and withholds what it never recorded', async () => {
        mockDb.workflowRun.findFirst.mockResolvedValue({ ...RUN, completedAt: null });
        await sweep();
        const facts = factsBuilt();
        expect(facts.traceId).toBe(sha256('agent365-trace:run-1').slice(0, 32));
        expect(facts.run).toMatchObject({
            id: 'run-1',
            workflowKey: 'agent-profile:p1@v1',
            status: 'COMPLETED',
            startMs: RUN.startedAt.getTime(),
            endMs: RUN.updatedAt.getTime(),
            input: { kind: 'WITHHELD', reason: 'NOT_RECORDED', digest: null },
            output: { kind: 'WITHHELD', reason: 'NOT_RECORDED', digest: null },
            truncated: false,
        });
        expect(facts.agent).toEqual({ inflectAgentId: 'agent-1', name: 'Reviewer', agentAppId: AGENT_APP, blueprintAppId: BLUEPRINT });
        expect(facts.entraTenantId).toBe(ENTRA_TENANT);
        expect(mockGuardEgress).not.toHaveBeenCalled();
    });

    it('sends the run\'s input and summary when the scan passes them clean', async () => {
        mockDb.workflowRun.findFirst.mockResolvedValue({ ...RUN, contextJson: '{"q":"hello"}', summary: 'All done.' });
        await sweep();
        const facts = factsBuilt();
        expect(facts.run.endMs).toBe(RUN.completedAt!.getTime());
        expect(facts.run.input).toEqual({ kind: 'TEXT', text: '{"q":"hello"}' });
        expect(facts.run.output).toEqual({ kind: 'TEXT', text: 'All done.' });
        expect(mockGuardEgress).toHaveBeenCalledWith(expect.objectContaining({ tenantId: 'tenant-1' }), 'All done.', {
            source: 'agent365-export:run-1:summary',
        });
    });

    it.each([
        ['blocked', { blocked: true, reviewRequired: false }],
        ['held for review', { blocked: false, reviewRequired: true }],
    ])('sends only the digest of a text the scan %s', async (_label, verdict) => {
        mockDb.workflowRun.findFirst.mockResolvedValue({ ...RUN, summary: 'carries a secret' });
        mockGuardEgress.mockResolvedValue(verdict);
        await sweep();
        expect(factsBuilt().run.output).toEqual({ kind: 'WITHHELD', reason: 'SECRET_SCAN', digest: sha256('carries a secret') });
    });

    it('builds a chat span per model call, and leaves out the run\'s disclosure rows', async () => {
        const at = new Date('2026-12-10T11:01:00.000Z');
        mockDb.aiDecisionLog.findMany.mockResolvedValue([
            { id: 'd1', createdAt: at, latencyMs: 1500, model: 'm', provider: 'p', tokensIn: 10, tokensOut: 20, inputDigest: 'dg1', outputSummary: 'Reply.', feature: 'agentic-run:tool-runner' },
            { id: 'd2', createdAt: at, latencyMs: null, model: 'm', provider: 'p', tokensIn: null, tokensOut: null, inputDigest: 'dg2', outputSummary: null, feature: 'agentic-run:tool-runner' },
            { id: 'd3', createdAt: at, latencyMs: 5, model: 'x', provider: 'x', tokensIn: 0, tokensOut: 0, inputDigest: 'dg3', outputSummary: 'disclosure', feature: 'external-tool-disclosure' },
        ]);
        await sweep();
        const chats = factsBuilt().chats;
        expect(chats).toHaveLength(2);
        expect(chats[0]).toEqual({
            spanId: sha256('agent365-span:d1').slice(0, 16),
            startMs: at.getTime() - 1500,
            endMs: at.getTime(),
            model: 'm',
            provider: 'p',
            tokensIn: 10,
            tokensOut: 20,
            input: { kind: 'WITHHELD', reason: 'NOT_RETAINED', digest: 'dg1' },
            output: { kind: 'TEXT', text: 'Reply.' },
        });
        // No recorded latency: the span starts where it ends. No reply: withheld, not invented.
        expect(chats[1]).toMatchObject({ startMs: at.getTime(), endMs: at.getTime(), output: { kind: 'WITHHELD', reason: 'NOT_RECORDED', digest: null } });
        expect(mockGuardEgress).toHaveBeenCalledWith(expect.anything(), 'Reply.', { source: 'agent365-export:run-1:chat-0' });
    });

    it('builds a tool span per call, its result never sent', async () => {
        const at = new Date('2026-12-10T11:02:00.000Z');
        mockDb.workflowStep.findMany.mockResolvedValue([
            { id: 's1', seq: 4, at, toolCalled: 'list_risks', inputJson: '{"limit":5}', status: 'SUCCEEDED' },
            { id: 's2', seq: 5, at, toolCalled: null, inputJson: null, status: 'FAILED' },
        ]);
        await sweep();
        const tools = factsBuilt().tools;
        expect(tools[0]).toEqual({
            spanId: sha256('agent365-span:s1').slice(0, 16),
            startMs: at.getTime(),
            endMs: at.getTime(),
            name: 'list_risks',
            callId: 's1',
            failed: false,
            arguments: { kind: 'TEXT', text: '{"limit":5}' },
            result: { kind: 'WITHHELD', reason: 'NOT_RETAINED', digest: null },
        });
        expect(tools[1]).toMatchObject({ name: 'unknown', failed: true, arguments: { kind: 'WITHHELD', reason: 'NOT_RECORDED', digest: null } });
        expect(mockGuardEgress).toHaveBeenCalledWith(expect.anything(), '{"limit":5}', { source: 'agent365-export:run-1:tool-4' });
        const toolRead = mockDb.workflowStep.findMany.mock.calls[0][0];
        expect(toolRead.where).toEqual({ tenantId: 'tenant-1', runId: 'run-1', kind: 'TOOL_CALL' });
        expect(toolRead.take).toBe(MAX_CALLS_READ + 1);
    });

    it.each([
        ['model calls', 'decisions'],
        ['tool calls', 'tools'],
    ])('marks the run truncated, and sends at most the cap, when it made more %s than are read', async (_label, which) => {
        const at = new Date('2026-12-10T11:02:00.000Z');
        const many = MAX_CALLS_READ + 1;
        if (which === 'decisions') {
            mockDb.aiDecisionLog.findMany.mockResolvedValue(
                Array.from({ length: many }, (_, i) => ({
                    id: `d${i}`, createdAt: at, latencyMs: 1, model: 'm', provider: 'p', tokensIn: 1, tokensOut: 1, inputDigest: null, outputSummary: null, feature: 'agentic-run:flue',
                })),
            );
        } else {
            mockDb.workflowStep.findMany.mockResolvedValue(
                Array.from({ length: many }, (_, i) => ({ id: `s${i}`, seq: i, at, toolCalled: 't', inputJson: null, status: 'SUCCEEDED' })),
            );
        }
        await sweep();
        const facts = factsBuilt();
        expect(facts.run.truncated).toBe(true);
        expect(which === 'decisions' ? facts.chats : facts.tools).toHaveLength(MAX_CALLS_READ);
    });

    it('labels the sponsor as the user when the run has no starter', async () => {
        await sweep();
        expect(factsBuilt().user).toEqual({ id: SPONSOR_OID, isPerson: false });
        expect(mockResolveSponsor).not.toHaveBeenCalled();
    });

    it('names the starter as a person when the directory matches them', async () => {
        mockDb.workflowRun.findFirst.mockResolvedValue({ ...RUN, startedByUserId: 'user-7' });
        mockResolveSponsor.mockResolvedValue({ ok: true, sponsorObjectId: STARTER_OID });
        await sweep();
        expect(mockResolveSponsor).toHaveBeenCalledWith(expect.any(Function), 'tenant-1', 'user-7', ENTRA_TENANT);
        expect(factsBuilt().user).toEqual({ id: STARTER_OID, isPerson: true });
    });

    it('falls back to the sponsor, not a person, when the starter does not resolve', async () => {
        mockDb.workflowRun.findFirst.mockResolvedValue({ ...RUN, startedByUserId: 'user-7' });
        await sweep();
        expect(factsBuilt().user).toEqual({ id: SPONSOR_OID, isPerson: false });
    });
});
