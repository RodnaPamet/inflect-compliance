/**
 * The managed-agents clean-up's orchestration over a fake store and a fake
 * provider: what the tenant purge, a connection removal, a DSAR erasure, the
 * retry of open records, the reconciliation and an operator's Abort write and
 * report for each outcome a pass can have, refusals named by their reason.
 * No socket is opened: the client constructor and the provider calls are mocks.
 */
jest.mock('@/env', () => ({ env: { NODE_ENV: 'test' } }));

jest.mock('@/lib/db-context', () => ({
    runInTenantJobContext: (_opts: unknown, fn: (db: unknown) => unknown) => fn(mockDb),
    runInGlobalContext: (fn: (db: unknown) => unknown) => fn(mockDb),
}));
jest.mock('@/lib/db/rls-middleware', () => ({
    runWithoutRls: (_opts: unknown, fn: (db: unknown) => unknown) => fn(mockDb),
    withRlsTripwireExtension: <T,>(client: T): T => client,
}));
jest.mock('@/lib/agentic/managed-agents/cleanup', () => ({
    ...jest.requireActual('@/lib/agentic/managed-agents/cleanup'),
    deleteSession: (...args: unknown[]) => mockDeleteSession(...args),
    runCleanupPass: (...args: unknown[]) => mockRunCleanupPass(...args),
}));
jest.mock('@/lib/agentic/tool-runner/client', () => ({
    managedAgentsClientFor: (input: unknown) => mockClientFor(input),
}));
jest.mock('@/lib/agentic/managed-agents/workspace', () => ({
    INFLECT_HOSTED_CONNECTION_ID: 'inflect-hosted',
    inflectHostedWorkspace: () => mockHosted(),
}));
jest.mock('@/lib/agentic/managed-agents/workspace-header', () => ({
    logWorkspaceHeaderTally: jest.fn(),
}));
jest.mock('@/lib/security/tenant-sealed', () => ({
    openTenantSecret: (_tenantId: string, sealed: string) => mockOpenSecret(sealed),
}));
jest.mock('@/lib/agentic/drivers/step-recorder', () => ({
    recordStep: (...args: unknown[]) => mockRecordStep(...args),
}));
jest.mock('@/app-layer/context-system', () => ({
    buildSystemContext: (input: { tenantId: string }) => ({ tenantId: input.tenantId, system: true }),
}));
jest.mock('@/lib/observability/integration-metrics', () => ({
    recordManagedAgentsAbandonedSession: (...a: unknown[]) => mockMetric('abandoned', ...a),
    recordManagedAgentsCleanup: (...a: unknown[]) => mockMetric('cleanup', ...a),
    recordManagedAgentsFailedDeleteRetry: (...a: unknown[]) => mockMetric('failedDeleteRetry', ...a),
    recordManagedAgentsLostDelete: (...a: unknown[]) => mockMetric('lostDelete', ...a),
}));
jest.mock('@/lib/observability/logger', () => ({
    logger: { info: jest.fn(), warn: jest.fn(), error: (...a: unknown[]) => mockLogError(...a), debug: jest.fn() },
}));

import type { CleanupPassResult } from '@/lib/agentic/managed-agents/cleanup';
import {
    ABANDONED_SESSION_MIN_AGE_MS,
    CLEANUP_ABANDON_AFTER_DAYS,
    attemptCleanupRecord,
    cleanUpManagedAgentsBeforePurge,
    openConnectionRemovalCleanup,
    openDsarErasureCleanups,
    reconcileLostSessionDeletes,
    retryOpenManagedAgentsCleanups,
    settleAbortedRunSessions,
} from '@/app-layer/usecases/managed-agents-cleanup';
import { makeRequestContext } from '../../helpers/make-context';

// ─── The fake store ─────────────────────────────────────────────────────────

interface ConnRow { id: string; configJson: unknown; secretEncrypted: string | null }
interface StepRow { runId: string; inputJson: string | null; at: Date; status: 'DONE' | 'FAILED'; seq: number }
interface CleanupRow {
    id: string; tenantId: string; trigger: string; connectionId: string; status: string;
    coversUntil: Date; createdAt: Date;
    pendingSessionIds: string[]; pendingAgentIds: string[]; deletedSessionIds: string[]; archivedAgentIds: string[];
}

const world = {
    connections: [] as ConnRow[],
    provisions: [] as Array<{ connectionId: string; anthropicAgentId: string }>,
    cleanups: [] as CleanupRow[],
    steps: [] as StepRow[],
    /** Runs the tenant holds (the crash window's second half). */
    tenantRuns: new Set<string>(),
    /** Runs a continuation may reconnect to (RUNNING, or recently PAUSED). */
    heldRuns: new Set<string>(),
    /** Runs read by their own state (PAUSED past the hold, or ended recently). */
    longLivedRuns: [] as string[],
    reconnectTenants: [] as string[],
    hostedTenants: [] as string[],
    created: [] as Array<Record<string, unknown>>,
    updated: [] as Array<{ where: Record<string, unknown>; data: Record<string, unknown> }>,
    updateCount: 1,
    throwOnStepRead: false,
};

type Where = Record<string, unknown> & { runId?: { in: string[] }; status?: unknown; id?: { in: string[] }; OR?: unknown; driver?: unknown };

const mockDb = {
    integrationConnection: {
        findMany: jest.fn(async (args: { where: { id?: string; provider?: string; tenant?: unknown }; distinct?: unknown }) => {
            if (args.distinct) return world.reconnectTenants.map((tenantId) => ({ tenantId }));
            return world.connections.filter((c) => !args.where.id || c.id === args.where.id);
        }),
        findFirst: jest.fn(async () => (world.connections[0] ? { id: world.connections[0].id } : null)),
    },
    agentProfileProvision: {
        findFirst: jest.fn(async (args: { where: { connectionId?: string } }) => {
            const hit = world.provisions.find((p) => !args.where.connectionId || p.connectionId === args.where.connectionId);
            return hit ? { id: 'prov' } : null;
        }),
        findMany: jest.fn(async (args: { distinct?: unknown }) => {
            if (args.distinct) return world.hostedTenants.map((tenantId) => ({ tenantId }));
            return world.provisions.map((p) => ({ ...p }));
        }),
    },
    managedAgentsCleanup: {
        findFirst: jest.fn(async (args: { where: { connectionId?: string; trigger?: string; status?: string } }) => {
            const w = args.where;
            return world.cleanups.find((c) =>
                (!w.connectionId || c.connectionId === w.connectionId) &&
                (!w.trigger || c.trigger === w.trigger) &&
                (!w.status || c.status === w.status)) ?? null;
        }),
        findMany: jest.fn(async (args: { where: { status?: string } }) =>
            world.cleanups.filter((c) => !args.where.status || c.status === args.where.status)),
        create: jest.fn(async (args: { data: Record<string, unknown> }) => {
            world.created.push(args.data);
            const row: CleanupRow = {
                id: `cleanup-${world.created.length}`,
                tenantId: String(args.data.tenantId),
                trigger: String(args.data.trigger),
                connectionId: String(args.data.connectionId),
                status: String(args.data.status),
                coversUntil: args.data.coversUntil as Date,
                createdAt: new Date('2026-12-01T00:00:00Z'),
                pendingSessionIds: [], pendingAgentIds: [], deletedSessionIds: [], archivedAgentIds: [],
            };
            return row;
        }),
        updateMany: jest.fn(async (args: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
            world.updated.push(args);
            return { count: world.updateCount };
        }),
    },
    workflowStep: {
        findMany: jest.fn(async (args: { where: Where; take: number }) => {
            if (world.throwOnStepRead) throw new Error('ledger unavailable');
            const w = args.where;
            if (w.status === 'FAILED') {
                return world.steps.filter((s) => s.status === 'FAILED').map((s) => ({ runId: s.runId })).slice(0, args.take);
            }
            const runIds = w.runId?.in;
            return world.steps
                .filter((s) => !runIds || runIds.includes(s.runId))
                .map((s) => ({ runId: s.runId, inputJson: s.inputJson, at: s.at }))
                .slice(0, args.take);
        }),
        findFirst: jest.fn(async (args: { where: { runId: string } }) => {
            const mine = world.steps.filter((s) => s.runId === args.where.runId);
            return mine.length ? { seq: Math.max(...mine.map((s) => s.seq)) } : null;
        }),
    },
    workflowRun: {
        findMany: jest.fn(async (args: { where: Where }) => {
            const w = args.where;
            if (w.driver) return world.longLivedRuns.map((id) => ({ id }));
            const ids = w.id?.in ?? [];
            if (w.OR) return ids.filter((id) => world.heldRuns.has(id)).map((id) => ({ id }));
            return ids.filter((id) => world.tenantRuns.has(id)).map((id) => ({ id }));
        }),
    },
};

// ─── The fake provider ──────────────────────────────────────────────────────

const mockRetrieve = jest.fn();
const mockDelete = jest.fn();
const mockClient = { beta: { sessions: { retrieve: mockRetrieve, delete: mockDelete } } };
const mockClientFor = jest.fn((_input: unknown): { ok: true; client: unknown } | { ok: false; reason: string } => ({ ok: true, client: mockClient }));
const mockDeleteSession = jest.fn(async (..._a: unknown[]): Promise<string> => 'DONE');
const mockRunCleanupPass = jest.fn(async (..._a: unknown[]): Promise<CleanupPassResult> => pass({}));
const mockHosted = jest.fn((): { ok: true; workspaceId: string; apiKey: string } | { ok: false; reason: string } =>
    ({ ok: false, reason: 'HOSTED_NOT_ACTIVE' }));
const mockOpenSecret = jest.fn(async (sealed: string) => {
    if (sealed === 'unopenable') throw new Error('cannot open');
    return sealed;
});
const mockRecordStep = jest.fn(async (..._a: unknown[]) => undefined);
const mockMetric = jest.fn();
const mockLogError = jest.fn();

function pass(overrides: Partial<CleanupPassResult>): CleanupPassResult {
    return {
        deletedSessionIds: [], archivedAgentIds: [], crashWindowSessionIds: [], remaining: {},
        remainingSessionIds: [], remainingAgentIds: [], reason: null, ...overrides,
    };
}

const TENANT = 'tenant-1';
const KEY = JSON.stringify({ apiKey: ' sk-ant-test ' }); // pragma: allowlist secret -- a placeholder, never sent

function conn(id: string, config: unknown = { workspaceId: ' wrkspc_1 ' }, secret: string | null = KEY): ConnRow {
    return { id, configJson: config, secretEncrypted: secret };
}

let seq = 0;
function step(runId: string, input: unknown, at = new Date('2026-12-01T00:00:00Z')): StepRow {
    const lifecycle = (input as { lifecycle?: string } | null)?.lifecycle;
    seq += 1;
    return {
        runId,
        inputJson: input === undefined ? null : typeof input === 'string' ? input : JSON.stringify(input),
        at,
        status: lifecycle === 'SESSION_DELETE_FAILED' ? 'FAILED' : 'DONE',
        seq,
    };
}
const session = (runId: string, sessionId: string, connectionId: string, lifecycle: string, at?: Date) =>
    step(runId, { lifecycle, sessionId, connectionId }, at);

function record(overrides: Partial<CleanupRow>): CleanupRow {
    return {
        id: 'rec-1', tenantId: TENANT, trigger: 'CONNECTION_REMOVED', connectionId: 'conn-a', status: 'OPEN',
        coversUntil: new Date('2026-12-10T00:00:00Z'), createdAt: new Date('2026-12-10T00:00:00Z'),
        pendingSessionIds: [], pendingAgentIds: [], deletedSessionIds: [], archivedAgentIds: [],
        ...overrides,
    };
}

function recordedLifecycles(): Array<{ runId: string; lifecycle: string; facts: Record<string, unknown> }> {
    return mockRecordStep.mock.calls.map((c) => {
        const rec = c[4] as { input: Record<string, unknown> };
        const { lifecycle, ...facts } = rec.input;
        return { runId: String(c[1]), lifecycle: String(lifecycle), facts };
    });
}

const metrics = (name: string) => mockMetric.mock.calls.filter((c) => c[0] === name).map((c) => c[1]);

beforeEach(() => {
    jest.clearAllMocks();
    Object.assign(world, {
        connections: [], provisions: [], cleanups: [], steps: [],
        tenantRuns: new Set<string>(), heldRuns: new Set<string>(), longLivedRuns: [],
        reconnectTenants: [], hostedTenants: [], created: [], updated: [], updateCount: 1, throwOnStepRead: false,
    });
    mockClientFor.mockImplementation(() => ({ ok: true, client: mockClient }));
    mockDeleteSession.mockImplementation(async () => 'DONE');
    mockRunCleanupPass.mockImplementation(async () => pass({}));
    mockHosted.mockImplementation(() => ({ ok: false, reason: 'HOSTED_NOT_ACTIVE' }));
});

// ─── Trigger 1: the purge ───────────────────────────────────────────────────

describe('cleanUpManagedAgentsBeforePurge', () => {
    it('records nothing and asks the provider nothing for a tenant with no footprint', async () => {
        const out = await cleanUpManagedAgentsBeforePurge(TENANT);
        expect(out).toEqual({ records: [] });
        expect(mockClientFor).not.toHaveBeenCalled();
        expect(world.created).toEqual([]);
    });

    it('a connection whose plan is empty is DONE with NOTHING_RECORDED, with no key read and no client built', async () => {
        world.connections = [conn('conn-a')];
        const out = await cleanUpManagedAgentsBeforePurge(TENANT, { now: new Date('2026-12-20T00:00:00Z'), deadlineMs: 5_000 });
        expect(out.records).toEqual([{ id: 'cleanup-1', connectionId: 'conn-a', status: 'DONE', reason: 'NOTHING_RECORDED' }]);
        expect(mockClientFor).not.toHaveBeenCalled();
        expect(world.created[0]).toMatchObject({ trigger: 'TENANT_PURGE', workspaceId: 'wrkspc_1', status: 'DONE', closedAt: expect.any(Date) });
    });

    it('a session recorded on a connection whose row is gone is PURGED_KEY_DESTROYED_UNFINISHED with CONNECTION_GONE, and alerts', async () => {
        world.provisions = [{ connectionId: 'conn-gone', anthropicAgentId: 'agent_1' }];
        world.steps = [session('run-1', 'sess_1', 'conn-gone', 'SESSION_CREATED')];
        const out = await cleanUpManagedAgentsBeforePurge(TENANT);
        expect(out.records).toEqual([
            { id: 'cleanup-1', connectionId: 'conn-gone', status: 'PURGED_KEY_DESTROYED_UNFINISHED', reason: 'CONNECTION_GONE' },
        ]);
        expect(world.created[0]).toMatchObject({ workspaceId: '', pendingSessionIds: ['sess_1'], pendingAgentIds: ['agent_1'] });
        expect(mockLogError).toHaveBeenCalledWith('managed-agents: the remote clean-up did not finish', expect.objectContaining({
            status: 'PURGED_KEY_DESTROYED_UNFINISHED', reason: 'CONNECTION_GONE', sessionsLeft: 1, agentsLeft: 1,
        }));
    });

    it('a connection with no config and no secret is refused CONNECTION_UNREADABLE, its plan carried on the record', async () => {
        world.connections = [conn('conn-a', null, null)];
        world.steps = [session('run-1', 'sess_1', 'conn-a', 'SESSION_KEPT')];
        const out = await cleanUpManagedAgentsBeforePurge(TENANT);
        expect(out.records[0]).toMatchObject({ status: 'PURGED_KEY_DESTROYED_UNFINISHED', reason: 'CONNECTION_UNREADABLE' });
        expect(world.created[0]).toMatchObject({ workspaceId: '', pendingSessionIds: ['sess_1'] });
    });

    it('a workspace id that is not a string reads as none, and a key that cannot be opened reads as none', async () => {
        world.connections = [conn('conn-a', { workspaceId: 42 }), conn('conn-b', { workspaceId: 'w' }, 'unopenable')];
        world.steps = [session('run-1', 's1', 'conn-a', 'SESSION_CREATED'), session('run-2', 's2', 'conn-b', 'SESSION_CREATED')];
        const out = await cleanUpManagedAgentsBeforePurge(TENANT);
        expect(out.records.map((r) => [r.connectionId, r.reason])).toEqual([
            ['conn-a', 'CONNECTION_UNREADABLE'],
            ['conn-b', 'CONNECTION_UNREADABLE'],
        ]);
        expect(mockClientFor).not.toHaveBeenCalled();
    });

    it.each([
        ['SDK_AMBIENT_HEADERS_SET', 'SDK_AMBIENT_HEADERS_SET'],
        ['SOMETHING_ELSE', 'CONNECTION_UNREADABLE'],
    ])('a client refused %s is recorded %s', async (refusal, reason) => {
        world.connections = [conn('conn-a')];
        world.steps = [session('run-1', 's1', 'conn-a', 'SESSION_CREATED')];
        mockClientFor.mockImplementation(() => ({ ok: false, reason: refusal }));
        const out = await cleanUpManagedAgentsBeforePurge(TENANT);
        expect(out.records[0].reason).toBe(reason);
        expect(mockRunCleanupPass).not.toHaveBeenCalled();
    });

    it('a pass that throws is CLEANUP_FAILED, and the tally line is still written', async () => {
        const { logWorkspaceHeaderTally } = jest.requireMock('@/lib/agentic/managed-agents/workspace-header') as { logWorkspaceHeaderTally: jest.Mock };
        world.connections = [conn('conn-a')];
        world.steps = [session('run-1', 's1', 'conn-a', 'SESSION_CREATED')];
        mockRunCleanupPass.mockImplementation(async () => { throw new Error('boom'); });
        const out = await cleanUpManagedAgentsBeforePurge(TENANT);
        expect(out.records[0]).toMatchObject({ status: 'PURGED_KEY_DESTROYED_UNFINISHED', reason: 'CLEANUP_FAILED' });
        expect(logWorkspaceHeaderTally).toHaveBeenCalledWith(mockClient);
    });

    it('a client constructor that throws is CLEANUP_FAILED, with the plan carried on the record', async () => {
        world.connections = [conn('conn-a')];
        world.steps = [session('run-1', 's1', 'conn-a', 'SESSION_CREATED')];
        mockClientFor.mockImplementation(() => { throw new Error('constructor failed'); });
        const out = await cleanUpManagedAgentsBeforePurge(TENANT);
        expect(out.records[0]).toMatchObject({ status: 'PURGED_KEY_DESTROYED_UNFINISHED', reason: 'CLEANUP_FAILED' });
        expect(world.created[0]).toMatchObject({ pendingSessionIds: ['s1'] });
    });

    it('the crash window\'s run check answers only the runs this tenant holds', async () => {
        world.connections = [conn('conn-a')];
        world.steps = [session('run-1', 's1', 'conn-a', 'SESSION_CREATED')];
        world.tenantRuns = new Set(['run-1']);
        const answers: Array<ReadonlySet<string>> = [];
        mockRunCleanupPass.mockImplementation(async (...args: unknown[]) => {
            const opts = args[2] as { runsHeld: (ids: readonly string[]) => Promise<ReadonlySet<string>> };
            answers.push(await opts.runsHeld([]));
            answers.push(await opts.runsHeld(['run-1', 'run-foreign']));
            return pass({ deletedSessionIds: ['s1'] });
        });
        await cleanUpManagedAgentsBeforePurge(TENANT);
        expect(answers.map((a) => [...a])).toEqual([[], ['run-1']]);
    });

    it('a finished pass over a truncated ledger is not DONE: it is LEDGER_TRUNCATED', async () => {
        world.connections = [conn('conn-a')];
        world.steps = Array.from({ length: 10_001 }, () => session('run-1', 's1', 'conn-a', 'SESSION_CREATED'));
        mockRunCleanupPass.mockImplementation(async () => pass({ deletedSessionIds: ['s1'] }));
        const out = await cleanUpManagedAgentsBeforePurge(TENANT);
        expect(out.records[0]).toMatchObject({ status: 'PURGED_KEY_DESTROYED_UNFINISHED', reason: 'LEDGER_TRUNCATED' });
    });

    it('a pass that removed everything is DONE with no reason, and the open records it carried are SUPERSEDED_BY_PURGE', async () => {
        world.connections = [conn('conn-a')];
        world.provisions = [{ connectionId: 'conn-a', anthropicAgentId: 'agent_1' }, { connectionId: 'conn-a', anthropicAgentId: 'agent_1' }];
        world.cleanups = [
            record({ id: 'open-a', connectionId: 'conn-a', pendingSessionIds: ['s-old', 's-done'], deletedSessionIds: ['s-done'] }),
            record({ id: 'open-b', connectionId: 'conn-b', pendingSessionIds: ['s-b'] }),
            record({ id: 'done-a', connectionId: 'conn-a', status: 'DONE', archivedAgentIds: ['agent_2'] }),
        ];
        mockRunCleanupPass.mockImplementation(async (...args: unknown[]) => {
            const plan = args[1] as { sessionIds: string[]; agentIds: string[] };
            return pass({ deletedSessionIds: plan.sessionIds, archivedAgentIds: plan.agentIds });
        });
        const out = await cleanUpManagedAgentsBeforePurge(TENANT);
        // conn-a: the open record's pending session, minus the one it deleted; the duplicate provision once.
        const planA = mockRunCleanupPass.mock.calls[0][1] as { sessionIds: string[]; agentIds: string[] };
        expect(planA.sessionIds).toEqual(['s-old']);
        expect(planA.agentIds).toEqual(['agent_1']);
        // conn-b has no row: its open record's session is unreachable.
        expect(out.records).toEqual([
            { id: 'cleanup-1', connectionId: 'conn-a', status: 'DONE', reason: null },
            { id: 'cleanup-2', connectionId: 'conn-b', status: 'PURGED_KEY_DESTROYED_UNFINISHED', reason: 'CONNECTION_GONE' },
        ]);
        expect(world.updated[0]).toEqual({
            where: { tenantId: TENANT, id: { in: ['open-a', 'open-b'] }, status: 'OPEN' },
            data: { status: 'SUPERSEDED_BY_PURGE', closedAt: expect.any(Date) },
        });
    });

    it('Inflect\'s own workspace left unfinished stays OPEN with its reason and raises no alert', async () => {
        world.provisions = [{ connectionId: 'inflect-hosted', anthropicAgentId: 'agent_h' }];
        const out = await cleanUpManagedAgentsBeforePurge(TENANT);
        expect(out.records).toEqual([{ id: 'cleanup-1', connectionId: 'inflect-hosted', status: 'OPEN', reason: 'HOSTED_NOT_ACTIVE' }]);
        expect(world.created[0]).toMatchObject({ status: 'OPEN', closedAt: null, pendingAgentIds: ['agent_h'] });
        expect(mockLogError).not.toHaveBeenCalled();
    });

    it('a failure before any record is written is logged, metered and swallowed', async () => {
        world.connections = [conn('conn-a')];
        world.throwOnStepRead = true;
        const out = await cleanUpManagedAgentsBeforePurge(TENANT);
        expect(out).toEqual({ records: [] });
        expect(mockLogError).toHaveBeenCalledWith(
            'managed-agents: the purge\'s remote clean-up failed before it could record its outcome',
            expect.objectContaining({ error: 'ledger unavailable' }),
        );
        expect(metrics('cleanup')).toEqual([{ trigger: 'TENANT_PURGE', status: 'PURGED_KEY_DESTROYED_UNFINISHED', reason: 'CLEANUP_FAILED' }]);
    });

    it('a non-Error thrown is reported as such', async () => {
        world.connections = [conn('conn-a')];
        mockDb.workflowStep.findMany.mockImplementationOnce(async () => { throw 'nope'; });
        await cleanUpManagedAgentsBeforePurge(TENANT);
        expect(mockLogError).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ error: 'a non-Error value was thrown' }));
    });
});

// ─── The ledger reader, through the purge's plan ───────────────────────────

describe('what counts as a recorded session', () => {
    it('ignores steps with no input, unparseable input, an array, a non-session lifecycle or missing ids', async () => {
        world.connections = [conn('conn-a')];
        world.steps = [
            step('run-1', undefined),
            step('run-1', '{not json'),
            step('run-1', '[1,2]'),
            step('run-1', 'null'),
            step('run-1', { lifecycle: 'OTHER', sessionId: 'x', connectionId: 'conn-a' }),
            step('run-1', { lifecycle: 'SESSION_CREATED', sessionId: 7, connectionId: 'conn-a' }),
            step('run-1', { lifecycle: 'SESSION_CREATED', sessionId: 'y' }),
            session('run-1', 's-real', 'conn-a', 'SESSION_CREATED'),
            session('run-2', 's-gone', 'conn-a', 'SESSION_CREATED'),
            session('run-2', 's-gone', 'conn-a', 'SESSION_DELETED'),
        ];
        mockRunCleanupPass.mockImplementation(async () => pass({ deletedSessionIds: ['s-real'] }));
        await cleanUpManagedAgentsBeforePurge(TENANT);
        const plan = mockRunCleanupPass.mock.calls[0][1] as { sessionIds: string[] };
        expect(plan.sessionIds).toEqual(['s-real']);
    });
});

// ─── Triggers 2 and 3 ───────────────────────────────────────────────────────

describe('attemptCleanupRecord', () => {
    it('a finished pass with earlier removals is DONE with no reason, and the record keeps every id removed', async () => {
        world.connections = [conn('conn-a')];
        world.provisions = [{ connectionId: 'conn-a', anthropicAgentId: 'agent_1' }, { connectionId: 'conn-a', anthropicAgentId: 'agent_old' }];
        mockRunCleanupPass.mockImplementation(async () => pass({ archivedAgentIds: ['agent_1', 'agent_p'] }));
        const out = await attemptCleanupRecord(
            record({ deletedSessionIds: ['s-before'], archivedAgentIds: ['agent_old'], pendingAgentIds: ['agent_p', 'agent_old'], pendingSessionIds: ['s-before'] }),
            { now: new Date('2026-12-11T00:00:00Z'), deadlineMs: 5_000 },
        );
        expect(out).toEqual({ status: 'DONE', reason: null });
        const plan = mockRunCleanupPass.mock.calls[0][1] as { sessionIds: string[]; agentIds: string[]; createdAtOrBefore: Date };
        expect(plan.sessionIds).toEqual([]);
        expect(plan.agentIds).toEqual(['agent_1', 'agent_p']);
        expect(world.updated[0].data).toMatchObject({
            status: 'DONE', outcome: null, closedAt: expect.any(Date),
            deletedSessionIds: ['s-before'], archivedAgentIds: ['agent_old', 'agent_1', 'agent_p'],
        });
        expect(metrics('cleanup')).toEqual([{ trigger: 'CONNECTION_REMOVED', status: 'DONE', reason: 'NONE' }]);
    });

    it('a DSAR erasure takes KEPT sessions only and never the agents', async () => {
        world.connections = [conn('conn-a')];
        world.provisions = [{ connectionId: 'conn-a', anthropicAgentId: 'agent_1' }];
        world.steps = [session('run-1', 's-kept', 'conn-a', 'SESSION_KEPT'), session('run-2', 's-created', 'conn-a', 'SESSION_CREATED')];
        mockRunCleanupPass.mockImplementation(async () => pass({ deletedSessionIds: ['s-kept'] }));
        const out = await attemptCleanupRecord(record({ trigger: 'DSAR_ERASURE', pendingAgentIds: ['agent_9'] }));
        expect(out).toEqual({ status: 'DONE', reason: null });
        const plan = mockRunCleanupPass.mock.calls[0][1] as { sessionIds: string[]; agentIds: string[] };
        expect(plan).toMatchObject({ sessionIds: ['s-kept'], agentIds: [] });
    });

    it('an unfinished pass stays OPEN with the pass\'s reason, and no alert', async () => {
        world.connections = [conn('conn-a')];
        world.steps = [session('run-1', 's1', 'conn-a', 'SESSION_CREATED')];
        mockRunCleanupPass.mockImplementation(async () => pass({ remainingSessionIds: ['s1'], reason: 'RATE_LIMITED' }));
        const out = await attemptCleanupRecord(record({}), { now: new Date('2026-12-11T00:00:00Z') });
        expect(out).toEqual({ status: 'OPEN', reason: 'RATE_LIMITED' });
        expect(world.updated[0].data).toMatchObject({ status: 'OPEN', closedAt: null, pendingSessionIds: ['s1'] });
        expect(mockLogError).not.toHaveBeenCalled();
    });

    it(`one not done ${CLEANUP_ABANDON_AFTER_DAYS} days after it opened is ABANDONED, and alerts`, async () => {
        world.connections = [conn('conn-a')];
        mockRunCleanupPass.mockImplementation(async () => pass({ remainingAgentIds: ['agent_1'], reason: 'AUTH_REFUSED' }));
        const out = await attemptCleanupRecord(record({ pendingAgentIds: ['agent_1'], createdAt: new Date('2026-10-01T00:00:00Z') }), {
            now: new Date('2026-12-11T00:00:00Z'),
        });
        expect(out).toEqual({ status: 'ABANDONED', reason: 'AUTH_REFUSED' });
        expect(mockLogError).toHaveBeenCalledWith('managed-agents: the remote clean-up did not finish', expect.objectContaining({ status: 'ABANDONED', agentsLeft: 1 }));
    });

    it('a connection whose row is gone is ABANDONED at once with CONNECTION_GONE', async () => {
        const out = await attemptCleanupRecord(record({ pendingSessionIds: ['s1'] }));
        expect(out).toEqual({ status: 'ABANDONED', reason: 'CONNECTION_GONE' });
    });

    it('a finished pass over a truncated ledger stays OPEN with LEDGER_TRUNCATED', async () => {
        world.connections = [conn('conn-a')];
        world.steps = Array.from({ length: 10_001 }, () => session('run-1', 's1', 'conn-a', 'SESSION_DELETED'));
        world.provisions = [{ connectionId: 'conn-a', anthropicAgentId: 'agent_1' }];
        mockRunCleanupPass.mockImplementation(async () => pass({ archivedAgentIds: ['agent_1'] }));
        const out = await attemptCleanupRecord(record({}), { now: new Date('2026-12-11T00:00:00Z') });
        expect(out).toEqual({ status: 'OPEN', reason: 'LEDGER_TRUNCATED' });
    });

    it('when a concurrent pass already closed the record, nothing is metered', async () => {
        world.connections = [conn('conn-a')];
        world.updateCount = 0;
        const out = await attemptCleanupRecord(record({}));
        expect(out).toEqual({ status: 'DONE', reason: 'NOTHING_RECORDED' });
        expect(metrics('cleanup')).toEqual([]);
    });

    it('a failure is logged and the record stays OPEN with CLEANUP_FAILED', async () => {
        world.throwOnStepRead = true;
        const out = await attemptCleanupRecord(record({}));
        expect(out).toEqual({ status: 'OPEN', reason: 'CLEANUP_FAILED' });
        expect(mockLogError).toHaveBeenCalledWith('managed-agents: a clean-up attempt failed', expect.objectContaining({ error: 'ledger unavailable' }));
        expect(metrics('cleanup')).toEqual([{ trigger: 'CONNECTION_REMOVED', status: 'OPEN', reason: 'CLEANUP_FAILED' }]);
    });

    it('a non-Error thrown during an attempt is reported as such', async () => {
        mockDb.workflowStep.findMany.mockImplementationOnce(async () => { throw 42; });
        await attemptCleanupRecord(record({}));
        expect(mockLogError).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ error: 'a non-Error value was thrown' }));
    });
});

describe('openConnectionRemovalCleanup', () => {
    const ctx = makeRequestContext('OWNER', { tenantId: TENANT });

    it('returns null when the connection is not there', async () => {
        expect(await openConnectionRemovalCleanup(ctx, 'conn-x')).toBeNull();
        expect(world.created).toEqual([]);
    });

    it('joins the OPEN record of the same connection rather than opening a second', async () => {
        world.connections = [conn('conn-a')];
        world.cleanups = [record({ id: 'existing' })];
        const out = await openConnectionRemovalCleanup(ctx, 'conn-a', { now: new Date('2026-12-11T00:00:00Z') });
        expect(out).toEqual({ status: 'DONE', reason: 'NOTHING_RECORDED' });
        expect(world.created).toEqual([]);
        expect(world.updated[0].where).toEqual({ id: 'existing', tenantId: TENANT, status: 'OPEN' });
    });

    it('opens a record for Inflect\'s own workspace by its fixed id, without a connection row', async () => {
        const out = await openConnectionRemovalCleanup(ctx, 'inflect-hosted');
        expect(world.created[0]).toMatchObject({ trigger: 'CONNECTION_REMOVED', connectionId: 'inflect-hosted', workspaceId: '', status: 'OPEN' });
        expect(out).toEqual({ status: 'DONE', reason: 'NOTHING_RECORDED' });
    });

    it('a failure opening the record is logged and returns null', async () => {
        world.connections = [conn('conn-a')];
        mockDb.managedAgentsCleanup.findFirst.mockImplementationOnce(async () => { throw new Error('db down'); });
        expect(await openConnectionRemovalCleanup(ctx, 'conn-a')).toBeNull();
        expect(mockLogError).toHaveBeenCalledWith('managed-agents: the connection-removal clean-up could not be opened', expect.objectContaining({ error: 'db down', connectionId: 'conn-a' }));
        expect(metrics('cleanup')).toEqual([{ trigger: 'CONNECTION_REMOVED', status: 'OPEN', reason: 'CLEANUP_FAILED' }]);
    });

    it('a non-Error thrown opening the record is reported as such', async () => {
        world.connections = [conn('conn-a')];
        mockDb.managedAgentsCleanup.findFirst.mockImplementationOnce(async () => { throw 'x'; });
        await openConnectionRemovalCleanup(ctx, 'conn-a');
        expect(mockLogError).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ error: 'a non-Error value was thrown' }));
    });
});

describe('openDsarErasureCleanups', () => {
    it('skips Inflect\'s own workspace, which keeps no session, and opens one record per tenant connection', async () => {
        world.connections = [conn('conn-a')];
        world.provisions = [{ connectionId: 'inflect-hosted', anthropicAgentId: 'agent_h' }];
        const out = await openDsarErasureCleanups([TENANT, TENANT], { now: new Date('2026-12-11T00:00:00Z') });
        expect(out).toEqual([{ tenantId: TENANT, connectionId: 'conn-a', status: 'DONE', reason: 'NOTHING_RECORDED' }]);
        expect(world.created.map((c) => c.connectionId)).toEqual(['conn-a']);
    });

    it('a tenant whose clean-up cannot be opened is logged and the next is still tried', async () => {
        world.connections = [conn('conn-a')];
        mockDb.managedAgentsCleanup.findFirst.mockImplementationOnce(async () => { throw new Error('locked'); });
        const out = await openDsarErasureCleanups(['tenant-b', TENANT]);
        expect(out.map((r) => r.tenantId)).toEqual(['tenant-b']);
        expect(mockLogError).toHaveBeenCalledWith('managed-agents: the DSAR clean-up could not be opened', expect.objectContaining({ tenantId: TENANT, error: 'locked' }));
        expect(metrics('cleanup')).toContainEqual({ trigger: 'DSAR_ERASURE', status: 'OPEN', reason: 'CLEANUP_FAILED' });
    });

    it('a non-Error thrown for a tenant is reported as such', async () => {
        world.connections = [conn('conn-a')];
        mockDb.managedAgentsCleanup.findFirst.mockImplementationOnce(async () => { throw null; });
        await openDsarErasureCleanups([TENANT]);
        expect(mockLogError).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ error: 'a non-Error value was thrown' }));
    });
});

describe('retryOpenManagedAgentsCleanups', () => {
    it('tallies each OPEN record by the status its attempt reached', async () => {
        world.connections = [conn('conn-a')];
        world.cleanups = [
            record({ id: 'r-done', connectionId: 'conn-a' }),
            record({ id: 'r-gone', connectionId: 'conn-gone', pendingSessionIds: ['s1'] }),
            record({ id: 'r-open', connectionId: 'conn-a', pendingSessionIds: ['s2'] }),
        ];
        mockRunCleanupPass.mockImplementation(async () => pass({ remainingSessionIds: ['s2'], reason: 'PROVIDER_ERROR' }));
        const tally = await retryOpenManagedAgentsCleanups({ now: new Date('2026-12-11T00:00:00Z') });
        expect(tally).toEqual({ attempted: 3, done: 1, abandoned: 1, open: 1 });
    });
});

// ─── The reconciliation ─────────────────────────────────────────────────────

describe('reconcileLostSessionDeletes', () => {
    const now = new Date('2026-12-20T12:00:00Z');
    const old = new Date(now.getTime() - ABANDONED_SESSION_MIN_AGE_MS - 60_000);
    const older = new Date(now.getTime() - ABANDONED_SESSION_MIN_AGE_MS - 120_000);

    it('a tenant with nothing to retry, settle or read back sends nothing', async () => {
        world.reconnectTenants = [TENANT];
        const tally = await reconcileLostSessionDeletes({ now });
        expect(tally.retried + tally.abandoned + tally.checked).toBe(0);
        expect(mockClientFor).not.toHaveBeenCalled();
    });

    it('retries a failed delete: done writes SESSION_DELETED after the run\'s last step, a halting outcome stops the rest', async () => {
        world.reconnectTenants = [TENANT];
        world.connections = [conn('conn-a')];
        world.steps = [
            session('run-1', 's1', 'conn-a', 'SESSION_CREATED'),
            session('run-1', 's1', 'conn-a', 'SESSION_DELETE_FAILED'),
            session('run-2', 's2', 'conn-a', 'SESSION_DELETE_FAILED'),
            session('run-3', 's3', 'conn-a', 'SESSION_DELETE_FAILED'),
        ];
        mockDeleteSession
            .mockImplementationOnce(async () => 'ALREADY_GONE')
            .mockImplementationOnce(async () => 'AUTH_REFUSED');
        const tally = await reconcileLostSessionDeletes({ now });
        expect(tally).toMatchObject({ retried: 3, retriedDeleted: 1, retriedLeft: 2 });
        // The third was not sent: the refused key halts the connection's pass.
        expect(mockDeleteSession).toHaveBeenCalledTimes(2);
        expect(recordedLifecycles()).toEqual([{ runId: 'run-1', lifecycle: 'SESSION_DELETED', facts: { sessionId: 's1', connectionId: 'conn-a' } }]);
        // The step follows the run's last one.
        const lastOfRun = Math.max(...world.steps.filter((s) => s.runId === 'run-1').map((s) => s.seq));
        expect(mockRecordStep.mock.calls[0][2]).toBe(lastOfRun + 1);
        expect(metrics('failedDeleteRetry')).toEqual([{ outcome: 'ALREADY_GONE' }, { outcome: 'AUTH_REFUSED' }, { outcome: 'AUTH_REFUSED' }]);
    });

    it('a failed delete whose step cannot be written is counted left, LEDGER_WRITE_FAILED', async () => {
        world.reconnectTenants = [TENANT];
        world.connections = [conn('conn-a')];
        world.steps = [session('run-1', 's1', 'conn-a', 'SESSION_DELETE_FAILED')];
        mockRecordStep.mockImplementationOnce(async () => { throw new Error('write refused'); });
        const tally = await reconcileLostSessionDeletes({ now });
        expect(tally).toMatchObject({ retried: 1, retriedDeleted: 0, retriedLeft: 1 });
        expect(metrics('failedDeleteRetry')).toEqual([{ outcome: 'LEDGER_WRITE_FAILED' }]);
        expect(mockLogError).toHaveBeenCalledWith(
            'managed-agents: a session whose delete had failed was deleted, but its step could not be written',
            expect.objectContaining({ error: 'write refused' }),
        );
    });

    it('a failed delete on a connection that is gone, unreadable or refused a client is left with that reason', async () => {
        world.reconnectTenants = [TENANT];
        world.connections = [conn('conn-b', { workspaceId: 'w' }, null), conn('conn-c')];
        world.steps = [
            session('run-1', 's1', 'conn-a', 'SESSION_DELETE_FAILED'),
            session('run-2', 's2', 'conn-b', 'SESSION_DELETE_FAILED'),
            session('run-3', 's3', 'conn-c', 'SESSION_DELETE_FAILED'),
        ];
        mockClientFor.mockImplementation(() => ({ ok: false, reason: 'SDK_AMBIENT_HEADERS_SET' }));
        const tally = await reconcileLostSessionDeletes({ now });
        expect(tally).toMatchObject({ retried: 3, retriedLeft: 3 });
        expect(metrics('failedDeleteRetry')).toEqual([
            { outcome: 'CONNECTION_GONE' }, { outcome: 'CONNECTION_UNREADABLE' }, { outcome: 'SDK_AMBIENT_HEADERS_SET' },
        ]);
        expect(mockDeleteSession).not.toHaveBeenCalled();
    });

    it('a client refused for another reason leaves the failed delete CONNECTION_UNREADABLE', async () => {
        world.reconnectTenants = [TENANT];
        world.connections = [conn('conn-a')];
        world.steps = [session('run-1', 's1', 'conn-a', 'SESSION_DELETE_FAILED')];
        mockClientFor.mockImplementation(() => ({ ok: false, reason: 'KEY_MISSING' }));
        await reconcileLostSessionDeletes({ now });
        expect(metrics('failedDeleteRetry')).toEqual([{ outcome: 'CONNECTION_UNREADABLE' }]);
    });

    it('more failed steps than one pass reads are metered LEDGER_TRUNCATED', async () => {
        world.reconnectTenants = [TENANT];
        world.connections = [conn('conn-a')];
        world.steps = Array.from({ length: 1_001 }, (_, i) => session(`run-${i}`, `s${i}`, 'conn-a', 'SESSION_DELETE_FAILED'));
        mockDeleteSession.mockImplementation(async () => 'PROVIDER_UNREACHABLE');
        const tally = await reconcileLostSessionDeletes({ now });
        expect(metrics('failedDeleteRetry')[0]).toEqual({ outcome: 'LEDGER_TRUNCATED' });
        // One batch is attempted; the unreachable provider halts the rest unsent.
        expect(tally.retried).toBe(100);
        expect(mockDeleteSession).toHaveBeenCalledTimes(1);
    });

    it('settles abandoned sessions oldest first: deleted where possible, left on a running session, never a held run\'s', async () => {
        world.reconnectTenants = [TENANT];
        world.connections = [conn('conn-a')];
        world.steps = [
            session('run-new', 's-new', 'conn-a', 'SESSION_CREATED', old),
            session('run-old', 's-old', 'conn-a', 'SESSION_CREATED', older),
            session('run-held', 's-held', 'conn-a', 'SESSION_CREATED', older),
        ];
        world.heldRuns = new Set(['run-held']);
        mockDeleteSession
            .mockImplementationOnce(async () => 'DONE')
            .mockImplementationOnce(async () => 'SESSION_STILL_RUNNING');
        const tally = await reconcileLostSessionDeletes({ now });
        expect(mockDeleteSession.mock.calls.map((c) => c[1])).toEqual(['s-old', 's-new']);
        expect(tally).toMatchObject({ abandoned: 2, abandonedDeleted: 1, abandonedLeft: 1, abandonedKept: 0 });
        expect(recordedLifecycles()).toEqual([{ runId: 'run-old', lifecycle: 'SESSION_DELETED', facts: { sessionId: 's-old', connectionId: 'conn-a' } }]);
        expect(metrics('abandoned')).toEqual([{ outcome: 'DONE' }, { outcome: 'SESSION_STILL_RUNNING' }]);
    });

    it('an abandoned session on a connection that keeps sessions is recorded KEPT with no provider call', async () => {
        world.reconnectTenants = [TENANT];
        world.connections = [conn('conn-a', { workspaceId: 'w', keepSessions: true })];
        world.steps = [session('run-1', 's1', 'conn-a', 'SESSION_CREATED', old)];
        const tally = await reconcileLostSessionDeletes({ now });
        expect(tally).toMatchObject({ abandoned: 1, abandonedKept: 1 });
        expect(mockClientFor).not.toHaveBeenCalled();
        expect(recordedLifecycles()[0].lifecycle).toBe('SESSION_KEPT');
    });

    it('a kept abandoned session whose step cannot be written is left LEDGER_WRITE_FAILED', async () => {
        world.reconnectTenants = [TENANT];
        world.connections = [conn('conn-a', { workspaceId: 'w', keepSessions: true })];
        world.steps = [session('run-1', 's1', 'conn-a', 'SESSION_CREATED', old)];
        mockRecordStep.mockImplementationOnce(async () => { throw 'nope'; });
        const tally = await reconcileLostSessionDeletes({ now });
        expect(tally).toMatchObject({ abandoned: 1, abandonedKept: 0, abandonedLeft: 1 });
        expect(metrics('abandoned')).toEqual([{ outcome: 'LEDGER_WRITE_FAILED' }]);
        expect(mockLogError).toHaveBeenCalledWith(
            'managed-agents: an abandoned session was settled, but its step could not be written',
            expect.objectContaining({ error: 'a non-Error value was thrown' }),
        );
    });

    it('a deleted abandoned session whose step cannot be written is left, not counted deleted', async () => {
        world.reconnectTenants = [TENANT];
        world.connections = [conn('conn-a')];
        world.steps = [session('run-1', 's1', 'conn-a', 'SESSION_CREATED', old)];
        mockRecordStep.mockImplementationOnce(async () => { throw new Error('locked'); });
        const tally = await reconcileLostSessionDeletes({ now });
        expect(tally).toMatchObject({ abandoned: 1, abandonedDeleted: 0, abandonedLeft: 1 });
    });

    it('abandoned sessions on a gone, unreadable or refused connection are left with that reason', async () => {
        world.reconnectTenants = [TENANT];
        world.connections = [conn('conn-b', {}, KEY), conn('conn-c')];
        world.steps = [
            session('run-1', 's1', 'conn-a', 'SESSION_CREATED', old),
            session('run-2', 's2', 'conn-b', 'SESSION_CREATED', old),
            session('run-3', 's3', 'conn-c', 'SESSION_CREATED', old),
        ];
        mockClientFor.mockImplementation(() => ({ ok: false, reason: 'SDK_AMBIENT_HEADERS_SET' }));
        const tally = await reconcileLostSessionDeletes({ now });
        expect(tally).toMatchObject({ abandoned: 3, abandonedLeft: 3 });
        expect(metrics('abandoned')).toEqual([
            { outcome: 'CONNECTION_GONE' }, { outcome: 'CONNECTION_UNREADABLE' }, { outcome: 'SDK_AMBIENT_HEADERS_SET' },
        ]);
    });

    it('an abandoned session on a client refused for another reason is left CONNECTION_UNREADABLE', async () => {
        world.reconnectTenants = [TENANT];
        world.connections = [conn('conn-a')];
        world.steps = [session('run-1', 's1', 'conn-a', 'SESSION_CREATED', old)];
        mockClientFor.mockImplementation(() => ({ ok: false, reason: 'OTHER' }));
        await reconcileLostSessionDeletes({ now });
        expect(metrics('abandoned')).toEqual([{ outcome: 'CONNECTION_UNREADABLE' }]);
    });

    it('a halting outcome stops the abandoned pass: the rest are left with it, unsent', async () => {
        world.reconnectTenants = [TENANT];
        world.connections = [conn('conn-a')];
        world.steps = [
            session('run-1', 's1', 'conn-a', 'SESSION_CREATED', older),
            session('run-2', 's2', 'conn-a', 'SESSION_CREATED', old),
        ];
        mockDeleteSession.mockImplementationOnce(async () => 'WORKSPACE_MISMATCH');
        const tally = await reconcileLostSessionDeletes({ now });
        expect(mockDeleteSession).toHaveBeenCalledTimes(1);
        expect(metrics('abandoned')).toEqual([{ outcome: 'WORKSPACE_MISMATCH' }, { outcome: 'WORKSPACE_MISMATCH' }]);
        expect(tally.abandonedLeft).toBe(2);
    });

    it('a run read by its own state (paused past the hold) is settled even when its step is older than the lookback', async () => {
        world.reconnectTenants = [TENANT];
        world.connections = [conn('conn-a')];
        world.longLivedRuns = ['run-paused'];
        world.steps = [session('run-paused', 's-paused', 'conn-a', 'SESSION_CREATED', new Date('2026-10-01T00:00:00Z'))];
        const tally = await reconcileLostSessionDeletes({ now });
        expect(tally.abandonedDeleted).toBe(1);
        expect(mockDeleteSession.mock.calls[0][1]).toBe('s-paused');
    });

    it('reads back sessions recorded DELETED: one still there is deleted, a 404 is fine, any other error is unverified', async () => {
        world.reconnectTenants = [TENANT];
        world.hostedTenants = [TENANT];
        world.connections = [conn('conn-a'), conn('conn-b', { workspaceId: 'w' }, null)];
        world.steps = [
            session('run-1', 's-lost', 'conn-a', 'SESSION_DELETED'),
            session('run-2', 's-gone', 'conn-a', 'SESSION_DELETED'),
            session('run-3', 's-odd', 'conn-a', 'SESSION_DELETED'),
            session('run-4', 's-stuck', 'conn-a', 'SESSION_DELETED'),
            session('run-5', 's-nokey', 'conn-b', 'SESSION_DELETED'),
        ];
        mockRetrieve.mockImplementation(async (id: string) => {
            if (id === 's-gone') throw { status: 404 };
            if (id === 's-odd') throw null;
            return { id };
        });
        mockDelete.mockImplementation(async (id: string) => {
            if (id === 's-stuck') throw new Error('500');
            return {};
        });
        const tally = await reconcileLostSessionDeletes({ now });
        expect(tally).toMatchObject({ checked: 4, lost: 2, deleted: 1, failed: 1 });
        expect(mockDelete.mock.calls.map((c) => c[0])).toEqual(['s-lost', 's-stuck']);
        expect(metrics('lostDelete')).toEqual([
            { outcome: 'deleted' }, { outcome: 'unverified' }, { outcome: 'delete_failed' },
        ]);
    });

    it('the read-back skips a connection whose client is refused', async () => {
        world.reconnectTenants = [TENANT];
        world.connections = [conn('conn-a')];
        world.steps = [session('run-1', 's1', 'conn-a', 'SESSION_DELETED')];
        mockClientFor.mockImplementation(() => ({ ok: false, reason: 'SDK_AMBIENT_HEADERS_SET' }));
        const tally = await reconcileLostSessionDeletes({ now });
        expect(tally.checked).toBe(0);
        expect(mockRetrieve).not.toHaveBeenCalled();
    });

    it('a tenant whose reconciliation throws is logged and the next tenant is still reconciled', async () => {
        world.reconnectTenants = ['tenant-0', TENANT];
        world.connections = [conn('conn-a')];
        world.steps = [session('run-1', 's1', 'conn-a', 'SESSION_DELETE_FAILED')];
        mockDb.workflowStep.findMany.mockImplementationOnce(async () => { throw 'bad'; });
        const tally = await reconcileLostSessionDeletes({ now, deadlineMs: 5_000 });
        expect(mockLogError).toHaveBeenCalledWith(
            'managed-agents: the lost-delete reconciliation failed for a tenant',
            { component: 'managed-agents-cleanup', tenantId: 'tenant-0', error: 'a non-Error value was thrown' },
        );
        expect(tally.retriedDeleted).toBe(1);
    });

    it('an Error thrown for a tenant is logged with its message', async () => {
        world.reconnectTenants = [TENANT];
        mockDb.workflowStep.findMany.mockImplementationOnce(async () => { throw new Error('read failed'); });
        await reconcileLostSessionDeletes({ now });
        expect(mockLogError).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ error: 'read failed' }));
    });
});

// ─── An operator's Abort ────────────────────────────────────────────────────

describe('settleAbortedRunSessions', () => {
    it('a run with no open session sends nothing and reads no connection', async () => {
        world.steps = [session('run-1', 's1', 'conn-a', 'SESSION_CREATED'), session('run-1', 's1', 'conn-a', 'SESSION_DELETED')];
        expect(await settleAbortedRunSessions(TENANT, 'run-1')).toEqual({ settled: 0, failed: 0 });
        expect(mockDb.integrationConnection.findMany).not.toHaveBeenCalled();
    });

    it('records KEPT on a connection that keeps sessions', async () => {
        world.connections = [conn('conn-a', { workspaceId: 'w', keepSessions: true })];
        world.steps = [session('run-1', 's1', 'conn-a', 'SESSION_CREATED')];
        expect(await settleAbortedRunSessions(TENANT, 'run-1')).toEqual({ settled: 1, failed: 0 });
        expect(recordedLifecycles()).toEqual([{ runId: 'run-1', lifecycle: 'SESSION_KEPT', facts: { sessionId: 's1', connectionId: 'conn-a', settledBy: 'OPERATOR_ABORT' } }]);
        expect(mockClientFor).not.toHaveBeenCalled();
    });

    it.each(['DONE', 'ALREADY_GONE'])('a delete answering %s is recorded DELETED', async (outcome) => {
        world.connections = [conn('conn-a')];
        world.steps = [session('run-1', 's1', 'conn-a', 'SESSION_CREATED')];
        mockDeleteSession.mockImplementationOnce(async () => outcome);
        expect(await settleAbortedRunSessions(TENANT, 'run-1', { deadlineMs: 5_000 })).toEqual({ settled: 1, failed: 0 });
        expect(recordedLifecycles()[0].lifecycle).toBe('SESSION_DELETED');
    });

    it('a delete that does not finish is recorded DELETE_FAILED with its outcome, for the reconciliation', async () => {
        world.connections = [conn('conn-a')];
        world.steps = [session('run-1', 's1', 'conn-a', 'SESSION_CREATED')];
        mockDeleteSession.mockImplementationOnce(async () => 'SESSION_STILL_RUNNING');
        expect(await settleAbortedRunSessions(TENANT, 'run-1')).toEqual({ settled: 0, failed: 1 });
        expect(recordedLifecycles()[0]).toEqual({
            runId: 'run-1', lifecycle: 'SESSION_DELETE_FAILED',
            facts: { sessionId: 's1', connectionId: 'conn-a', settledBy: 'OPERATOR_ABORT', outcome: 'SESSION_STILL_RUNNING' },
        });
    });

    it.each([
        ['the connection is gone', [] as ConnRow[], { ok: true } as const, 'CONNECTION_GONE'],
        ['the key cannot be read', [conn('conn-a', { workspaceId: 'w' }, null)], { ok: true } as const, 'CONNECTION_UNREADABLE'],
        ['ambient headers are set', [conn('conn-a')], { ok: false, reason: 'SDK_AMBIENT_HEADERS_SET' } as const, 'SDK_AMBIENT_HEADERS_SET'],
        ['the client is refused otherwise', [conn('conn-a')], { ok: false, reason: 'OTHER' } as const, 'CONNECTION_UNREADABLE'],
    ])('when %s the session is recorded DELETE_FAILED %s', async (_label, connections, choice, outcome) => {
        world.connections = connections;
        world.steps = [session('run-1', 's1', 'conn-a', 'SESSION_CREATED')];
        mockClientFor.mockImplementation(() => (choice.ok ? { ok: true, client: mockClient } : { ok: false, reason: choice.reason }));
        expect(await settleAbortedRunSessions(TENANT, 'run-1')).toEqual({ settled: 0, failed: 1 });
        expect(recordedLifecycles()[0].facts.outcome).toBe(outcome);
        expect(mockDeleteSession).not.toHaveBeenCalled();
    });

    it('Inflect\'s own workspace, not active, names why it cannot be opened', async () => {
        world.provisions = [{ connectionId: 'inflect-hosted', anthropicAgentId: 'a' }];
        world.steps = [session('run-1', 's1', 'inflect-hosted', 'SESSION_CREATED')];
        await settleAbortedRunSessions(TENANT, 'run-1');
        expect(recordedLifecycles()[0].facts.outcome).toBe('HOSTED_NOT_ACTIVE');
    });

    it('Inflect\'s own workspace, active, is deleted through a client of the HOSTED kind', async () => {
        mockHosted.mockImplementation(() => ({ ok: true, workspaceId: 'wrkspc_inflect', apiKey: 'sk-hosted' })); // pragma: allowlist secret -- a placeholder
        world.provisions = [{ connectionId: 'inflect-hosted', anthropicAgentId: 'a' }];
        world.steps = [session('run-1', 's1', 'inflect-hosted', 'SESSION_CREATED')];
        expect(await settleAbortedRunSessions(TENANT, 'run-1')).toEqual({ settled: 1, failed: 0 });
        expect(mockClientFor).toHaveBeenCalledWith({ apiKey: 'sk-hosted', workspaceId: 'wrkspc_inflect', workspaceKind: 'HOSTED' });
    });

    it('a failure is logged and the tally so far returned', async () => {
        world.connections = [conn('conn-a')];
        world.steps = [session('run-1', 's1', 'conn-a', 'SESSION_CREATED')];
        mockRecordStep.mockImplementationOnce(async () => { throw new Error('ledger locked'); });
        expect(await settleAbortedRunSessions(TENANT, 'run-1')).toEqual({ settled: 0, failed: 0 });
        expect(mockLogError).toHaveBeenCalledWith('managed-agents: an aborted run\'s session could not be settled', expect.objectContaining({ runId: 'run-1', error: 'ledger locked' }));
    });

    it('a non-Error thrown is reported as such', async () => {
        world.throwOnStepRead = false;
        mockDb.workflowStep.findMany.mockImplementationOnce(async () => { throw undefined; });
        await settleAbortedRunSessions(TENANT, 'run-1');
        expect(mockLogError).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ error: 'a non-Error value was thrown' }));
    });
});
