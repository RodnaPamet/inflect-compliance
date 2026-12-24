/**
 * Recall (agent memory, Step 5): `recallAgentMemories` and the run-bound
 * `recall_memory` binding, against a fake transaction and the stub embedder.
 *
 * What is proved here: only the agent's own run recalls, holding
 * `agent_memory.recall`; the agent comes from the context and the version's
 * kinds narrow the read; the workspace's switch is asked at every call; the
 * run's limit (10 a call, 50 distinct a run) counts only what the guard let
 * through and is seeded from the run's ledger; a call's ledger output carries
 * ids, never text. The database's own isolation is proved over a real
 * database in `tests/integration/agent-memory-isolation.test.ts`.
 */
import { makeRequestContext } from '../helpers/make-context';
import type { RequestContext } from '@/app-layer/types';
import { AppError } from '@/lib/errors/types';
import { StubEmbeddingProvider, stubVector, type EmbeddingProvider } from '@/lib/ai/embeddings';
import { encodeMemoryEmbedding } from '@/lib/agentic/memory/similarity';

const mockDb = {
    tenantSecuritySettings: { findUnique: jest.fn() },
    registeredAgent: { findFirst: jest.fn() },
    agentMemory: { findMany: jest.fn() },
    workflowStep: { findMany: jest.fn() },
};

jest.mock('@/lib/db-context', () => ({
    runInTenantContext: (_ctx: unknown, fn: (db: unknown) => unknown) => fn(mockDb),
}));

const mockOversight = jest.fn();
jest.mock('@/app-layer/usecases/agent-oversight-settings', () => ({
    readAgentOversightSettings: (...args: unknown[]) => mockOversight(...args),
}));

const mockRecallMetric = jest.fn();
jest.mock('@/lib/observability/integration-metrics', () => ({
    ...jest.requireActual('@/lib/observability/integration-metrics'),
    recordAgentMemoryRecall: (...args: unknown[]) => mockRecallMetric(...args),
}));

import { recallAgentMemories } from '@/app-layer/usecases/agent-memory';
import { memoryRecallForRun, openMemoryRecall } from '@/lib/agentic/memory/recall-tool';
import { RECALL_PER_CALL_MAX, RECALL_PER_RUN_MAX, recallMemoryArgsSchema } from '@/lib/agentic/memory/recall-tool-shape';
import type { ProfileMemory } from '@/lib/agentic/memory/profile-memory';
import type { ProfileRunSpec } from '@/lib/agentic/workflow-types';

const NOW = new Date('2026-12-21T12:00:00.000Z');
const AGENT = 'agent-1';
const DIMS = 64;
const REVISION = `stub-feature-hash@1@${DIMS}`;

const stub = new StubEmbeddingProvider(DIMS);
const provider: EmbeddingProvider = {
    providerId: stub.providerId,
    specifier: stub.specifier,
    model: stub.model,
    dimensions: DIMS,
    embed: jest.fn((texts: readonly string[], opts: { inputType: 'query' | 'passage' }) => stub.embed(texts, opts)),
};
const embedder = jest.fn(() => ({ ok: true as const, provider }));

const RECALL_MEMORY: ProfileMemory = { mode: 'RECALL', retentionDays: null, categories: ['FACT', 'PREFERENCE'] };

function runCtx(overrides: Partial<RequestContext> = {}): RequestContext {
    return makeRequestContext('EDITOR', { agentId: AGENT, ...overrides });
}

function row(id: string, text: string, extra: Record<string, unknown> = {}) {
    return {
        id,
        memoryText: text,
        memoryEmbedding: encodeMemoryEmbedding(stubVector(text, DIMS)),
        embeddingRevision: REVISION,
        embeddingDims: DIMS,
        category: 'FACT',
        provenance: 'RUN',
        policyCardVersion: 1,
        sourceRunId: 'run-0',
        createdAt: new Date('2026-12-10T09:00:00.000Z'),
        expiresAt: new Date('2027-03-10T09:00:00.000Z'),
        ...extra,
    };
}

async function refusal(p: Promise<unknown>): Promise<{ status: number; reason: unknown }> {
    try {
        await p;
    } catch (err) {
        if (err instanceof AppError) {
            return { status: err.status, reason: (err.details as { reason?: unknown } | undefined)?.reason };
        }
        throw err;
    }
    throw new Error('expected a refusal');
}

beforeEach(() => {
    jest.clearAllMocks();
    mockDb.tenantSecuritySettings.findUnique.mockResolvedValue({ aiResidency: 'EXTERNAL' });
    mockDb.registeredAgent.findFirst.mockResolvedValue({ id: AGENT, name: 'Evidence helper', status: 'ACTIVE' });
    mockDb.agentMemory.findMany.mockResolvedValue([
        row('m-invoice', 'The customer pays invoices by bank transfer within thirty days'),
        row('m-audit', 'The auditor wants evidence uploaded as PDF files'),
        row('m-holiday', 'The office is closed on public holidays'),
    ]);
    mockDb.workflowStep.findMany.mockResolvedValue([]);
    mockOversight.mockResolvedValue({ agentMemoryEnabled: true });
});

describe('recallAgentMemories', () => {
    it('ranks the agent’s own memories by the query, most relevant first, and reads only the asked kinds', async () => {
        const out = await recallAgentMemories(
            runCtx(),
            { query: 'evidence uploaded as PDF files for the auditor', limit: 2, categories: ['FACT'] },
            { now: NOW, embedder },
        );
        expect(out.memories.map((m) => m.id)).toEqual(['m-audit', expect.any(String)]);
        expect(out.memories[0].text).toBe('The auditor wants evidence uploaded as PDF files');
        expect(out.considered).toBe(3);
        const where = mockDb.agentMemory.findMany.mock.calls[0][0].where;
        // The agent is the context's, never an argument, and only live rows of the asked kinds.
        expect(where).toMatchObject({ agentId: AGENT, supersededAt: null, category: { in: ['FACT'] } });
        expect(provider.embed).toHaveBeenCalledWith([expect.any(String)], { inputType: 'query' });
    });

    it('refuses a context that is not an agent’s run', async () => {
        await expect(
            refusal(recallAgentMemories(makeRequestContext('EDITOR'), { query: 'x', limit: 3, categories: ['FACT'] }, { embedder })),
        ).resolves.toEqual({ status: 403, reason: 'NOT_AN_AGENT_RUN' });
    });

    it('refuses a run acting for somebody without agent_memory.recall', async () => {
        const ctx = runCtx();
        const appPermissions = { ...ctx.appPermissions, agent_memory: { recall: false, view: false, manage: false } };
        await expect(
            refusal(recallAgentMemories({ ...ctx, appPermissions } as RequestContext, { query: 'x', limit: 3, categories: ['FACT'] }, { embedder })),
        ).resolves.toEqual({ status: 403, reason: 'NOT_MEMORY_RECALLER' });
        expect(mockDb.agentMemory.findMany).not.toHaveBeenCalled();
    });

    it('refuses an empty query and a limit outside 1..10', async () => {
        await expect(refusal(recallAgentMemories(runCtx(), { query: '  ', limit: 3, categories: ['FACT'] }, { embedder }))).resolves.toEqual({
            status: 400,
            reason: 'RECALL_QUERY_EMPTY',
        });
        await expect(recallAgentMemories(runCtx(), { query: 'x', limit: 11, categories: ['FACT'] }, { embedder })).rejects.toThrow(
            'between 1 and 10',
        );
    });

    it('refuses an agent that is not active, before anything is embedded', async () => {
        mockDb.registeredAgent.findFirst.mockResolvedValue({ id: AGENT, name: 'x', status: 'SUSPENDED' });
        await expect(refusal(recallAgentMemories(runCtx(), { query: 'x', limit: 3, categories: ['FACT'] }, { embedder }))).resolves.toEqual({
            status: 409,
            reason: 'AGENT_NOT_ACTIVE',
        });
        expect(provider.embed).not.toHaveBeenCalled();
    });

    it('recalls nothing when the route refuses, by name', async () => {
        const refusing = jest.fn(() => ({ ok: false as const, reason: 'LOCAL_ONLY_NO_LOCAL_ROUTE' as never }));
        await expect(
            refusal(recallAgentMemories(runCtx(), { query: 'x', limit: 3, categories: ['FACT'] }, { embedder: refusing as never })),
        ).resolves.toEqual({ status: 409, reason: 'MEMORY_EMBEDDING_UNAVAILABLE' });
    });

    it('asks nothing of the store or the embedder for no kinds, and embeds nothing for no memories', async () => {
        const none = await recallAgentMemories(runCtx(), { query: 'x', limit: 3, categories: [] }, { embedder });
        expect(none.memories).toEqual([]);
        expect(mockDb.agentMemory.findMany).not.toHaveBeenCalled();
        mockDb.agentMemory.findMany.mockResolvedValue([]);
        const empty = await recallAgentMemories(runCtx(), { query: 'x', limit: 3, categories: ['FACT'] }, { embedder });
        expect(empty.memories).toEqual([]);
        expect(provider.embed).not.toHaveBeenCalled();
    });

    it('scores only memories of the query’s revision, and counts the rest', async () => {
        mockDb.agentMemory.findMany.mockResolvedValue([
            row('m-old', 'The auditor wants evidence uploaded as PDF files', { embeddingRevision: 'other-model@384' }),
            row('m-new', 'The auditor wants evidence uploaded as PDF files'),
        ]);
        const out = await recallAgentMemories(runCtx(), { query: 'auditor evidence', limit: 5, categories: ['FACT'] }, { embedder });
        expect(out.memories.map((m) => m.id)).toEqual(['m-new']);
        expect(out.otherRevision).toBe(1);
    });
});

describe('the recall_memory binding', () => {
    const scope = (id: string) => ({ toolCallId: id, stepSeq: 1, toolName: 'recall_memory' });

    /** One call as the funnel makes it: in its scope, through the guard (here, a pass-through). */
    async function call(binding: ReturnType<typeof openMemoryRecall>, id: string, args: Record<string, unknown>) {
        const parsed = recallMemoryArgsSchema.parse(args);
        return binding.aroundCall(scope(id), async () => JSON.stringify(await binding.tool.run(runCtx(), parsed)));
    }

    it('answers with the memories as data, and records their ids, never their text, for the ledger', async () => {
        const binding = openMemoryRecall({ ctx: runCtx(), runId: 'run-1', memory: RECALL_MEMORY, workspaceEnabled: true, embedder });
        const text = await call(binding, 'call-1', { query: 'auditor evidence PDF', limit: 2 });
        const answer = JSON.parse(text);
        expect(answer.memories).toHaveLength(2);
        expect(answer.memories[0]).toEqual(
            expect.objectContaining({ memoryId: 'm-audit', kind: 'FACT', rememberedOn: '2026-12-10', text: expect.any(String) }),
        );
        const recorded = binding.takeRecalled('call-1');
        expect(recorded).toEqual({ recalledMemoryIds: answer.memories.map((m: { memoryId: string }) => m.memoryId) });
        expect(JSON.stringify(recorded)).not.toContain('auditor');
        // Taken once.
        expect(binding.takeRecalled('call-1')).toBeUndefined();
        // The texts stay in memory for remember, which does not write them back.
        expect([...binding.recalledTexts()].sort()).toEqual(answer.memories.map((m: { text: string }) => m.text).sort());
        // The version's kinds narrow the read.
        expect(mockDb.agentMemory.findMany.mock.calls[0][0].where.category).toEqual({ in: ['FACT', 'PREFERENCE'] });
    });

    it('asks the workspace’s switch at every call: off, it refuses by name and reads nothing', async () => {
        const binding = openMemoryRecall({ ctx: runCtx(), runId: 'run-1', memory: RECALL_MEMORY, workspaceEnabled: true, embedder });
        mockOversight.mockResolvedValue({ agentMemoryEnabled: false });
        await expect(refusal(call(binding, 'call-1', { query: 'x' }))).resolves.toEqual({ status: 403, reason: 'MEMORY_OFF' });
        expect(mockDb.agentMemory.findMany).not.toHaveBeenCalled();
        expect(binding.takeRecalled('call-1')).toBeUndefined();
        expect(mockRecallMetric).toHaveBeenCalledWith({ outcome: 'refused', reason: 'MEMORY_OFF' });
    });

    it('a call the guard refuses counts nothing against the run', async () => {
        // Room for two more, and a refused call that found two.
        const earlier = Array.from({ length: RECALL_PER_RUN_MAX - 2 }, (_, i) => `old-${i}`);
        mockDb.workflowStep.findMany.mockResolvedValue([{ outputJson: JSON.stringify({ recalledMemoryIds: earlier }) }]);
        mockDb.agentMemory.findMany.mockResolvedValueOnce([
            row('refused-1', 'The auditor wants evidence uploaded as PDF files'),
            row('refused-2', 'The auditor reads evidence on Mondays'),
        ]);
        const binding = openMemoryRecall({ ctx: runCtx(), runId: 'run-1', memory: RECALL_MEMORY, workspaceEnabled: true, embedder });
        let found: string[] = [];
        await expect(
            binding.aroundCall(scope('call-1'), async () => {
                const answer = await binding.tool.run(runCtx(), recallMemoryArgsSchema.parse({ query: 'auditor evidence', limit: 2 }));
                found = (answer as { memories: { memoryId: string }[] }).memories.map((m) => m.memoryId);
                throw new Error('flagged by the guard');
            }),
        ).rejects.toThrow('flagged');
        expect([...found].sort()).toEqual(['refused-1', 'refused-2']);
        expect(binding.takeRecalled('call-1')).toBeUndefined();
        expect(binding.recalledTexts()).toEqual([]);

        // The room is still there for two OTHER memories: an id counted already would be let through anyway.
        mockDb.agentMemory.findMany.mockResolvedValueOnce([
            row('new-1', 'The auditor wants evidence uploaded as PDF files'),
            row('new-2', 'The auditor reads evidence on Mondays'),
        ]);
        const next = JSON.parse(await call(binding, 'call-2', { query: 'auditor evidence', limit: 2 }));
        expect(next.memories.map((m: { memoryId: string }) => m.memoryId).sort()).toEqual(['new-1', 'new-2']);
        expect(next.runLimitReached).toBeUndefined();
    });

    it('limits a call to 10 and defaults it to 5', () => {
        expect(recallMemoryArgsSchema.parse({ query: 'x' }).limit).toBe(5);
        expect(recallMemoryArgsSchema.safeParse({ query: 'x', limit: RECALL_PER_CALL_MAX + 1 }).success).toBe(false);
        expect(recallMemoryArgsSchema.safeParse({ query: 'x', agentId: 'agent-2' }).success).toBe(false);
    });

    it('gives a run at most 50 distinct memories, counting the ledger’s earlier calls, and then refuses', async () => {
        // 48 ids the run was already given, in earlier segments.
        const earlier = Array.from({ length: 48 }, (_, i) => `old-${i}`);
        mockDb.workflowStep.findMany.mockResolvedValue([
            { outputJson: JSON.stringify({ recalledMemoryIds: earlier.slice(0, 30) }) },
            { outputJson: JSON.stringify({ recalledMemoryIds: earlier.slice(30) }) },
        ]);
        const binding = openMemoryRecall({ ctx: runCtx(), runId: 'run-1', memory: RECALL_MEMORY, workspaceEnabled: true, embedder });
        const answer = JSON.parse(await call(binding, 'call-1', { query: 'auditor evidence', limit: 3 }));
        // Room for two more: the third is left out, and the answer says so.
        expect(answer.memories).toHaveLength(2);
        expect(answer.runLimitReached).toContain(`${RECALL_PER_RUN_MAX}`);
        expect(mockDb.workflowStep.findMany.mock.calls[0][0].where).toMatchObject({
            runId: 'run-1',
            toolCalled: 'recall_memory',
            status: 'DONE',
        });
        await expect(refusal(call(binding, 'call-2', { query: 'x' }))).resolves.toEqual({ status: 409, reason: 'RUN_CAP_REACHED' });
    });

    it('counts a memory given again once', async () => {
        const binding = openMemoryRecall({ ctx: runCtx(), runId: 'run-1', memory: RECALL_MEMORY, workspaceEnabled: true, embedder });
        await call(binding, 'call-1', { query: 'auditor evidence', limit: 3 });
        const again = JSON.parse(await call(binding, 'call-2', { query: 'auditor evidence', limit: 3 }));
        expect(again.memories).toHaveLength(3);
        expect(again.runLimitReached).toBeUndefined();
        // The ledger is read once per segment.
        expect(mockDb.workflowStep.findMany).toHaveBeenCalledTimes(1);
    });

    it('declares agent_memory.recall and the agent_memory:read scope, and takes no agent', () => {
        const binding = openMemoryRecall({ ctx: runCtx(), runId: 'run-1', memory: RECALL_MEMORY, workspaceEnabled: true, embedder });
        expect(binding.tool.name).toBe('recall_memory');
        expect(binding.tool.authorize).toMatchObject({ keys: ['agent_memory.recall'], basis: 'effective' });
        expect(binding.tool.resourceScope).toEqual({ resource: 'agent_memory', action: 'read' });
        expect(Object.keys((binding.tool.inputSchema as { properties: object }).properties).sort()).toEqual(['limit', 'query']);
        expect(binding.withheld).toBeUndefined();
    });
});

describe('memoryRecallForRun: which runs are given the binding', () => {
    const profile = (over: Partial<ProfileRunSpec> = {}): ProfileRunSpec =>
        ({ toolNames: ['list_risks', 'recall_memory'], memory: RECALL_MEMORY, ...over }) as ProfileRunSpec;

    it('a version that recalls and names the tool, workspace on: bound and offered', async () => {
        const out = await memoryRecallForRun(runCtx(), 'run-1', profile(), 'tool-runner');
        expect(out?.offered).toBe(true);
        expect(out?.binding.withheld).toBeUndefined();
        const ma = await memoryRecallForRun(runCtx(), 'run-1', profile(), 'managed-agents');
        expect(ma?.offered).toBe(true);
    });

    it('workspace off: bound but withheld, so the run records MEMORY_OFF', async () => {
        mockOversight.mockResolvedValue({ agentMemoryEnabled: false });
        const out = await memoryRecallForRun(runCtx(), 'run-1', profile(), 'tool-runner');
        expect(out?.offered).toBe(false);
        expect(out?.binding.withheld).toBe('MEMORY_OFF');
    });

    it('no profile, memory off, the tool not named, or an engine that does not bind it: nothing', async () => {
        expect(await memoryRecallForRun(runCtx(), 'run-1', undefined, 'tool-runner')).toBeNull();
        expect(await memoryRecallForRun(runCtx(), 'run-1', profile({ memory: undefined }), 'tool-runner')).toBeNull();
        expect(await memoryRecallForRun(runCtx(), 'run-1', profile({ toolNames: ['list_risks'] }), 'tool-runner')).toBeNull();
        expect(await memoryRecallForRun(runCtx(), 'run-1', profile(), 'flue')).toBeNull();
        expect(await memoryRecallForRun(runCtx(), 'run-1', profile(), 'static')).toBeNull();
    });
});
