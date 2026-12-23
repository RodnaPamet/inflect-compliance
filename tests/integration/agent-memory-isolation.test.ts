/**
 * Agent memory, Step 1 (`docs/agent-memory-design.md`): the store over a real
 * database, through the real usecases with RLS live.
 *
 *   - Two tenants: tenant B cannot list, delete or wipe tenant A's memories.
 *   - Two agents in one tenant: agent scoping is a WHERE, not a policy, so it is
 *     asserted on its own: one agent's run never writes, lists or replaces
 *     another's memories.
 *   - The database's rules, for every role: a memory's text is never rewritten,
 *     a supersede stamp is set once and never cleared or moved, the key-rotation
 *     re-wrap is admitted, a memory supersedes only its own agent's, and one
 *     live row holds per agent and fact.
 *   - At rest: both encrypted columns are ciphertext.
 *   - Expired and superseded rows are invisible to the live list and to recall.
 *   - A run writes its agent's memories once.
 *   - Step 3: the write embeds the text itself, so every row carries the seam's
 *     vector and revision, and a stored vector ranks its own fact first.
 */
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { randomUUID } from 'crypto';

import { DB_URL, DB_AVAILABLE } from './db-helper';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers } from '../helpers/audit-cleanup';
import { TENANT_TX_OPTIONS } from '@/lib/db/concurrency-limits';
import { hashForLookup } from '@/lib/security/encryption';
import { createTenantWithDek } from '@/lib/security/tenant-key-manager';
import { runInTenantContext } from '@/lib/db-context';
import { AppError } from '@/lib/errors/types';
import { __resetAuditStreamForTests } from '@/app-layer/events/audit-stream';
import { AgentMemoryRepository } from '@/app-layer/repositories/AgentMemoryRepository';
import {
    deleteAgentMemory,
    listAgentMemories,
    recallAgentMemories,
    wipeAgentMemories,
    writeExtractedMemories,
    type WriteExtractedMemoriesInput,
} from '@/app-layer/usecases/agent-memory';
import type { RequestContext } from '@/app-layer/types';
import { StubEmbeddingProvider, stubVector } from '@/lib/ai/embeddings';
import { rankMemories } from '@/lib/agentic/memory/similarity';

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: DB_URL }), transactionOptions: TENANT_TX_OPTIONS });
const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(120_000);

const SUITE = `amem-${randomUUID().slice(0, 8)}`;
const TA = `t-${SUITE}-a`;
const TB = `t-${SUITE}-b`;
const USER = `u-${SUITE}`;
const REV = 'intfloat/multilingual-e5-small@384';
// The write embeds its own texts (Step 3). Tests have no TEI, so the stub
// stands in for the route; its revision is what every row should carry.
const DIMS = 64;
const stub = new StubEmbeddingProvider(DIMS);
const EMBED = { embedder: () => ({ ok: true as const, provider: stub }) };
const STUB_REV = `${stub.model}@${DIMS}`;

const person = (tenantId: string): RequestContext =>
    makeRequestContext('OWNER', { tenantId, tenantSlug: tenantId, userId: USER });
const run = (tenantId: string, agentId: string): RequestContext =>
    makeRequestContext('ADMIN', { tenantId, tenantSlug: tenantId, userId: USER, agentId, actorType: 'JOB' });

function write(tenantId: string, agentId: string, facts: string[], extra: Partial<WriteExtractedMemoriesInput> = {}) {
    return writeExtractedMemories(run(tenantId, agentId), {
        agentId,
        sourceRunId: `run-${randomUUID()}`,
        policyCardVersion: 1,
        retentionDays: 30,
        items: facts.map((text) => ({ text, category: 'FACT', guardVerdict: 'CLEAN' })),
        ...extra,
    }, EMBED);
}

async function status(p: Promise<unknown>): Promise<number> {
    try {
        await p;
    } catch (err) {
        if (err instanceof AppError) return err.status;
        throw err;
    }
    return 200;
}

async function seedAgent(tenantId: string, name: string): Promise<string> {
    const aiSystem = await prisma.aiSystem.create({ data: { tenantId, name: `${name} host`, ownerUserId: USER } });
    const agent = await prisma.registeredAgent.create({
        data: {
            tenantId,
            aiSystemId: aiSystem.id,
            name,
            autonomyLevel: 2,
            dataAccessScope: 'READ_TENANT_DATA',
            reversibility: 'REVERSIBLE',
            provenance: 'FIRST_PARTY',
            ownerUserId: USER,
            status: 'ACTIVE',
            riskTier: 'LOW',
            riskTierScoredAt: new Date(),
        },
    });
    return agent.id;
}

/** A raw statement as the database owner: the triggers bind every role. */
async function raw(sql: string, ...params: unknown[]): Promise<void> {
    await prisma.$executeRawUnsafe(sql, ...params);
}

async function rawRefusal(sql: string, ...params: unknown[]): Promise<string> {
    try {
        await raw(sql, ...params);
    } catch (err) {
        return String((err as Error).message);
    }
    return 'ADMITTED';
}

describeFn('agent memory: the store, its isolation and its database rules', () => {
    let agentA1: string;
    let agentA2: string;
    let agentB: string;

    beforeAll(async () => {
        await prisma.$connect();
        for (const t of [TA, TB]) await createTenantWithDek({ id: t, name: t, slug: t });
        const email = `${USER}@example.test`;
        await prisma.user.create({ data: { id: USER, email, emailHash: hashForLookup(email) } });
        for (const tenantId of [TA, TB]) {
            await prisma.tenantMembership.create({ data: { tenantId, userId: USER, role: 'OWNER', status: 'ACTIVE' } });
        }
        agentA1 = await seedAgent(TA, 'a-one');
        agentA2 = await seedAgent(TA, 'a-two');
        agentB = await seedAgent(TB, 'b-one');
    });

    afterAll(async () => {
        await deleteAuditRowsForTenants(prisma, [TA, TB]);
        await deleteAuditRowsForUsers(prisma, [USER]);
        await prisma.$transaction(async (tx) => {
            await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
            await tx.$executeRawUnsafe(`DELETE FROM "TenantMembership" WHERE "tenantId" IN ($1, $2)`, TA, TB);
        });
        for (const t of [TA, TB]) await prisma.tenant.delete({ where: { id: t } });
        await prisma.user.delete({ where: { id: USER } });
        __resetAuditStreamForTests();
        await prisma.$disconnect();
    });

    it('writes encrypted, reads back decrypted in its own tenant', async () => {
        const res = await write(TA, agentA1, ['Evidence for A.5.15 lives in the GRC share.']);
        expect(res.written).toBe(1);
        const id = res.results[0].memoryId;

        const [row] = await prisma.$queryRawUnsafe<{ memoryText: string; memoryEmbedding: string; textDigest: string }[]>(
            `SELECT "memoryText", "memoryEmbedding", "textDigest" FROM "AgentMemory" WHERE id = $1`,
            id,
        );
        expect(row.memoryText).toMatch(/^v2:/);
        expect(row.memoryEmbedding).toMatch(/^v2:/);
        expect(row.memoryText).not.toContain('GRC share');
        expect(row.textDigest).toMatch(/^[0-9a-f]{64}$/);

        const listed = await listAgentMemories(person(TA), agentA1);
        expect(listed.memories.map((m) => m.text)).toEqual(['Evidence for A.5.15 lives in the GRC share.']);
    });

    it('every row carries the seam’s vector and revision, and recall ranks its own fact first', async () => {
        const ranker = await seedAgent(TA, 'a-ranker');
        const res = await write(TA, ranker, [
            'Access reviews run every quarter.',
            'The backup window is Sunday night.',
            'Vendor contracts sit with legal.',
        ]);
        const ids = res.results.map((r) => r.memoryId);
        const recall = await runInTenantContext(person(TA), (db) =>
            AgentMemoryRepository.listLiveForRecall(db, person(TA), ranker, new Date()),
        );
        const mine = recall.rows.filter((r) => ids.includes(r.id));
        expect(mine).toHaveLength(3);
        for (const row of mine) {
            expect(row.embeddingRevision).toBe(STUB_REV);
            expect(row.embeddingDims).toBe(DIMS);
        }
        const backup = mine.find((r) => r.id === ids[1])!;
        expect(JSON.parse(backup.memoryEmbedding)).toEqual(stubVector('The backup window is Sunday night.', DIMS));

        const ranked = rankMemories(stubVector('backup window sunday', DIMS), STUB_REV, mine, 3);
        expect(ranked.ranked[0].id).toBe(ids[1]);
        expect(ranked.otherRevision).toBe(0);
        expect(ranked.unreadable).toBe(0);
        // A query of another revision scores nothing.
        expect(rankMemories(stubVector('backup window', DIMS), REV, mine, 3).ranked).toEqual([]);
    });

    it('recall (Step 5) reads the run’s own agent only, the asked kinds only, and ranks by the query', async () => {
        const mine = await seedAgent(TA, 'a-recaller');
        const other = await seedAgent(TA, 'a-neighbour');
        await write(TA, mine, ['The backup window is Sunday night.', 'Vendor contracts sit with legal.']);
        await write(TA, mine, ['Send reports as PDF.'], {
            items: [{ text: 'Send reports as PDF.', category: 'PREFERENCE', guardVerdict: 'CLEAN' }],
        });
        await write(TA, other, ['The backup window of the neighbour is Monday.']);

        const facts = await recallAgentMemories(
            run(TA, mine),
            { query: 'backup window sunday', limit: 10, categories: ['FACT'] },
            EMBED,
        );
        expect(facts.memories[0].text).toBe('The backup window is Sunday night.');
        // Its own two facts: never the neighbour's, never its own preference.
        expect(facts.memories.map((m) => m.text).sort()).toEqual([
            'The backup window is Sunday night.',
            'Vendor contracts sit with legal.',
        ]);

        const both = await recallAgentMemories(run(TA, mine), { query: 'reports', limit: 10, categories: ['FACT', 'PREFERENCE'] }, EMBED);
        expect(both.memories).toHaveLength(3);

        // The neighbour's run recalls only the neighbour's memory.
        const theirs = await recallAgentMemories(run(TA, other), { query: 'backup window', limit: 10, categories: ['FACT'] }, EMBED);
        expect(theirs.memories.map((m) => m.text)).toEqual(['The backup window of the neighbour is Monday.']);

        // Tenant B's context, naming tenant A's agent, finds no such agent.
        expect(await status(recallAgentMemories(run(TB, mine), { query: 'backup', limit: 3, categories: ['FACT'] }, EMBED))).toBe(404);
        // A person's context is not an agent's run.
        expect(await status(recallAgentMemories(person(TA), { query: 'backup', limit: 3, categories: ['FACT'] }, EMBED))).toBe(403);
    });

    it('tenant B cannot list, delete or wipe tenant A’s memories', async () => {
        const res = await write(TA, agentA1, ['Tenant A only fact.']);
        const id = res.results[0].memoryId;

        // A's agent id named from B's tenant: no such agent there.
        expect(await status(listAgentMemories(person(TB), agentA1))).toBe(404);
        expect(await status(deleteAgentMemory(person(TB), agentA1, id))).toBe(404);
        expect(await status(wipeAgentMemories(person(TB), agentA1))).toBe(404);
        // B's own agent, A's memory id: zero rows, a 404.
        expect(await status(deleteAgentMemory(person(TB), agentB, id))).toBe(404);
        // Under B's RLS the row is not there at all.
        const seen = await runInTenantContext(person(TB), (db) => db.agentMemory.count({ where: { id } }));
        expect(seen).toBe(0);
        // And it survived.
        const stillThere = await prisma.agentMemory.count({ where: { id } });
        expect(stillThere).toBe(1);
        // A run in B naming A's agent finds no such agent in B, and writes nothing.
        expect(await status(write(TB, agentA1, ['x']))).toBe(404);
        expect(await prisma.agentMemory.count({ where: { tenantId: TB, agentId: agentA1 } })).toBe(0);
    });

    it('inside one tenant, one agent’s memories are never another’s', async () => {
        await write(TA, agentA2, ['Agent two fact.']);
        const one = await listAgentMemories(person(TA), agentA1);
        const two = await listAgentMemories(person(TA), agentA2);
        expect(one.memories.some((m) => m.text === 'Agent two fact.')).toBe(false);
        expect(two.memories.map((m) => m.text)).toEqual(['Agent two fact.']);

        // Agent one's run cannot write as agent two.
        expect(await status(writeExtractedMemories(run(TA, agentA1), {
            agentId: agentA2,
            sourceRunId: 'r',
            policyCardVersion: 1,
            retentionDays: 30,
            items: [{ text: 'smuggled', category: 'FACT', guardVerdict: 'CLEAN' }],
        }, EMBED))).toBe(403);

        // Nor replace one of agent two's memories from its own write: the fact is
        // agent one's own, and agent two's memory stays live.
        const target = two.memories[0].id;
        const attempted = await write(TA, agentA1, ['replacement'], {
            items: [{ text: 'replacement', category: 'FACT', guardVerdict: 'CLEAN', supersedesId: target }],
        });
        expect(attempted.results).toEqual([
            { outcome: 'WRITTEN', memoryId: attempted.results[0].memoryId, supersededId: null },
        ]);
        expect((await listAgentMemories(person(TA), agentA2)).memories.map((m) => m.id)).toEqual([target]);

        // And the database refuses the same thing written past the usecase.
        const crossAgent = await rawRefusal(
            `INSERT INTO "AgentMemory" (id, "tenantId", "agentId", "policyCardVersion", "memoryText", "memoryEmbedding",
               "embeddingRevision", "embeddingDims", "textDigest", category, "guardVerdict", "supersedesId", "expiresAt")
             VALUES ($1, $2, $3, 1, 'v2:x', 'v2:y', $4, 3, $5, 'FACT', 'CLEAN', $6, now() + interval '1 day')`,
            `raw-${SUITE}`, TA, agentA1, REV, 'a'.repeat(64), target,
        );
        expect(crossAgent).toMatch(/AGENT_MEMORY_SUPERSEDES_OTHER_AGENT/);
    });

    it('a replacement supersedes once; the old row leaves the live list and recall, and keeps its text', async () => {
        const first = await write(TA, agentA1, ['The audit window is Q1.']);
        const oldId = first.results[0].memoryId;
        const second = await write(TA, agentA1, ['The audit window is Q2.'], {
            items: [{ text: 'The audit window is Q2.', category: 'FACT', guardVerdict: 'CLEAN', supersedesId: oldId }],
        });
        expect(second.results[0]).toMatchObject({ outcome: 'WRITTEN', supersededId: oldId });

        const live = await listAgentMemories(person(TA), agentA1);
        expect(live.memories.map((m) => m.id)).not.toContain(oldId);
        const history = await listAgentMemories(person(TA), agentA1, { includeHistory: true });
        const old = history.memories.find((m) => m.id === oldId)!;
        expect(old.state).toBe('SUPERSEDED');
        expect(old.text).toBe('The audit window is Q1.');

        const recall = await runInTenantContext(person(TA), (db) =>
            AgentMemoryRepository.listLiveForRecall(db, person(TA), agentA1, new Date()),
        );
        expect(recall.rows.map((r) => r.id)).not.toContain(oldId);
        expect(recall.truncated).toBe(false);

        // The stamp is set once: clearing or moving it is refused for every role.
        expect(await rawRefusal(`UPDATE "AgentMemory" SET "supersededAt" = NULL WHERE id = $1`, oldId)).toMatch(/AGENT_MEMORY_APPEND_ONLY/);
        expect(await rawRefusal(`UPDATE "AgentMemory" SET "supersededAt" = now() + interval '1 hour' WHERE id = $1`, oldId)).toMatch(
            /AGENT_MEMORY_APPEND_ONLY/,
        );
    });

    it('a memory’s text and every other column are frozen; the key-rotation re-wrap is admitted', async () => {
        const res = await write(TA, agentA1, ['Frozen fact.']);
        const id = res.results[0].memoryId;
        expect(await rawRefusal(`UPDATE "AgentMemory" SET "memoryText" = 'plain rewrite' WHERE id = $1`, id)).toMatch(/AGENT_MEMORY_APPEND_ONLY/);
        expect(await rawRefusal(`UPDATE "AgentMemory" SET category = 'OUTCOME' WHERE id = $1`, id)).toMatch(/AGENT_MEMORY_APPEND_ONLY/);
        expect(await rawRefusal(`UPDATE "AgentMemory" SET "expiresAt" = now() + interval '9 years' WHERE id = $1`, id)).toMatch(
            /AGENT_MEMORY_APPEND_ONLY/,
        );
        // A sweep's re-wrap: ciphertext to v2: ciphertext, nothing else moving.
        expect(await rawRefusal(`UPDATE "AgentMemory" SET "memoryText" = 'v2:rewrapped' WHERE id = $1`, id)).toBe('ADMITTED');
        // A re-wrap that also moves another column is not a re-wrap.
        expect(await rawRefusal(`UPDATE "AgentMemory" SET "memoryEmbedding" = 'v2:z', "embeddingDims" = 4 WHERE id = $1`, id)).toMatch(
            /AGENT_MEMORY_APPEND_ONLY/,
        );
        // The admitted value above is not a real ciphertext; remove the row so
        // later reads of this agent decrypt cleanly.
        await raw(`DELETE FROM "AgentMemory" WHERE id = $1`, id);
    });

    it('one live row per agent and fact, and a duplicate writes nothing', async () => {
        const first = await write(TA, agentA2, ['Approvals go to the CISO.']);
        const again = await write(TA, agentA2, ['approvals  go to the ciso.']);
        expect(again.results[0]).toEqual({ outcome: 'DUPLICATE', memoryId: first.results[0].memoryId });

        const digest = await prisma.agentMemory.findUnique({ where: { id: first.results[0].memoryId }, select: { textDigest: true } });
        const dup = await rawRefusal(
            `INSERT INTO "AgentMemory" (id, "tenantId", "agentId", "policyCardVersion", "memoryText", "memoryEmbedding",
               "embeddingRevision", "embeddingDims", "textDigest", category, "guardVerdict", "expiresAt")
             VALUES ($1, $2, $3, 1, 'v2:x', 'v2:y', $4, 3, $5, 'FACT', 'CLEAN', now() + interval '1 day')`,
            `dup-${SUITE}`, TA, agentA2, REV, digest!.textDigest,
        );
        expect(dup).toMatch(/AgentMemory_one_live_per_agent_digest|unique/i);
    });

    it('a fact held under another embedding model is learned again, and recall returns it', async () => {
        const agent = await seedAgent(TA, 'a-remodelled');
        const fact = 'The escalation contact is the duty officer.';
        const old = await write(TA, agent, [fact]);
        // The deployment changes its embedding model: another revision.
        const next = { embedder: () => ({ ok: true as const, provider: new StubEmbeddingProvider(128) }) };
        const ask = { query: 'escalation contact duty officer', limit: 5, categories: ['FACT' as const] };
        expect(await recallAgentMemories(run(TA, agent), ask, next)).toMatchObject({ memories: [], otherRevision: 1 });

        const relearned = await writeExtractedMemories(
            run(TA, agent),
            { agentId: agent, sourceRunId: 'run-new-model', policyCardVersion: 1, retentionDays: 30, items: [{ text: fact, category: 'FACT' }] },
            next,
        );
        expect(relearned.results[0]).toMatchObject({ outcome: 'WRITTEN', supersededId: old.results[0].memoryId });
        const recalled = await recallAgentMemories(run(TA, agent), ask, next);
        expect(recalled.memories.map((m) => m.text)).toEqual([fact]);
        expect(recalled.otherRevision).toBe(0);
    });

    it('a run writes its agent’s memories once', async () => {
        const agent = await seedAgent(TA, 'a-once');
        await write(TA, agent, ['Written the first time.'], { sourceRunId: 'run-once' });
        expect(await status(write(TA, agent, ['Written by a repeated attempt.'], { sourceRunId: 'run-once' }))).toBe(409);
        expect(await prisma.agentMemory.count({ where: { agentId: agent } })).toBe(1);
        // Another agent's row from the same run id does not count.
        const other = await seedAgent(TA, 'a-once-too');
        expect((await write(TA, other, ['Its own fact.'], { sourceRunId: 'run-once' })).written).toBe(1);
    });

    it('an expired memory is invisible to the live list and recall, and its fact can be learned again', async () => {
        const res = await write(TA, agentA2, ['A short-lived fact.'], { retentionDays: 1 });
        const id = res.results[0].memoryId;
        const later = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000);
        const live = await listAgentMemories(person(TA), agentA2, { now: later });
        expect(live.memories.map((m) => m.id)).not.toContain(id);
        const recall = await runInTenantContext(person(TA), (db) =>
            AgentMemoryRepository.listLiveForRecall(db, person(TA), agentA2, later),
        );
        expect(recall.rows.map((r) => r.id)).not.toContain(id);

        const relearned = await writeExtractedMemories(
            run(TA, agentA2),
            {
                agentId: agentA2,
                sourceRunId: 'run-later',
                policyCardVersion: 1,
                    retentionDays: 30,
                items: [{ text: 'A short-lived fact.', category: 'FACT', guardVerdict: 'CLEAN' }],
            },
            { now: later, ...EMBED },
        );
        expect(relearned.results[0]).toMatchObject({ outcome: 'WRITTEN', supersededId: id });
    });

    it('the CHECK refuses a category off the list and a flagged verdict, for every role', async () => {
        for (const [category, verdict] of [['HEALTH', 'CLEAN'], ['FACT', 'FLAGGED']]) {
            const msg = await rawRefusal(
                `INSERT INTO "AgentMemory" (id, "tenantId", "agentId", "policyCardVersion", "memoryText", "memoryEmbedding",
                   "embeddingRevision", "embeddingDims", "textDigest", category, "guardVerdict", "expiresAt")
                 VALUES ($1, $2, $3, 1, 'v2:x', 'v2:y', $4, 3, $5, $6, $7, now() + interval '1 day')`,
                `chk-${category}-${SUITE}`, TA, agentA1, REV, 'b'.repeat(64), category, verdict,
            );
            expect(msg).toMatch(/AgentMemory_shape/);
        }
    });

    it('a person deletes one memory and wipes an agent; the other agent keeps its own', async () => {
        const res = await write(TA, agentA1, ['To be deleted.']);
        await deleteAgentMemory(person(TA), agentA1, res.results[0].memoryId);
        const after = await listAgentMemories(person(TA), agentA1, { includeHistory: true });
        expect(after.memories.map((m) => m.id)).not.toContain(res.results[0].memoryId);

        const wiped = await wipeAgentMemories(person(TA), agentA1);
        expect(wiped.deleted).toBeGreaterThan(0);
        expect((await listAgentMemories(person(TA), agentA1, { includeHistory: true })).memories).toEqual([]);
        expect((await listAgentMemories(person(TA), agentA2)).memories.length).toBeGreaterThan(0);
    });

    it('an agent’s memories go with the agent', async () => {
        const doomed = await seedAgent(TB, 'b-doomed');
        await write(TB, doomed, ['Gone with the agent.']);
        expect(await prisma.agentMemory.count({ where: { agentId: doomed } })).toBe(1);
        await prisma.registeredAgent.delete({ where: { id: doomed } });
        expect(await prisma.agentMemory.count({ where: { agentId: doomed } })).toBe(0);
    });
});
