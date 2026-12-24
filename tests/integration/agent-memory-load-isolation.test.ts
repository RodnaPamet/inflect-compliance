/**
 * Agent memory, Step 10: isolation across agents and workspaces UNDER LOAD
 * (`docs/agent-memory-design.md`), against a real database with RLS live.
 *
 * Step 1's isolation suite proves each rule one request at a time. This one
 * runs them all at once: three workspaces with three agents each, every agent
 * writing at the same moment, then every agent recalling and every person
 * listing at the same moment, with a wipe and racing duplicate writes in the
 * middle. Every memory's text carries its own workspace and agent, so a leak
 * is a text in the wrong answer, whichever query let it through.
 *
 *   - no recall, list or index answer ever holds another agent's memory;
 *   - the rows in the table are exactly what each agent wrote, nothing moved;
 *   - racing writes of one fact by one agent leave ONE live row, and every
 *     writer is answered: one WRITTEN, the others DUPLICATE;
 *   - two writes racing at the limit leave exactly `AGENT_MEMORY_MAX_LIVE`;
 *   - a wipe in one agent deletes nothing of a neighbour's, even mid-load.
 */
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { randomBytes, randomUUID } from 'crypto';

import { DB_URL, DB_AVAILABLE } from './db-helper';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers } from '../helpers/audit-cleanup';
import { TENANT_TX_OPTIONS } from '@/lib/db/concurrency-limits';
import { hashForLookup } from '@/lib/security/encryption';
import { createTenantWithDek } from '@/lib/security/tenant-key-manager';
import { __resetAuditStreamForTests } from '@/app-layer/events/audit-stream';
import {
    AGENT_MEMORY_MAX_LIVE,
    listAgentMemories,
    listAgentsWithMemories,
    recallAgentMemories,
    wipeAgentMemories,
    writeExtractedMemories,
} from '@/app-layer/usecases/agent-memory';
import type { RequestContext } from '@/app-layer/types';
import { StubEmbeddingProvider } from '@/lib/ai/embeddings';

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: DB_URL }), transactionOptions: TENANT_TX_OPTIONS });
const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(180_000);

const SUITE = `amload-${randomUUID().slice(0, 8)}`;
const TENANTS = [0, 1, 2].map((i) => `t-${SUITE}-${i}`);
const AGENTS_PER_TENANT = 3;
const FACTS_PER_AGENT = 6;
const USER = `u-${SUITE}`;

const stub = new StubEmbeddingProvider(64);
const EMBED = { embedder: () => ({ ok: true as const, provider: stub }) };

const person = (tenantId: string): RequestContext => makeRequestContext('OWNER', { tenantId, tenantSlug: tenantId, userId: USER });
const run = (tenantId: string, agentId: string): RequestContext =>
    makeRequestContext('ADMIN', { tenantId, tenantSlug: tenantId, userId: USER, agentId, actorType: 'JOB' });

/** Every fact names its own workspace and agent, so a leak is visible in any answer. */
const tagOf = (tenantId: string, agentId: string) => `[${tenantId}/${agentId}]`;
const factsOf = (tenantId: string, agentId: string) =>
    Array.from({ length: FACTS_PER_AGENT }, (_, k) => `${tagOf(tenantId, agentId)} fact ${k}: the review cadence is ${k + 1} weeks.`);

function write(tenantId: string, agentId: string, texts: string[], runId = `run-${agentId}`) {
    return writeExtractedMemories(
        run(tenantId, agentId),
        { agentId, sourceRunId: runId, policyCardVersion: 1, retentionDays: 30, items: texts.map((text) => ({ text, category: 'FACT', guardVerdict: 'CLEAN' })) },
        EMBED,
    );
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

/** Every tag a text in this answer carries. */
const tagsIn = (texts: readonly string[]) => new Set(texts.map((t) => /^\[[^\]]+\]/.exec(t)?.[0] ?? '(untagged)'));

describeFn('agent memory: isolation under concurrent load', () => {
    const agents: Array<{ tenantId: string; agentId: string }> = [];

    beforeAll(async () => {
        await prisma.$connect();
        for (const t of TENANTS) await createTenantWithDek({ id: t, name: t, slug: t });
        const email = `${USER}@example.test`;
        await prisma.user.create({ data: { id: USER, email, emailHash: hashForLookup(email) } });
        for (const tenantId of TENANTS) {
            await prisma.tenantMembership.create({ data: { tenantId, userId: USER, role: 'OWNER', status: 'ACTIVE' } });
            for (let j = 0; j < AGENTS_PER_TENANT; j += 1) {
                agents.push({ tenantId, agentId: await seedAgent(tenantId, `${SUITE} agent ${j}`) });
            }
        }
    });

    afterAll(async () => {
        await deleteAuditRowsForTenants(prisma, TENANTS);
        await deleteAuditRowsForUsers(prisma, [USER]);
        await prisma.$transaction(async (tx) => {
            await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
            await tx.$executeRawUnsafe(`DELETE FROM "TenantMembership" WHERE "tenantId" = ANY($1)`, TENANTS);
            await tx.$executeRawUnsafe(`DELETE FROM "AgentMemory" WHERE "tenantId" = ANY($1)`, TENANTS);
        });
        for (const t of TENANTS) await prisma.tenant.delete({ where: { id: t } });
        await prisma.user.delete({ where: { id: USER } });
        __resetAuditStreamForTests();
        await prisma.$disconnect();
    });

    it('every agent writes at once, and the table holds exactly what each wrote', async () => {
        const results = await Promise.all(agents.map((a) => write(a.tenantId, a.agentId, factsOf(a.tenantId, a.agentId))));
        expect(results.map((r) => r.written)).toEqual(agents.map(() => FACTS_PER_AGENT));

        const rows = await prisma.agentMemory.groupBy({
            by: ['tenantId', 'agentId'],
            where: { tenantId: { in: TENANTS } },
            _count: { _all: true },
        });
        const counted = new Map(rows.map((r) => [`${r.tenantId}/${r.agentId}`, r._count._all]));
        for (const a of agents) expect(counted.get(`${a.tenantId}/${a.agentId}`)).toBe(FACTS_PER_AGENT);
        expect(rows).toHaveLength(agents.length);
    });

    it('every recall, list and index read at once answers only its own agent', async () => {
        const reads = await Promise.all(
            agents.flatMap((a) => [
                recallAgentMemories(run(a.tenantId, a.agentId), { query: 'review cadence', limit: 10, categories: ['FACT'] }, { embedder: EMBED.embedder }).then(
                    (r) => ({ a, kind: 'recall', texts: r.memories.map((m) => m.text) }),
                ),
                listAgentMemories(person(a.tenantId), a.agentId).then((r) => ({ a, kind: 'list', texts: r.memories.map((m) => m.text) })),
                listAgentMemories(person(a.tenantId), a.agentId, { includeHistory: true }).then((r) => ({
                    a,
                    kind: 'history',
                    texts: r.memories.map((m) => m.text),
                })),
            ]),
        );
        expect(reads).toHaveLength(agents.length * 3);
        for (const read of reads) {
            // Non-empty, or "no leak" would be true of an empty answer.
            expect({ kind: read.kind, count: read.texts.length > 0 }).toEqual({ kind: read.kind, count: true });
            expect([...tagsIn(read.texts)]).toEqual([tagOf(read.a.tenantId, read.a.agentId)]);
        }

        const indexes = await Promise.all(TENANTS.map((t) => listAgentsWithMemories(person(t))));
        indexes.forEach((index, i) => {
            const own = agents.filter((a) => a.tenantId === TENANTS[i]).map((a) => a.agentId).sort();
            expect(index.agents.map((r) => r.agentId).sort()).toEqual(own);
        });
    });

    it('racing writes of one fact by one agent leave one live row, while a neighbour is wiped', async () => {
        const [first, second] = agents;
        const fact = `${tagOf(first.tenantId, first.agentId)} the evidence folder is GRC-7.`;
        const wiped = agents[2];

        const outcomes = await Promise.allSettled([
            ...Array.from({ length: 8 }, (_, i) => write(first.tenantId, first.agentId, [fact], `run-race-${i}`)),
            wipeAgentMemories(person(wiped.tenantId), wiped.agentId),
            write(second.tenantId, second.agentId, [`${tagOf(second.tenantId, second.agentId)} the audit closes in March.`], 'run-neighbour'),
        ]);
        // Writers of one agent take turns, so nobody loses: the first writes the
        // fact and the others find it held.
        expect(outcomes.map((o) => (o.status === 'fulfilled' ? 'fulfilled' : String(o.reason)))).toEqual(
            outcomes.map(() => 'fulfilled'),
        );
        const raced = outcomes
            .slice(0, 8)
            .flatMap((o) => (o.status === 'fulfilled' && 'results' in o.value ? o.value.results.map((r) => r.outcome) : []));
        expect(raced.sort()).toEqual([...Array.from({ length: 7 }, () => 'DUPLICATE'), 'WRITTEN']);

        const live = await prisma.$queryRawUnsafe<{ n: bigint }[]>(
            `SELECT count(*)::bigint AS n FROM "AgentMemory"
              WHERE "tenantId" = $1 AND "agentId" = $2 AND "supersededAt" IS NULL AND "expiresAt" > now()
                AND "createdAt" > now() - interval '5 minutes' AND "sourceRunId" LIKE 'run-race-%'`,
            first.tenantId,
            first.agentId,
        );
        expect(Number(live[0].n)).toBe(1);

        // The wipe took the wiped agent's rows and nobody else's.
        expect(await prisma.agentMemory.count({ where: { tenantId: wiped.tenantId, agentId: wiped.agentId } })).toBe(0);
        for (const a of agents.filter((x) => x !== wiped)) {
            expect(await prisma.agentMemory.count({ where: { tenantId: a.tenantId, agentId: a.agentId } })).toBeGreaterThanOrEqual(FACTS_PER_AGENT);
        }

        const after = await listAgentMemories(person(first.tenantId), first.agentId);
        expect([...tagsIn(after.memories.map((m) => m.text))]).toEqual([tagOf(first.tenantId, first.agentId)]);
    });

    it('two writes racing at the limit fill the free places and leave out the rest', async () => {
        const tenantId = TENANTS[0];
        const agentId = await seedAgent(tenantId, `${SUITE} full`);
        const FREE = 15;
        await prisma.agentMemory.createMany({
            data: Array.from({ length: AGENT_MEMORY_MAX_LIVE - FREE }, (_, i) => ({
                tenantId,
                agentId,
                policyCardVersion: 1,
                memoryText: `seeded ${i}`,
                memoryEmbedding: '[0.1]',
                embeddingRevision: 'seed@1',
                embeddingDims: 1,
                textDigest: randomBytes(32).toString('hex'),
                category: 'FACT',
                guardVerdict: 'CLEAN',
                expiresAt: new Date(Date.now() + 86_400_000),
            })),
        });
        const facts = (w: string) => Array.from({ length: 10 }, (_, i) => `Writer ${w} learned fact ${i}.`);

        const [a, b] = await Promise.all([
            write(tenantId, agentId, facts('one'), 'run-limit-1'),
            write(tenantId, agentId, facts('two'), 'run-limit-2'),
        ]);

        expect(a.written + b.written).toBe(FREE);
        expect(a.leftOutFull + b.leftOutFull).toBe(20 - FREE);
        expect(await prisma.agentMemory.count({ where: { tenantId, agentId, supersededAt: null } })).toBe(AGENT_MEMORY_MAX_LIVE);
    });
});
