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

const mockDb = {
    registeredAgent: { findFirst: jest.fn() },
    agentMemory: {
        findMany: jest.fn(),
        count: jest.fn(),
        create: jest.fn(),
        updateMany: jest.fn(),
        deleteMany: jest.fn(),
    },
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
        embeddingRevision: 'inflect-local/intfloat/multilingual-e5-small@384',
        retentionDays: 30,
        items,
        ...extra,
    };
}

const item = (text: string, extra: Record<string, unknown> = {}) => ({
    text,
    category: 'FACT' as const,
    embedding: [0.1, 0.2, 0.3],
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

let created = 0;
beforeEach(() => {
    jest.clearAllMocks();
    created = 0;
    mockDb.registeredAgent.findFirst.mockResolvedValue({ id: AGENT, name: 'Evidence helper', status: 'ACTIVE' });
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
        const res = await writeExtractedMemories(runCtx(), input([item('Evidence goes to the GRC folder.')]), { now: NOW });
        expect(res).toMatchObject({ written: 1, duplicates: 0 });
        const data = mockDb.agentMemory.create.mock.calls[0][0].data;
        expect(data).toMatchObject({
            tenantId: 'tenant-1',
            agentId: AGENT,
            policyCardVersion: 3,
            sourceRunId: 'run-1',
            category: 'FACT',
            guardVerdict: 'CLEAN',
            embeddingDims: 3,
            memoryEmbedding: '[0.1,0.2,0.3]',
        });
        expect(data.expiresAt).toEqual(new Date(NOW.getTime() + 30 * 24 * 60 * 60 * 1000));
    });

    it('a person, another agent’s run and a context with no agent are refused, and nothing is written', async () => {
        for (const ctx of [
            makeRequestContext('OWNER'),
            runCtx({ agentId: 'agent-2' }),
            makeRequestContext('ADMIN', { actorType: 'JOB' }),
        ]) {
            expect(await refusal(writeExtractedMemories(ctx, input([item('x fact')]), { now: NOW }))).toEqual({
                status: 403,
                reason: 'NOT_THE_AGENTS_OWN_RUN',
            });
        }
        expect(mockDb.agentMemory.create).not.toHaveBeenCalled();
    });

    it('an agent that is not ACTIVE writes nothing', async () => {
        mockDb.registeredAgent.findFirst.mockResolvedValue({ id: AGENT, name: 'A', status: 'SUSPENDED' });
        expect(await refusal(writeExtractedMemories(runCtx(), input([item('a fact')]), { now: NOW }))).toEqual({
            status: 409,
            reason: 'AGENT_NOT_ACTIVE',
        });
        expect(mockDb.agentMemory.create).not.toHaveBeenCalled();
    });

    it('a strict schema: an unknown member, a personal category or a flagged verdict is a 400', async () => {
        for (const bad of [
            input([item('a fact', { extra: 1 })]),
            input([item('a fact', { category: 'HEALTH' })]),
            input([item('a fact', { guardVerdict: 'FLAGGED' })]),
            input([item('a fact', { embedding: [] })]),
            { ...input([item('a fact')]), tenantId: 'other' } as WriteExtractedMemoriesInput,
            input([item('a fact')], { retentionDays: 366 }),
            input(Array.from({ length: 51 }, (_, i) => item(`fact ${i}`))),
        ]) {
            expect((await refusal(writeExtractedMemories(runCtx(), bad, { now: NOW }))).status).toBe(400);
        }
        expect(mockDb.agentMemory.create).not.toHaveBeenCalled();
    });
});

describe('what the write decides before it writes', () => {
    it('sanitises the text, and a text that sanitises to nothing is refused by name', async () => {
        await writeExtractedMemories(runCtx(), input([item('<b>Use</b> the <script>x()</script>shared drive')]), { now: NOW });
        const stored: string = mockDb.agentMemory.create.mock.calls[0][0].data.memoryText;
        expect(stored).not.toContain('<');
        expect(stored).not.toContain('>');
        expect(stored).toContain('shared drive');
        expect(await refusal(writeExtractedMemories(runCtx(), input([item('<script></script>')]), { now: NOW }))).toEqual({
            status: 400,
            reason: 'MEMORY_TEXT_EMPTY',
        });
    });

    it('a fact the agent already holds live is a DUPLICATE and writes nothing', async () => {
        const digest = agentMemoryDigest('tenant-1', 'Evidence goes to the GRC folder.');
        mockDb.agentMemory.findMany.mockResolvedValueOnce([{ id: 'held', textDigest: digest, expiresAt: LATER }]);
        const res = await writeExtractedMemories(runCtx(), input([item('evidence  goes to the GRC FOLDER.')]), { now: NOW });
        expect(res.results).toEqual([{ outcome: 'DUPLICATE', memoryId: 'held' }]);
        expect(mockDb.agentMemory.create).not.toHaveBeenCalled();
        expect(mockDb.agentMemory.updateMany).not.toHaveBeenCalled();
    });

    it('a repeated fact never retires the memory it names', async () => {
        const digest = agentMemoryDigest('tenant-1', 'same fact');
        mockDb.agentMemory.findMany.mockResolvedValueOnce([{ id: 'held', textDigest: digest, expiresAt: LATER }]);
        const res = await writeExtractedMemories(runCtx(), input([item('same fact', { supersedesId: 'other' })]), { now: NOW });
        expect(res.results).toEqual([{ outcome: 'DUPLICATE', memoryId: 'held' }]);
        expect(mockDb.agentMemory.updateMany).not.toHaveBeenCalled();
    });

    it('the same fact twice in one write is one row', async () => {
        const res = await writeExtractedMemories(runCtx(), input([item('One fact'), item('one   FACT')]), { now: NOW });
        expect(res.results).toEqual([
            { outcome: 'WRITTEN', memoryId: 'mem-1', supersededId: null },
            { outcome: 'DUPLICATE', memoryId: 'mem-1' },
        ]);
        expect(mockDb.agentMemory.create).toHaveBeenCalledTimes(1);
    });

    it('an expired row with the same fact is superseded first, so the fact is learned again', async () => {
        const digest = agentMemoryDigest('tenant-1', 'old fact');
        mockDb.agentMemory.findMany.mockResolvedValueOnce([{ id: 'stale', textDigest: digest, expiresAt: EARLIER }]);
        const res = await writeExtractedMemories(runCtx(), input([item('old fact')]), { now: NOW });
        expect(res.results).toEqual([{ outcome: 'WRITTEN', memoryId: 'mem-1', supersededId: 'stale' }]);
        const stamp = mockDb.agentMemory.updateMany.mock.calls[0][0];
        expect(stamp.where).toMatchObject({ tenantId: 'tenant-1', agentId: AGENT, supersededAt: null, id: { in: ['stale'] } });
        expect(stamp.data).toEqual({ supersededAt: NOW });
        // The stamp comes before the insert, or the partial unique index refuses it.
        expect(mockDb.agentMemory.updateMany.mock.invocationCallOrder[0]).toBeLessThan(
            mockDb.agentMemory.create.mock.invocationCallOrder[0],
        );
    });

    it('a memory to replace must be a current memory of the same agent', async () => {
        mockDb.agentMemory.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([]);
        expect(
            await refusal(writeExtractedMemories(runCtx(), input([item('new fact', { supersedesId: 'gone' })]), { now: NOW })),
        ).toEqual({ status: 409, reason: 'SUPERSEDED_TARGET_GONE' });
        expect(mockDb.agentMemory.create).not.toHaveBeenCalled();
    });

    it('a replacement stamps its target and names it', async () => {
        mockDb.agentMemory.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([{ id: 'target', expiresAt: LATER }]);
        mockDb.agentMemory.count.mockResolvedValue(AGENT_MEMORY_MAX_LIVE);
        // Full, but the replacement retires one live row for the one it adds.
        const res = await writeExtractedMemories(runCtx(), input([item('new fact', { supersedesId: 'target' })]), { now: NOW });
        expect(res.results).toEqual([{ outcome: 'WRITTEN', memoryId: 'mem-1', supersededId: 'target' }]);
        expect(mockDb.agentMemory.create.mock.calls[0][0].data.supersedesId).toBe('target');
    });

    it('a full memory refuses the whole write', async () => {
        mockDb.agentMemory.count.mockResolvedValue(AGENT_MEMORY_MAX_LIVE);
        expect(await refusal(writeExtractedMemories(runCtx(), input([item('a'), item('b')]), { now: NOW }))).toEqual({
            status: 409,
            reason: 'AGENT_MEMORY_FULL',
        });
        expect(mockDb.agentMemory.create).not.toHaveBeenCalled();
    });

    it('a stamp another writer got to first refuses the write', async () => {
        const digest = agentMemoryDigest('tenant-1', 'old fact');
        mockDb.agentMemory.findMany.mockResolvedValueOnce([{ id: 'stale', textDigest: digest, expiresAt: EARLIER }]);
        mockDb.agentMemory.updateMany.mockResolvedValueOnce({ count: 0 });
        expect(await refusal(writeExtractedMemories(runCtx(), input([item('old fact')]), { now: NOW }))).toEqual({
            status: 409,
            reason: 'CONCURRENT_CHANGE',
        });
        expect(mockDb.agentMemory.create).not.toHaveBeenCalled();
    });
});

describe('what reaches the audit row', () => {
    it('ids, digests and counts, never the text', async () => {
        const secretish = 'The vendor Acme keeps its SOC 2 report at the portal.';
        await writeExtractedMemories(runCtx(), input([item(secretish)]), { now: NOW });
        expect(mockLogEvent).toHaveBeenCalledTimes(1);
        const payload = mockLogEvent.mock.calls[0][2];
        expect(payload.action).toBe('AGENT_MEMORY_WRITTEN');
        expect(payload.detailsJson.after).toMatchObject({ agentId: AGENT, written: 1, memoryIds: ['mem-1'] });
        expect(payload.detailsJson.after.memoryDigests).toEqual([agentMemoryDigest('tenant-1', secretish)]);
        expect(JSON.stringify(payload)).not.toContain('SOC 2 report');
    });
});

describe('who may read and remove', () => {
    it('an inventory reader lists; a READER without the view key is refused', async () => {
        mockDb.agentMemory.findMany.mockResolvedValueOnce([
            {
                id: 'm1',
                agentId: AGENT,
                policyCardVersion: 1,
                profileVersion: null,
                sourceRunId: 'run-1',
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
        const res = await listAgentMemories(makeRequestContext('AUDITOR'), AGENT, { now: NOW });
        expect(res.memories.map((m) => [m.id, m.state])).toEqual([['m1', 'LIVE']]);
        expect(await refusal(listAgentMemories(makeRequestContext('READER'), AGENT))).toEqual({
            status: 403,
            reason: 'NOT_INVENTORY_READER',
        });
    });

    it('the live list asks for unexpired, unsuperseded rows of this agent, one past the page', async () => {
        await listAgentMemories(makeRequestContext('ADMIN'), AGENT, { now: NOW, limit: 10 });
        const args = mockDb.agentMemory.findMany.mock.calls[0][0];
        expect(args.where).toEqual({ tenantId: 'tenant-1', agentId: AGENT, supersededAt: null, expiresAt: { gt: NOW } });
        expect(args.take).toBe(11);
    });

    it('only a person holding the register key deletes or wipes', async () => {
        const auditor = makeRequestContext('AUDITOR');
        const key = makeRequestContext('ADMIN', { apiKeyId: 'key-1' });
        const agentRun = runCtx();
        for (const ctx of [auditor, key, agentRun]) {
            expect((await refusal(deleteAgentMemory(ctx, AGENT, 'm1'))).status).toBe(403);
            expect((await refusal(wipeAgentMemories(ctx, AGENT))).status).toBe(403);
        }
        expect(mockDb.agentMemory.deleteMany).not.toHaveBeenCalled();

        await deleteAgentMemory(makeRequestContext('ADMIN'), AGENT, 'm1');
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
