/**
 * Agent memory, Step 9 (`docs/agent-memory-design.md`, D-MEM-4): what the
 * Memory page reads, against a real database with RLS live.
 *
 *   - The index lists this workspace's agents that hold memories, with how many
 *     are in use and how many in all, and nothing of another workspace.
 *   - Reading one agent's memories writes `AGENT_MEMORIES_READ` naming the agent
 *     and the count, never the text (owner decision 2026-12-21).
 *   - A memory about a member shows the member's name; one about somebody who
 *     is no longer a member shows none, never their id.
 *   - Both reads take `agent_memory.view`: an EDITOR is refused.
 *   - Every live memory of an agent is listed, up to the most one may hold.
 *   - A wiped agent leaves the index.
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
import { AppError } from '@/lib/errors/types';
import { __resetAuditStreamForTests } from '@/app-layer/events/audit-stream';
import {
    AGENT_MEMORY_MAX_LIVE,
    listAgentMemories,
    listAgentsWithMemories,
    wipeAgentMemories,
    writeExtractedMemories,
} from '@/app-layer/usecases/agent-memory';
import type { RequestContext } from '@/app-layer/types';
import { StubEmbeddingProvider } from '@/lib/ai/embeddings';

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: DB_URL }), transactionOptions: TENANT_TX_OPTIONS });
const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(120_000);

const SUITE = `ampage-${randomUUID().slice(0, 8)}`;
const TA = `t-${SUITE}-a`;
const TB = `t-${SUITE}-b`;
const USER = `u-${SUITE}`;
const MEMBER = `u-${SUITE}-member`;
const FORMER = `u-${SUITE}-former`;
const SECRET_FACT = `The ${SUITE} payroll export runs on Fridays.`;

const stub = new StubEmbeddingProvider(64);
const EMBED = { embedder: () => ({ ok: true as const, provider: stub }) };

const owner = (tenantId: string): RequestContext =>
    makeRequestContext('OWNER', { tenantId, tenantSlug: tenantId, userId: USER });
const run = (tenantId: string, agentId: string): RequestContext =>
    makeRequestContext('ADMIN', { tenantId, tenantSlug: tenantId, userId: USER, agentId, actorType: 'JOB' });

function write(
    tenantId: string,
    agentId: string,
    items: { text: string; subjectUserId?: string | null }[],
) {
    return writeExtractedMemories(
        run(tenantId, agentId),
        {
            agentId,
            sourceRunId: `run-${agentId}`,
            policyCardVersion: 1,
            retentionDays: 30,
            items: items.map((i) => ({ text: i.text, category: 'FACT', guardVerdict: 'CLEAN', subjectUserId: i.subjectUserId ?? null })),
        },
        EMBED,
    );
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

describeFn('agent memory: the Memory page reads', () => {
    let agentA1: string;
    let agentA2: string;
    let agentB: string;

    beforeAll(async () => {
        await prisma.$connect();
        for (const t of [TA, TB]) await createTenantWithDek({ id: t, name: t, slug: t });
        for (const [id, name] of [[USER, null], [MEMBER, 'Mira Member'], [FORMER, 'Fern Former']] as const) {
            const email = `${id}@example.test`;
            await prisma.user.create({ data: { id, email, emailHash: hashForLookup(email), ...(name ? { name } : {}) } });
        }
        for (const tenantId of [TA, TB]) {
            await prisma.tenantMembership.create({ data: { tenantId, userId: USER, role: 'OWNER', status: 'ACTIVE' } });
        }
        await prisma.tenantMembership.create({ data: { tenantId: TA, userId: MEMBER, role: 'EDITOR', status: 'ACTIVE' } });
        agentA1 = await seedAgent(TA, `${SUITE} alpha`);
        agentA2 = await seedAgent(TA, `${SUITE} beta`);
        agentB = await seedAgent(TB, `${SUITE} gamma`);
        await seedAgent(TA, `${SUITE} silent`);

        await write(TA, agentA1, [
            { text: SECRET_FACT },
            { text: 'Mira prefers evidence as PDF.', subjectUserId: MEMBER },
            { text: 'Fern owned the vendor reviews.', subjectUserId: FORMER },
        ]);
        await write(TA, agentA2, [{ text: 'Access reviews run quarterly.' }]);
        await write(TB, agentB, [
            { text: 'Workspace B keeps its own facts.' },
            { text: 'The owner signs off exports.', subjectUserId: USER },
        ]);
    });

    afterAll(async () => {
        await deleteAuditRowsForTenants(prisma, [TA, TB]);
        await deleteAuditRowsForUsers(prisma, [USER, MEMBER, FORMER]);
        await prisma.$transaction(async (tx) => {
            await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
            await tx.$executeRawUnsafe(`DELETE FROM "TenantMembership" WHERE "tenantId" IN ($1, $2)`, TA, TB);
            await tx.$executeRawUnsafe(`DELETE FROM "AgentMemory" WHERE "tenantId" IN ($1, $2)`, TA, TB);
        });
        for (const t of [TA, TB]) await prisma.tenant.delete({ where: { id: t } });
        await prisma.user.deleteMany({ where: { id: { in: [USER, MEMBER, FORMER] } } });
        __resetAuditStreamForTests();
        await prisma.$disconnect();
    });

    it('lists this workspace’s agents that hold memories, with their counts, and no other workspace’s', async () => {
        const a = await listAgentsWithMemories(owner(TA));
        const byId = new Map(a.agents.map((r) => [r.agentId, r]));
        expect([...byId.keys()].sort()).toEqual([agentA1, agentA2].sort());
        expect(byId.get(agentA1)).toMatchObject({ name: `${SUITE} alpha`, status: 'ACTIVE', live: 3, total: 3 });
        expect(byId.get(agentA2)).toMatchObject({ live: 1, total: 1 });
        expect(byId.get(agentA1)?.lastRememberedAt).toBeInstanceOf(Date);
        expect(a.truncated).toBe(false);

        const b = await listAgentsWithMemories(owner(TB));
        expect(b.agents.map((r) => r.agentId)).toEqual([agentB]);
    });

    it('reading one agent’s memories is audited with the agent and the count, never the text', async () => {
        const before = new Date();
        const listed = await listAgentMemories(owner(TA), agentA1);
        expect(listed.memories).toHaveLength(3);

        const rows = await prisma.auditLog.findMany({
            where: { tenantId: TA, action: 'AGENT_MEMORIES_READ', entityId: agentA1, createdAt: { gte: before } },
        });
        expect(rows).toHaveLength(1);
        expect(rows[0].detailsJson).toMatchObject({ agentId: agentA1, count: 3, includeHistory: false, truncated: false });
        const stored = JSON.stringify(rows[0]);
        expect(stored).not.toContain('payroll');
        expect(stored).not.toContain('Mira prefers');
    });

    it('names a member a memory is about, and nobody for a person no longer here', async () => {
        const listed = await listAgentMemories(owner(TA), agentA1);
        const about = new Map(listed.memories.map((m) => [m.subjectUserId, m.subjectName]));
        expect(about.get(MEMBER)).toBe('Mira Member');
        expect(about.has(FORMER)).toBe(true);
        expect(about.get(FORMER)).toBeNull();
        expect(about.get(null)).toBeNull();
        const isMember = new Map(listed.memories.map((m) => [m.subjectUserId, m.subjectIsMember]));
        expect(isMember.get(MEMBER)).toBe(true);
        expect(isMember.get(FORMER)).toBe(false);
        expect(isMember.get(null)).toBe(false);
    });

    it('a member with no name on their profile is still a member', async () => {
        const listed = await listAgentMemories(owner(TB), agentB);
        const aboutUser = listed.memories.filter((m) => m.subjectUserId === USER);
        expect(aboutUser).toHaveLength(1);
        expect(aboutUser[0]).toMatchObject({ subjectName: null, subjectIsMember: true });
    });

    it('both reads take agent_memory.view: an EDITOR is refused', async () => {
        const editor = makeRequestContext('EDITOR', { tenantId: TA, tenantSlug: TA, userId: MEMBER });
        expect(await status(listAgentsWithMemories(editor))).toBe(403);
        expect(await status(listAgentMemories(editor, agentA1))).toBe(403);
    });

    it('another workspace’s agent cannot be opened', async () => {
        expect(await status(listAgentMemories(owner(TA), agentB))).toBe(404);
    });

    it('lists every live memory of an agent at the limit', async () => {
        const agentId = await seedAgent(TB, `${SUITE} full`);
        await prisma.agentMemory.createMany({
            data: Array.from({ length: AGENT_MEMORY_MAX_LIVE }, (_, i) => ({
                tenantId: TB,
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
        const listed = await listAgentMemories(owner(TB), agentId);
        expect(listed.memories).toHaveLength(AGENT_MEMORY_MAX_LIVE);
        expect(listed.truncated).toBe(false);
    });

    it('a wiped agent leaves the index', async () => {
        const res = await wipeAgentMemories(owner(TA), agentA2);
        expect(res.deleted).toBe(1);
        const a = await listAgentsWithMemories(owner(TA));
        expect(a.agents.map((r) => r.agentId)).toEqual([agentA1]);
    });
});
