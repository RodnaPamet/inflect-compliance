/**
 * Agent memory usecases (agent memory, Step 1) against a fake transaction:
 * who may use each verb, what the write path decides before it writes, and
 * what reaches the audit row. The database's own rules (RLS, the triggers, the
 * partial unique index) are proved over a real database in
 * `tests/integration/agent-memory-isolation.test.ts`.
 */
import { makeRequestContext } from '../helpers/make-context';
import type { RequestContext } from '@/app-layer/types';
import { AppError } from '@/lib/errors/types';
import { StubEmbeddingProvider, stubVector, type EmbeddingProvider } from '@/lib/ai/embeddings';

const mockDb = {
    tenantSecuritySettings: { findUnique: jest.fn() },
    registeredAgent: { findFirst: jest.fn() },
    agentMemory: {
        findFirst: jest.fn(),
        findMany: jest.fn(),
        count: jest.fn(),
        create: jest.fn(),
        updateMany: jest.fn(),
        deleteMany: jest.fn(),
    },
    $executeRawUnsafe: jest.fn(),
    $queryRaw: jest.fn(),
};

jest.mock('@/lib/db-context', () => ({
    runInTenantContext: (_ctx: unknown, fn: (db: unknown) => unknown) => fn(mockDb),
}));

const mockLogEvent = jest.fn();
jest.mock('@/app-layer/events/audit', () => ({
    logEvent: (...args: unknown[]) => mockLogEvent(...args),
}));

import {
    AGENT_MEMORY_MAX_LIVE,
    agentMemoryDigest,
    deleteAgentMemory,
    listAgentMemories,
    normaliseMemoryText,
    wipeAgentMemories,
    writeExtractedMemories,
    type WriteExtractedMemoriesInput,
} from '@/app-layer/usecases/agent-memory';

const NOW = new Date('2026-12-20T12:00:00.000Z');
const LATER = new Date('2027-01-20T12:00:00.000Z');
const EARLIER = new Date('2026-12-01T12:00:00.000Z');
const AGENT = 'agent-1';

function runCtx(overrides: Partial<RequestContext> = {}): RequestContext {
    return makeRequestContext('ADMIN', { agentId: AGENT, actorType: 'JOB', ...overrides });
}

function input(items: WriteExtractedMemoriesInput['items'], extra: Partial<WriteExtractedMemoriesInput> = {}): WriteExtractedMemoriesInput {
    return {
        agentId: AGENT,
        sourceRunId: 'run-1',
        policyCardVersion: 3,
        retentionDays: 30,
        items,
        ...extra,
    };
}

const item = (text: string, extra: Record<string, unknown> = {}) => ({
    text,
    category: 'FACT' as const,
    guardVerdict: 'CLEAN' as const,
    ...extra,
});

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

// The write embeds its own texts (Step 3); the stub stands in for the route.
const DIMS = 64;
const stub = new StubEmbeddingProvider(DIMS);
const stubEmbed = jest.fn((texts: readonly string[], opts: { inputType: 'query' | 'passage' }) => stub.embed(texts, opts));
const provider: EmbeddingProvider = {
    providerId: stub.providerId,
    specifier: stub.specifier,
    model: stub.model,
    dimensions: DIMS,
    embed: stubEmbed,
};
const embedder = jest.fn(() => ({ ok: true as const, provider }));
const OPTS = { now: NOW, embedder };
/** The revision the stub's vectors carry. */
const REV = `stub-feature-hash@1@${DIMS}`;

let created = 0;
beforeEach(() => {
    jest.clearAllMocks();
    created = 0;
    mockDb.tenantSecuritySettings.findUnique.mockResolvedValue({ aiResidency: 'EXTERNAL' });
    mockDb.registeredAgent.findFirst.mockResolvedValue({ id: AGENT, name: 'Evidence helper', status: 'ACTIVE' });
    mockDb.$executeRawUnsafe.mockResolvedValue(1);
    mockDb.$queryRaw.mockResolvedValue([]);
    mockDb.agentMemory.findFirst.mockResolvedValue(null);
    mockDb.agentMemory.findMany.mockResolvedValue([]);
    mockDb.agentMemory.count.mockResolvedValue(0);
    mockDb.agentMemory.updateMany.mockImplementation(async (args: { where: { id: { in: string[] } } }) => ({
        count: args.where.id.in.length,
    }));
    mockDb.agentMemory.create.mockImplementation(async () => ({ id: `mem-${++created}` }));
    mockDb.agentMemory.deleteMany.mockResolvedValue({ count: 1 });
});

describe('who may write a memory', () => {
    it('the agent’s own run writes, and the row names the agent and the card version', async () => {
        const res = await writeExtractedMemories(runCtx(), input([item('Evidence goes to the GRC folder.')]), OPTS);
        expect(res).toMatchObject({ written: 1, duplicates: 0 });
        const data = mockDb.agentMemory.create.mock.calls[0][0].data;
        expect(data).toMatchObject({
            tenantId: 'tenant-1',
            agentId: AGENT,
            policyCardVersion: 3,
            sourceRunId: 'run-1',
            category: 'FACT',
            guardVerdict: 'CLEAN',
            guardRuleIds: [],
            embeddingDims: DIMS,
            embeddingRevision: `stub-feature-hash@1@${DIMS}`,
            memoryEmbedding: JSON.stringify(stubVector('Evidence goes to the GRC folder.', DIMS)),
        });
        expect(data.expiresAt).toEqual(new Date(NOW.getTime() + 30 * 24 * 60 * 60 * 1000));
    });

    it('a person, another agent’s run and a context with no agent are refused, and nothing is written', async () => {
        for (const ctx of [
            makeRequestContext('OWNER'),
            runCtx({ agentId: 'agent-2' }),
            makeRequestContext('ADMIN', { actorType: 'JOB' }),
        ]) {
            expect(await refusal(writeExtractedMemories(ctx, input([item('x fact')]), OPTS))).toEqual({
                status: 403,
                reason: 'NOT_THE_AGENTS_OWN_RUN',
            });
        }
        expect(mockDb.agentMemory.create).not.toHaveBeenCalled();
    });

    it('an agent that is not ACTIVE writes nothing', async () => {
        mockDb.registeredAgent.findFirst.mockResolvedValue({ id: AGENT, name: 'A', status: 'SUSPENDED' });
        expect(await refusal(writeExtractedMemories(runCtx(), input([item('a fact')]), OPTS))).toEqual({
            status: 409,
            reason: 'AGENT_NOT_ACTIVE',
        });
        expect(mockDb.agentMemory.create).not.toHaveBeenCalled();
    });

    it('a strict schema: an unknown member, a personal category or any verdict but CLEAN is a 400', async () => {
        for (const bad of [
            input([item('a fact', { extra: 1 })]),
            input([item('a fact', { category: 'HEALTH' })]),
            input([item('a fact', { guardVerdict: 'FLAGGED' })]),
            input([item('a fact', { guardVerdict: 'REDACTED' })]),
            input([item('a fact', { guardRuleIds: ['pii.email'] })]),
            // The caller hands text only: a vector or a revision of its own is refused.
            input([item('a fact', { embedding: [1, 2, 3] })]),
            { ...input([item('a fact')]), embeddingRevision: 'mine@3' } as WriteExtractedMemoriesInput,
            { ...input([item('a fact')]), tenantId: 'other' } as WriteExtractedMemoriesInput,
            input([item('a fact')], { retentionDays: 366 }),
            input(Array.from({ length: 51 }, (_, i) => item(`fact ${i}`))),
        ]) {
            expect((await refusal(writeExtractedMemories(runCtx(), bad, OPTS))).status).toBe(400);
        }
        expect(mockDb.agentMemory.create).not.toHaveBeenCalled();
    });
});

describe('what the write decides before it writes', () => {
    it('sanitises the text, and a text that sanitises to nothing is refused by name', async () => {
        await writeExtractedMemories(runCtx(), input([item('<b>Use</b> the <script>x()</script>shared drive')]), OPTS);
        const stored: string = mockDb.agentMemory.create.mock.calls[0][0].data.memoryText;
        expect(stored).not.toContain('<');
        expect(stored).not.toContain('>');
        expect(stored).toContain('shared drive');
        expect(await refusal(writeExtractedMemories(runCtx(), input([item('<script></script>')]), OPTS))).toEqual({
            status: 400,
            reason: 'MEMORY_TEXT_EMPTY',
        });
    });

    it('a fact the agent already holds live is a DUPLICATE and writes nothing', async () => {
        const digest = agentMemoryDigest('tenant-1', 'Evidence goes to the GRC folder.');
        mockDb.agentMemory.findMany.mockResolvedValueOnce([{ id: 'held', textDigest: digest, embeddingRevision: REV, expiresAt: LATER }]);
        const res = await writeExtractedMemories(runCtx(), input([item('evidence  goes to the GRC FOLDER.')]), OPTS);
        expect(res.results).toEqual([{ outcome: 'DUPLICATE', memoryId: 'held' }]);
        expect(mockDb.agentMemory.create).not.toHaveBeenCalled();
        expect(mockDb.agentMemory.updateMany).not.toHaveBeenCalled();
    });

    it('a repeated fact never retires the memory it names', async () => {
        const digest = agentMemoryDigest('tenant-1', 'same fact');
        mockDb.agentMemory.findMany.mockResolvedValueOnce([{ id: 'held', textDigest: digest, embeddingRevision: REV, expiresAt: LATER }]);
        const res = await writeExtractedMemories(runCtx(), input([item('same fact', { supersedesId: 'other' })]), OPTS);
        expect(res.results).toEqual([{ outcome: 'DUPLICATE', memoryId: 'held' }]);
        expect(mockDb.agentMemory.updateMany).not.toHaveBeenCalled();
    });

    it('the same fact twice in one write is one row', async () => {
        const res = await writeExtractedMemories(runCtx(), input([item('One fact'), item('one   FACT')]), OPTS);
        expect(res.results).toEqual([
            { outcome: 'WRITTEN', memoryId: 'mem-1', supersededId: null },
            { outcome: 'DUPLICATE', memoryId: 'mem-1' },
        ]);
        expect(mockDb.agentMemory.create).toHaveBeenCalledTimes(1);
    });

    it('an expired row with the same fact is superseded first, so the fact is learned again', async () => {
        const digest = agentMemoryDigest('tenant-1', 'old fact');
        mockDb.agentMemory.findMany.mockResolvedValueOnce([{ id: 'stale', textDigest: digest, embeddingRevision: REV, expiresAt: EARLIER }]);
        const res = await writeExtractedMemories(runCtx(), input([item('old fact')]), OPTS);
        expect(res.results).toEqual([{ outcome: 'WRITTEN', memoryId: 'mem-1', supersededId: 'stale' }]);
        const stamp = mockDb.agentMemory.updateMany.mock.calls[0][0];
        expect(stamp.where).toMatchObject({ tenantId: 'tenant-1', agentId: AGENT, supersededAt: null, id: { in: ['stale'] } });
        expect(stamp.data).toEqual({ supersededAt: NOW });
        // The stamp comes before the insert, or the partial unique index refuses it.
        expect(mockDb.agentMemory.updateMany.mock.invocationCallOrder[0]).toBeLessThan(
            mockDb.agentMemory.create.mock.invocationCallOrder[0],
        );
    });

    it('a fact whose memory to replace is gone is a plain addition, and the other facts are kept', async () => {
        mockDb.agentMemory.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([]);
        const res = await writeExtractedMemories(
            runCtx(),
            input([item('new fact', { supersedesId: 'gone' }), item('another fact')]),
            OPTS,
        );
        expect(res.results).toEqual([
            { outcome: 'WRITTEN', memoryId: 'mem-1', supersededId: null },
            { outcome: 'WRITTEN', memoryId: 'mem-2', supersededId: null },
        ]);
        // Asked for as a CURRENT memory of this agent, and nothing is stamped.
        expect(mockDb.agentMemory.findMany.mock.calls[1][0].where).toEqual({
            tenantId: 'tenant-1',
            agentId: AGENT,
            supersededAt: null,
            // Never a fact a person added (D-MEM-12).
            addedByUserId: null,
            id: { in: ['gone'] },
        });
        expect(mockDb.agentMemory.create.mock.calls[0][0].data.supersedesId).toBeNull();
        expect(mockDb.agentMemory.updateMany).not.toHaveBeenCalled();
    });

    it('a live row of another embedding revision is superseded, so the fact can be recalled again', async () => {
        const digest = agentMemoryDigest('tenant-1', 'known fact');
        mockDb.agentMemory.findMany.mockResolvedValueOnce([
            { id: 'old-model', textDigest: digest, embeddingRevision: 'another-model@64', expiresAt: LATER },
        ]);
        mockDb.agentMemory.count.mockResolvedValue(AGENT_MEMORY_MAX_LIVE);
        // Full, but the row it retires is live, so the live set does not grow.
        const res = await writeExtractedMemories(runCtx(), input([item('known fact')]), OPTS);
        expect(res.results).toEqual([{ outcome: 'WRITTEN', memoryId: 'mem-1', supersededId: 'old-model' }]);
        expect(mockDb.agentMemory.updateMany.mock.calls[0][0].where.id).toEqual({ in: ['old-model'] });
        expect(mockDb.agentMemory.create.mock.calls[0][0].data.embeddingRevision).toBe(REV);
    });

    it('a replacement stamps its target and names it', async () => {
        mockDb.agentMemory.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([{ id: 'target', expiresAt: LATER }]);
        mockDb.agentMemory.count.mockResolvedValue(AGENT_MEMORY_MAX_LIVE);
        // Full, but the replacement retires one live row for the one it adds.
        const res = await writeExtractedMemories(runCtx(), input([item('new fact', { supersedesId: 'target' })]), OPTS);
        expect(res.results).toEqual([{ outcome: 'WRITTEN', memoryId: 'mem-1', supersededId: 'target' }]);
        expect(mockDb.agentMemory.create.mock.calls[0][0].data.supersedesId).toBe('target');
    });

    it('a full memory refuses a write that could store nothing', async () => {
        mockDb.agentMemory.count.mockResolvedValue(AGENT_MEMORY_MAX_LIVE);
        expect(await refusal(writeExtractedMemories(runCtx(), input([item('a'), item('b')]), OPTS))).toEqual({
            status: 409,
            reason: 'AGENT_MEMORY_FULL',
        });
        expect(mockDb.agentMemory.create).not.toHaveBeenCalled();
    });

    it('a full memory writes the correction and leaves out the additions, counted', async () => {
        const digest = agentMemoryDigest('tenant-1', 'expired fact');
        mockDb.agentMemory.findMany
            .mockResolvedValueOnce([{ id: 'stale', textDigest: digest, embeddingRevision: REV, expiresAt: EARLIER }])
            .mockResolvedValueOnce([{ id: 'target', expiresAt: LATER }]);
        mockDb.agentMemory.count.mockResolvedValue(AGENT_MEMORY_MAX_LIVE);
        const res = await writeExtractedMemories(
            runCtx(),
            input([
                item('an addition'),
                item('expired fact'),
                item('the correction', { supersedesId: 'target' }),
                // A second replacement of the same memory retires nothing more.
                item('another correction', { supersedesId: 'target' }),
                item('AN  addition'),
            ]),
            OPTS,
        );
        expect(res).toEqual({
            results: [{ outcome: 'WRITTEN', memoryId: 'mem-1', supersededId: 'target' }],
            written: 1,
            duplicates: 0,
            leftOutFull: 4,
        });
        expect(mockDb.agentMemory.create).toHaveBeenCalledTimes(1);
        // The expired row's fact was left out, so the row is not stamped.
        expect(mockDb.agentMemory.updateMany.mock.calls[0][0].where.id).toEqual({ in: ['target'] });
        expect(mockLogEvent.mock.calls[0][2].detailsJson.after).toMatchObject({ written: 1, duplicates: 0, leftOutFull: 4 });
    });

    it('below the limit the additions fill the free places in order', async () => {
        mockDb.agentMemory.count.mockResolvedValue(AGENT_MEMORY_MAX_LIVE - 1);
        const res = await writeExtractedMemories(runCtx(), input([item('first'), item('second')]), OPTS);
        expect(res).toMatchObject({ written: 1, duplicates: 0, leftOutFull: 1 });
        expect(mockDb.agentMemory.create.mock.calls.map((c) => c[0].data.memoryText)).toEqual(['first']);
    });

    it('a stamp another writer got to first refuses the write', async () => {
        const digest = agentMemoryDigest('tenant-1', 'old fact');
        mockDb.agentMemory.findMany.mockResolvedValueOnce([{ id: 'stale', textDigest: digest, embeddingRevision: REV, expiresAt: EARLIER }]);
        mockDb.agentMemory.updateMany.mockResolvedValueOnce({ count: 0 });
        expect(await refusal(writeExtractedMemories(runCtx(), input([item('old fact')]), OPTS))).toEqual({
            status: 409,
            reason: 'CONCURRENT_CHANGE',
        });
        expect(mockDb.agentMemory.create).not.toHaveBeenCalled();
    });
});

describe('one writer at a time, and once per run', () => {
    it('the agent’s lock is taken before anything of its memories is read', async () => {
        await writeExtractedMemories(runCtx(), input([item('a fact', { supersedesId: 'x' })]), OPTS);
        const [sql, key] = mockDb.$executeRawUnsafe.mock.calls[0];
        expect(sql).toContain('pg_advisory_xact_lock');
        expect(key).toBe(`agent-memory:tenant-1:${AGENT}`);
        const locked = mockDb.$executeRawUnsafe.mock.invocationCallOrder[0];
        const { findFirst, findMany, count } = mockDb.agentMemory;
        for (const read of [findFirst, findMany, count]) {
            expect(locked).toBeLessThan(read.mock.invocationCallOrder[0]);
        }
    });

    it('a run whose agent already holds a memory from it writes nothing more', async () => {
        mockDb.agentMemory.findFirst.mockResolvedValue({ id: 'from-this-run' });
        expect(await refusal(writeExtractedMemories(runCtx(), input([item('a fact')]), OPTS))).toEqual({
            status: 409,
            reason: 'RUN_ALREADY_REMEMBERED',
        });
        expect(mockDb.agentMemory.findFirst.mock.calls[0][0].where).toEqual({
            tenantId: 'tenant-1',
            agentId: AGENT,
            sourceRunId: 'run-1',
        });
        expect(mockDb.agentMemory.create).not.toHaveBeenCalled();
    });

    it('a worker that lost the run writes nothing; the one that holds it writes', async () => {
        const ctx = runCtx({ runLeaseToken: 'attempt-1' });
        expect(await refusal(writeExtractedMemories(ctx, input([item('a fact')]), OPTS))).toEqual({
            status: 409,
            reason: 'RUN_LEASE_LOST',
        });
        expect(mockDb.agentMemory.create).not.toHaveBeenCalled();

        mockDb.$queryRaw.mockResolvedValue([{ id: 'run-1' }]);
        expect(await writeExtractedMemories(ctx, input([item('a fact')]), OPTS)).toMatchObject({ written: 1 });
    });
});

describe('the write embeds the text itself (Step 3)', () => {
    it('each distinct fact is embedded once, as a passage, on the sanitised text', async () => {
        await writeExtractedMemories(runCtx(), input([item('One fact'), item('one   FACT'), item('<b>Two</b> fact')]), OPTS);
        expect(stubEmbed).toHaveBeenCalledTimes(1);
        const [texts, opts] = stubEmbed.mock.calls[0];
        expect(texts).toEqual(['One fact', 'Two fact']);
        expect(opts).toEqual({ inputType: 'passage' });
        expect(embedder).toHaveBeenCalledWith({ residency: 'EXTERNAL' });
    });

    it('the row stores the seam’s vector and revision, and the audit names the revision', async () => {
        await writeExtractedMemories(runCtx(), input([item('a fact')]), OPTS);
        const data = mockDb.agentMemory.create.mock.calls[0][0].data;
        expect(JSON.parse(data.memoryEmbedding)).toEqual(stubVector('a fact', DIMS));
        expect(mockLogEvent.mock.calls[0][2].detailsJson.after.embeddingRevision).toBe(`stub-feature-hash@1@${DIMS}`);
    });

    it('a refused route writes nothing and says why', async () => {
        embedder.mockReturnValueOnce({ ok: false, reason: 'EMBED_ROUTE_NOT_CONFIGURED' } as never);
        let details: Record<string, unknown> | undefined;
        try {
            await writeExtractedMemories(runCtx(), input([item('a fact')]), OPTS);
        } catch (err) {
            details = (err as AppError).details as Record<string, unknown>;
            expect((err as AppError).status).toBe(409);
        }
        expect(details).toEqual({
            reason: 'MEMORY_EMBEDDING_UNAVAILABLE',
            embedding: 'ROUTE_REFUSED',
            route: 'EMBED_ROUTE_NOT_CONFIGURED',
        });
        expect(mockDb.registeredAgent.findFirst).not.toHaveBeenCalled();
        expect(mockDb.agentMemory.create).not.toHaveBeenCalled();
        expect(mockLogEvent).not.toHaveBeenCalled();
    });

    it('a service failure writes nothing', async () => {
        stubEmbed.mockResolvedValueOnce({ ok: false, reason: 'TIMEOUT' });
        expect(await refusal(writeExtractedMemories(runCtx(), input([item('a fact')]), OPTS))).toEqual({
            status: 409,
            reason: 'MEMORY_EMBEDDING_UNAVAILABLE',
        });
        expect(mockDb.agentMemory.create).not.toHaveBeenCalled();
    });

    it('nothing is embedded for a write the run may not make', async () => {
        await refusal(writeExtractedMemories(makeRequestContext('OWNER'), input([item('a fact')]), OPTS));
        expect(embedder).not.toHaveBeenCalled();
    });
});

describe('what reaches the audit row', () => {
    it('ids, digests and counts, never the text', async () => {
        const secretish = 'The vendor Acme keeps its SOC 2 report at the portal.';
        await writeExtractedMemories(runCtx(), input([item(secretish)]), OPTS);
        expect(mockLogEvent).toHaveBeenCalledTimes(1);
        const payload = mockLogEvent.mock.calls[0][2];
        expect(payload.action).toBe('AGENT_MEMORY_WRITTEN');
        expect(payload.detailsJson.after).toMatchObject({ agentId: AGENT, written: 1, memoryIds: ['mem-1'] });
        expect(payload.detailsJson.after.memoryDigests).toEqual([agentMemoryDigest('tenant-1', secretish)]);
        expect(JSON.stringify(payload)).not.toContain('SOC 2 report');
    });
});

describe('who may read and remove', () => {
    it('a holder of agent_memory.view lists; AUDITOR and READER are refused (Step 4)', async () => {
        mockDb.agentMemory.findMany.mockResolvedValueOnce([
            {
                id: 'm1',
                agentId: AGENT,
                policyCardVersion: 1,
                profileVersion: null,
                sourceRunId: 'run-1',
                addedByUserId: null,
                memoryText: 'a fact',
                category: 'FACT',
                provenance: 'THIRD_PARTY_INGESTED',
                guardVerdict: 'CLEAN',
                guardRuleIds: [],
                subjectUserId: null,
                supersedesId: null,
                supersededAt: null,
                expiresAt: LATER,
                createdAt: EARLIER,
            },
        ]);
        const res = await listAgentMemories(makeRequestContext('AI_ADMIN'), AGENT, { now: NOW });
        expect(res.memories.map((m) => [m.id, m.state])).toEqual([['m1', 'LIVE']]);
        // AUDITOR reads the agent inventory but not memories (owner decision,
        // open with counsel); READER reads neither.
        for (const role of ['AUDITOR', 'READER'] as const) {
            expect(await refusal(listAgentMemories(makeRequestContext(role), AGENT))).toEqual({
                status: 403,
                reason: 'NOT_MEMORY_READER',
            });
        }
        // An API key: no scope carries the view key, `*` included.
        expect(
            await refusal(
                listAgentMemories(
                    makeRequestContext('ADMIN', {
                        apiKeyId: 'key-1',
                        appPermissions: { ...makeRequestContext('ADMIN').appPermissions!, agent_memory: { recall: true, view: false, manage: false } },
                    }),
                    AGENT,
                ),
            ),
        ).toEqual({ status: 403, reason: 'NOT_MEMORY_READER' });
    });

    it('the live list asks for unexpired, unsuperseded rows of this agent, one past the page', async () => {
        await listAgentMemories(makeRequestContext('ADMIN'), AGENT, { now: NOW, limit: 10 });
        const args = mockDb.agentMemory.findMany.mock.calls[0][0];
        expect(args.where).toEqual({ tenantId: 'tenant-1', agentId: AGENT, supersededAt: null, expiresAt: { gt: NOW } });
        expect(args.take).toBe(11);
    });

    it('only a person holding agent_memory.manage deletes or wipes', async () => {
        const auditor = makeRequestContext('AUDITOR');
        const key = makeRequestContext('ADMIN', { apiKeyId: 'key-1' });
        const agentRun = runCtx();
        for (const ctx of [auditor, key, agentRun]) {
            expect((await refusal(deleteAgentMemory(ctx, AGENT, 'm1'))).status).toBe(403);
            expect((await refusal(wipeAgentMemories(ctx, AGENT))).status).toBe(403);
        }
        expect(mockDb.agentMemory.deleteMany).not.toHaveBeenCalled();

        // A custom role that switched the key off is refused by name.
        const noManage = makeRequestContext('ADMIN', {
            appPermissions: { ...makeRequestContext('ADMIN').appPermissions!, agent_memory: { recall: true, view: true, manage: false } },
        });
        expect(await refusal(wipeAgentMemories(noManage, AGENT))).toEqual({ status: 403, reason: 'NOT_MEMORY_MANAGER' });

        await deleteAgentMemory(makeRequestContext('AI_ADMIN'), AGENT, 'm1');
        expect(mockDb.agentMemory.deleteMany.mock.calls[0][0].where).toEqual({ tenantId: 'tenant-1', agentId: AGENT, id: 'm1' });
        expect(mockLogEvent.mock.calls[0][2]).toMatchObject({ action: 'AGENT_MEMORY_DELETED', entityId: 'm1' });
    });

    it('deleting a memory that is not this agent’s is a 404', async () => {
        mockDb.agentMemory.deleteMany.mockResolvedValueOnce({ count: 0 });
        expect(await refusal(deleteAgentMemory(makeRequestContext('OWNER'), AGENT, 'nope'))).toEqual({
            status: 404,
            reason: 'MEMORY_NOT_FOUND',
        });
        expect(mockLogEvent).not.toHaveBeenCalled();
    });

    it('a wipe names the agent and the count', async () => {
        mockDb.agentMemory.deleteMany.mockResolvedValueOnce({ count: 7 });
        expect(await wipeAgentMemories(makeRequestContext('OWNER'), AGENT)).toEqual({ deleted: 7 });
        expect(mockDb.agentMemory.deleteMany.mock.calls[0][0].where).toEqual({ tenantId: 'tenant-1', agentId: AGENT });
        expect(mockLogEvent.mock.calls[0][2].detailsJson.before).toEqual({ agentId: AGENT, count: 7 });
    });
});

describe('the digest', () => {
    it('folds case, spacing and Unicode form, and is bound to the tenant', () => {
        expect(normaliseMemoryText('  Café\u0301 \n  OK ')).toBe('café́ ok'.normalize('NFC'));
        expect(agentMemoryDigest('t1', 'A  fact')).toBe(agentMemoryDigest('t1', 'a fact'));
        expect(agentMemoryDigest('t1', 'a fact')).not.toBe(agentMemoryDigest('t2', 'a fact'));
        expect(agentMemoryDigest('t1', 'a fact')).toMatch(/^[0-9a-f]{64}$/);
    });
});
