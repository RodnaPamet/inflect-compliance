/**
 * Agent memory, Step 8 (`docs/agent-memory-design.md`; owner decision
 * D-MEM-10): what deletes a memory when no person does, against a real
 * database.
 *
 *   - The daily sweep deletes a memory past its `expiresAt`, and a memory a
 *     newer one replaced once the tenant's keep period (0, 7, 30 or 90 days,
 *     default 0) has passed. Each tenant is swept on its own setting, and each
 *     deletion is attested by a count, never an id.
 *   - A DSAR erasure deletes every memory naming the erased person, in every
 *     tenant, and nothing else; a refused erasure deletes none.
 *
 * The assertions are about which rows SURVIVE, and every one has its positive
 * control beside it: a live row kept, a recently replaced row kept, another
 * person's memory kept.
 */
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { randomBytes, randomUUID } from 'crypto';

import { DB_URL, DB_AVAILABLE } from './db-helper';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers } from '../helpers/audit-cleanup';
import { TENANT_TX_OPTIONS } from '@/lib/db/concurrency-limits';
import { hashForLookup } from '@/lib/security/encryption';
import { createTenantWithDek } from '@/lib/security/tenant-key-manager';
import { __resetAuditStreamForTests } from '@/app-layer/events/audit-stream';
import { purgeRetiredAgentMemories } from '@/app-layer/jobs/data-lifecycle';
import { eraseUser, ErasureBlockedError } from '@/app-layer/jobs/dsar-erasure';

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: DB_URL }), transactionOptions: TENANT_TX_OPTIONS });
const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(120_000);

const SUITE = `amret-${randomUUID().slice(0, 8)}`;
const TA = `t-${SUITE}-a`;
const TB = `t-${SUITE}-b`;
const OWNER = `u-${SUITE}-owner`;
const ERASED = `u-${SUITE}-erased`;
const BLOCKED = `u-${SUITE}-blocked`;
const BYSTANDER = `u-${SUITE}-bystander`;

/** A fixed clock, so "40 days ago" means the same thing on every run. */
const NOW = new Date('2026-12-21T12:00:00.000Z');
const daysAgo = (n: number): Date => new Date(NOW.getTime() - n * 86_400_000);
const daysAhead = (n: number): Date => new Date(NOW.getTime() + n * 86_400_000);

async function seedAgent(tenantId: string): Promise<string> {
    const aiSystem = await prisma.aiSystem.create({ data: { tenantId, name: `${SUITE} host`, ownerUserId: OWNER } });
    const agent = await prisma.registeredAgent.create({
        data: {
            tenantId,
            aiSystemId: aiSystem.id,
            name: `${SUITE} agent`,
            autonomyLevel: 2,
            dataAccessScope: 'READ_TENANT_DATA',
            reversibility: 'REVERSIBLE',
            provenance: 'FIRST_PARTY',
            ownerUserId: OWNER,
            status: 'ACTIVE',
            riskTier: 'LOW',
            riskTierScoredAt: new Date(),
        },
    });
    return agent.id;
}

/**
 * One memory row, written raw as the database owner: the sweep reads only the
 * dates, the tenant and the subject, so the text and the vector are stand-ins.
 */
async function seedMemory(opts: {
    tenantId: string;
    agentId: string;
    createdAt: Date;
    expiresAt: Date;
    supersededAt?: Date | null;
    subjectUserId?: string | null;
}): Promise<string> {
    const id = `m-${randomUUID()}`;
    await prisma.$executeRawUnsafe(
        `INSERT INTO "AgentMemory"
            ("id", "tenantId", "agentId", "policyCardVersion", "memoryText", "memoryEmbedding",
             "embeddingRevision", "embeddingDims", "textDigest", "category", "guardVerdict",
             "subjectUserId", "supersededAt", "expiresAt", "createdAt")
         VALUES ($1, $2, $3, 1, 'stand-in', '[0.1]', 'stub@1', 1, $4, 'FACT', 'CLEAN', $5, $6, $7, $8)`,
        id,
        opts.tenantId,
        opts.agentId,
        randomBytes(32).toString('hex'),
        opts.subjectUserId ?? null,
        opts.supersededAt ?? null,
        opts.expiresAt,
        opts.createdAt,
    );
    return id;
}

const survives = async (id: string): Promise<boolean> =>
    (await prisma.agentMemory.count({ where: { id } })) === 1;

async function attestations(tenantId: string): Promise<Array<{ entityId: string; details: string | null }>> {
    return prisma.auditLog.findMany({
        where: { tenantId, action: 'DATA_PURGED', entity: 'AgentMemory' },
        select: { entityId: true, details: true },
        orderBy: { createdAt: 'asc' },
    });
}

describeFn('agent memory: the retention sweep and the DSAR erasure (Step 8)', () => {
    let agentA: string;
    let agentB: string;

    beforeAll(async () => {
        await prisma.$connect();
        for (const t of [TA, TB]) await createTenantWithDek({ id: t, name: t, slug: t });
        for (const id of [OWNER, ERASED, BLOCKED, BYSTANDER]) {
            const email = `${id}@example.test`;
            await prisma.user.create({ data: { id, email, emailHash: hashForLookup(email) } });
        }
        for (const tenantId of [TA, TB]) {
            await prisma.tenantMembership.create({ data: { tenantId, userId: OWNER, role: 'OWNER', status: 'ACTIVE' } });
        }
        // BLOCKED still holds a membership: a RESTRICT reference that refuses
        // their erasure up front.
        await prisma.tenantMembership.create({ data: { tenantId: TA, userId: BLOCKED, role: 'READER', status: 'ACTIVE' } });
        agentA = await seedAgent(TA);
        agentB = await seedAgent(TB);
    });

    afterAll(async () => {
        await deleteAuditRowsForTenants(prisma, [TA, TB]);
        await deleteAuditRowsForUsers(prisma, [OWNER, ERASED, BLOCKED, BYSTANDER]);
        await prisma.$transaction(async (tx) => {
            await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
            await tx.$executeRawUnsafe(`DELETE FROM "TenantMembership" WHERE "tenantId" IN ($1, $2)`, TA, TB);
        });
        await prisma.tenantSecuritySettings.deleteMany({ where: { tenantId: { in: [TA, TB] } } });
        await prisma.agentMemory.deleteMany({ where: { tenantId: { in: [TA, TB] } } });
        for (const t of [TA, TB]) await prisma.tenant.delete({ where: { id: t } });
        await prisma.user.deleteMany({ where: { id: { in: [OWNER, ERASED, BLOCKED, BYSTANDER] } } });
        __resetAuditStreamForTests();
        await prisma.$disconnect();
    });

    describe('the daily sweep', () => {
        it('deletes an expired memory and keeps a live one', async () => {
            const expired = await seedMemory({ tenantId: TA, agentId: agentA, createdAt: daysAgo(40), expiresAt: daysAgo(10) });
            const live = await seedMemory({ tenantId: TA, agentId: agentA, createdAt: daysAgo(5), expiresAt: daysAhead(25) });

            const results = await purgeRetiredAgentMemories({ tenantId: TA, now: NOW, db: prisma as never });

            await expect(survives(expired)).resolves.toBe(false);
            await expect(survives(live)).resolves.toBe(true);
            expect(results.find((r) => r.model === 'AgentMemory:EXPIRED')).toMatchObject({ scanned: 1, purged: 1, blocked: 0 });
        });

        it('with no setting (keep 0), deletes a replaced memory on the next sweep, and keeps what replaced it', async () => {
            const replaced = await seedMemory({
                tenantId: TA, agentId: agentA, createdAt: daysAgo(3), expiresAt: daysAhead(27), supersededAt: daysAgo(1),
            });
            const successor = await seedMemory({ tenantId: TA, agentId: agentA, createdAt: daysAgo(1), expiresAt: daysAhead(29) });

            const results = await purgeRetiredAgentMemories({ tenantId: TA, now: NOW, db: prisma as never });

            await expect(survives(replaced)).resolves.toBe(false);
            await expect(survives(successor)).resolves.toBe(true);
            expect(results.find((r) => r.model === 'AgentMemory:REPLACED')).toMatchObject({ scanned: 1, purged: 1 });
        });

        it('keeps a replaced memory for the tenant’s own period, and only that tenant’s', async () => {
            await prisma.tenantSecuritySettings.upsert({
                where: { tenantId: TB },
                create: { tenantId: TB, agentMemoryReplacedKeepDays: 30 },
                update: { agentMemoryReplacedKeepDays: 30 },
            });
            const recentB = await seedMemory({
                tenantId: TB, agentId: agentB, createdAt: daysAgo(20), expiresAt: daysAhead(70), supersededAt: daysAgo(10),
            });
            const oldB = await seedMemory({
                tenantId: TB, agentId: agentB, createdAt: daysAgo(50), expiresAt: daysAhead(40), supersededAt: daysAgo(40),
            });
            // Tenant A has no setting: the same ten-day-old replacement goes.
            const recentA = await seedMemory({
                tenantId: TA, agentId: agentA, createdAt: daysAgo(20), expiresAt: daysAhead(70), supersededAt: daysAgo(10),
            });

            await purgeRetiredAgentMemories({ tenantId: TB, now: NOW, db: prisma as never });
            await expect(survives(recentB)).resolves.toBe(true);
            await expect(survives(oldB)).resolves.toBe(false);
            // A sweep scoped to B never touches A.
            await expect(survives(recentA)).resolves.toBe(true);

            await purgeRetiredAgentMemories({ tenantId: TA, now: NOW, db: prisma as never });
            await expect(survives(recentA)).resolves.toBe(false);
            // Nor does one scoped to A touch B, whose owner keeps it longer.
            await expect(survives(recentB)).resolves.toBe(true);
        });

        it('a stored period off the list cannot be written, so nothing keeps a memory longer', async () => {
            await expect(
                prisma.$executeRawUnsafe(
                    `UPDATE "TenantSecuritySettings" SET "agentMemoryReplacedKeepDays" = 365 WHERE "tenantId" = $1`,
                    TB,
                ),
            ).rejects.toThrow(/TenantSecuritySettings_agent_memory_replaced_keep_days/);
        });

        it('a dry run counts and deletes nothing', async () => {
            const expired = await seedMemory({ tenantId: TA, agentId: agentA, createdAt: daysAgo(40), expiresAt: daysAgo(1) });

            const results = await purgeRetiredAgentMemories({ tenantId: TA, now: NOW, dryRun: true, db: prisma as never });

            await expect(survives(expired)).resolves.toBe(true);
            expect(results.find((r) => r.model === 'AgentMemory:EXPIRED')).toMatchObject({ scanned: 1, purged: 0, dryRun: true });

            await purgeRetiredAgentMemories({ tenantId: TA, now: NOW, db: prisma as never });
            await expect(survives(expired)).resolves.toBe(false);
        });

        it('attests each deletion per tenant and basis, by count, never naming a memory', async () => {
            const rows = await attestations(TA);
            expect(rows.length).toBeGreaterThan(0);
            const bases = new Set<string>();
            for (const row of rows) {
                expect(row.entityId).toMatch(/^retention:/);
                const details = JSON.parse(row.details ?? '{}') as Record<string, unknown>;
                expect(Object.keys(details).sort()).toEqual(['basis', 'cutoff', 'purged', 'retentionDays']);
                expect(details.purged).toEqual(expect.any(Number));
                bases.add(String(details.basis));
                expect(row.details).not.toMatch(/m-[0-9a-f-]{36}/);
            }
            expect([...bases].sort()).toEqual(['EXPIRED', 'REPLACED']);
            const fromB = (await attestations(TB)).map((r) => JSON.parse(r.details ?? '{}') as Record<string, unknown>);
            expect(fromB).toEqual([expect.objectContaining({ basis: 'REPLACED', purged: 1, retentionDays: 30 })]);
        });

        it('the scheduled run, which names no tenant, sweeps each on its own period and attests each', async () => {
            // Tenant B keeps 30 days (set above); tenant A keeps 7.
            await prisma.tenantSecuritySettings.upsert({
                where: { tenantId: TA },
                create: { tenantId: TA, agentMemoryReplacedKeepDays: 7 },
                update: { agentMemoryReplacedKeepDays: 7 },
            });
            const seed = (tenantId: string, agentId: string) => ({
                expired: () => seedMemory({ tenantId, agentId, createdAt: daysAgo(40), expiresAt: daysAgo(1) }),
                replaced: (days: number) =>
                    seedMemory({ tenantId, agentId, createdAt: daysAgo(60), expiresAt: daysAhead(60), supersededAt: daysAgo(days) }),
            });
            const a = seed(TA, agentA);
            const b = seed(TB, agentB);
            const gone = [await a.expired(), await a.replaced(10), await b.expired(), await b.expired(), await b.replaced(40)];
            const kept = [await a.replaced(5), await b.replaced(10)];
            const before = { [TA]: (await attestations(TA)).length, [TB]: (await attestations(TB)).length };

            await purgeRetiredAgentMemories({ now: NOW, db: prisma as never });

            for (const id of gone) await expect(survives(id)).resolves.toBe(false);
            for (const id of kept) await expect(survives(id)).resolves.toBe(true);
            const added = async (tenantId: string) =>
                (await attestations(tenantId))
                    .slice(before[tenantId])
                    .map((r) => JSON.parse(r.details ?? '{}') as Record<string, unknown>)
                    .sort((x, y) => String(x.basis).localeCompare(String(y.basis)));
            expect(await added(TA)).toEqual([
                expect.objectContaining({ basis: 'EXPIRED', purged: 1 }),
                expect.objectContaining({ basis: 'REPLACED', purged: 1, retentionDays: 7 }),
            ]);
            expect(await added(TB)).toEqual([
                expect.objectContaining({ basis: 'EXPIRED', purged: 2 }),
                expect.objectContaining({ basis: 'REPLACED', purged: 1, retentionDays: 30 }),
            ]);
        });
    });

    describe('the DSAR erasure', () => {
        it('a refused erasure deletes no memory', async () => {
            const aboutBlocked = await seedMemory({
                tenantId: TA, agentId: agentA, createdAt: daysAgo(1), expiresAt: daysAhead(30), subjectUserId: BLOCKED,
            });

            await expect(eraseUser(BLOCKED, { afterCommit: async () => undefined })).rejects.toBeInstanceOf(
                ErasureBlockedError,
            );

            await expect(survives(aboutBlocked)).resolves.toBe(true);
        });

        it('deletes every memory naming the erased person in every tenant, and nobody else’s', async () => {
            const inA = await seedMemory({
                tenantId: TA, agentId: agentA, createdAt: daysAgo(1), expiresAt: daysAhead(30), subjectUserId: ERASED,
            });
            const inB = await seedMemory({
                tenantId: TB, agentId: agentB, createdAt: daysAgo(1), expiresAt: daysAhead(30), subjectUserId: ERASED,
            });
            const replacedInB = await seedMemory({
                tenantId: TB, agentId: agentB, createdAt: daysAgo(2), expiresAt: daysAhead(30), supersededAt: daysAgo(1),
                subjectUserId: ERASED,
            });
            const someoneElse = await seedMemory({
                tenantId: TA, agentId: agentA, createdAt: daysAgo(1), expiresAt: daysAhead(30), subjectUserId: BYSTANDER,
            });
            const nobody = await seedMemory({ tenantId: TB, agentId: agentB, createdAt: daysAgo(1), expiresAt: daysAhead(30) });

            const receipt = await eraseUser(ERASED, { afterCommit: async () => undefined });

            expect(receipt.userDeleted).toBe(true);
            expect(receipt.agentMemoriesDeleted).toBe(3);
            for (const id of [inA, inB, replacedInB]) await expect(survives(id)).resolves.toBe(false);
            for (const id of [someoneElse, nobody]) await expect(survives(id)).resolves.toBe(true);
            await expect(prisma.agentMemory.count({ where: { subjectUserId: ERASED } })).resolves.toBe(0);
        });
    });
});
