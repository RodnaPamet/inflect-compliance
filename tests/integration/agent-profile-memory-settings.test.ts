/**
 * A PROFILE VERSION'S MEMORY SETTINGS, through the real usecases and the real
 * database (agent memory, Step 2; owner decision D-MEM-5 of 2026-12-20).
 *
 * The settings live on the version, and only there: refused BY NAME at save and
 * again at approval, held by a CHECK, frozen with the rest of the version by
 * its trigger, shown to the approver, compiled into the run definition, and
 * kept out of the content hash. The workspace's switch is an oversight
 * setting, off by default, and the profile view reports it. Two tenants.
 *
 * The flag is mocked at the env boundary; the usecases, the resolver and the
 * database are real.
 */
jest.mock('@/env', () => {
    const actual = jest.requireActual('@/env') as { env: Record<string, unknown> };
    return {
        env: new Proxy(actual.env, {
            get: (target, key) => (key === 'AGENT_PROFILES' ? '1' : Reflect.get(target, key)),
        }),
    };
});

import { randomUUID } from 'crypto';
import { PrismaClient, type Role } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';

import { DB_URL, DB_AVAILABLE } from './db-helper';
import { hashForLookup } from '@/lib/security/encryption';
import { createTenantWithDek } from '@/lib/security/tenant-key-manager';
import {
    approveAgentProfileVersion,
    createAgentProfile,
    createAgentProfileVersion,
    getAgentProfile,
    profileContentHash,
    submitAgentProfileVersion,
} from '@/app-layer/usecases/agent-profiles';
import { resolveRunDefinition } from '@/app-layer/usecases/agent-profile-runs';
import type { AgentProfileVersionInput } from '@/app-layer/schemas/agent-profile.schemas';
import { AgentProfileVersionSchema } from '@/app-layer/schemas/agent-profile.schemas';
import { profileRunKey } from '@/lib/agentic/agent-profile';
import { setAgentOversightSettings } from '@/app-layer/usecases/agent-oversight-settings';
import type { RequestContext } from '@/app-layer/types';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { TENANT_TX_OPTIONS } from '@/lib/db/concurrency-limits';

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: DB_URL }), transactionOptions: TENANT_TX_OPTIONS });
const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(180_000);

const SUITE = `apmem-${randomUUID().slice(0, 8)}`;
const TA = `ta-${SUITE}`;
const TB = `tb-${SUITE}`;
const USERS = { authorA: `ua-author-${SUITE}`, reviewerA: `ua-reviewer-${SUITE}`, authorB: `ub-author-${SUITE}` };
const AGENTS = { refusals: `ag-ref-${SUITE}`, approved: `ag-appr-${SUITE}`, b: `ag-b-${SUITE}` };

const ctx = (tenantId: string, role: Role, userId: string, over: Partial<RequestContext> = {}): RequestContext =>
    makeRequestContext(role, { tenantId, tenantSlug: tenantId, userId, ...over });
const authorA = (over: Partial<RequestContext> = {}) => ctx(TA, 'OWNER', USERS.authorA, over);
const reviewerA = () => ctx(TA, 'ADMIN', USERS.reviewerA);
const authorB = (over: Partial<RequestContext> = {}) => ctx(TB, 'OWNER', USERS.authorB, over);

// A version that uses memory names `recall_memory` (Step 5): the helper adds
// it wherever a test asks for memory, so each test says only what it is about.
const usesMemory = (over: Partial<AgentProfileVersionInput>) => over.memory !== undefined && over.memory.mode !== 'OFF';
const version = (over: Partial<AgentProfileVersionInput> = {}): AgentProfileVersionInput => ({
    instructions: 'Answer questions about the open risks.',
    toolNames: usesMemory(over) ? ['list_risks', 'recall_memory'] : ['list_risks'],
    skillRefs: [],
    modelTier: 'balanced',
    effort: 'medium',
    maxTurns: 10,
    outputKind: 'ANSWER_ONLY',
    allowedTriggers: ['TEST_RUN', 'ASK'],
    ...over,
});

async function refusalOf(p: Promise<unknown>): Promise<{ reason: string; details: Record<string, unknown> } | 'NO_REFUSAL'> {
    try {
        await p;
    } catch (err) {
        const details = ((err as { details?: Record<string, unknown> }).details ?? {}) as Record<string, unknown>;
        return { reason: typeof details.reason === 'string' ? details.reason : `THREW:${(err as Error).message}`, details };
    }
    return 'NO_REFUSAL';
}

async function cleanup(): Promise<void> {
    const tenants = [TA, TB];
    await prisma.agentProfileVersion.deleteMany({ where: { tenantId: { in: tenants } } }).catch(() => {});
    await prisma.agentProfile.deleteMany({ where: { tenantId: { in: tenants } } }).catch(() => {});
    await prisma.registeredAgentTool.deleteMany({ where: { tenantId: { in: tenants } } }).catch(() => {});
    await prisma.tenantSecuritySettings.deleteMany({ where: { tenantId: { in: tenants } } }).catch(() => {});
    await deleteAuditRowsForTenants(prisma, tenants).catch(() => {});
    await prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
        await tx.$executeRawUnsafe(`DELETE FROM "RegisteredAgent" WHERE "tenantId" = ANY($1::text[])`, tenants);
        await tx.$executeRawUnsafe(`DELETE FROM "AiSystem" WHERE "tenantId" = ANY($1::text[])`, tenants);
        await tx.$executeRawUnsafe(`DELETE FROM "TenantMembership" WHERE "tenantId" = ANY($1::text[])`, tenants);
    });
    await prisma.tenant.deleteMany({ where: { id: { in: tenants } } });
    await prisma.user.deleteMany({ where: { id: { in: Object.values(USERS) } } });
}

describeFn('a profile version\'s memory settings (real DB)', () => {
    beforeAll(async () => {
        await prisma.$connect();
        await cleanup();
        for (const t of [TA, TB]) await createTenantWithDek({ id: t, name: t, slug: t });
        const member = async (tenantId: string, id: string, role: Role) => {
            const email = `${id}@example.test`;
            await prisma.user.create({ data: { id, email, emailHash: hashForLookup(email) } });
            await prisma.tenantMembership.create({ data: { tenantId, userId: id, role, status: 'ACTIVE' } });
        };
        await member(TA, USERS.authorA, 'OWNER');
        await member(TA, USERS.reviewerA, 'ADMIN');
        await member(TB, USERS.authorB, 'OWNER');
        const agent = async (tenantId: string, id: string, owner: string) => {
            const sys = await prisma.aiSystem.create({ data: { tenantId, name: `sys-${id}` } });
            await prisma.registeredAgent.create({
                data: {
                    id,
                    tenantId,
                    aiSystemId: sys.id,
                    name: `agent ${id}`,
                    autonomyLevel: 2,
                    dataAccessScope: 'READ_TENANT_DATA',
                    reversibility: 'REVERSIBLE',
                    provenance: 'FIRST_PARTY',
                    ownerUserId: owner,
                    status: 'ACTIVE',
                },
            });
            for (const toolName of ['list_risks', 'recall_memory']) {
                await prisma.registeredAgentTool.create({ data: { tenantId, agentId: id, toolName, grantedByUserId: owner } });
            }
        };
        await agent(TA, AGENTS.refusals, USERS.authorA);
        await agent(TA, AGENTS.approved, USERS.authorA);
        await agent(TB, AGENTS.b, USERS.authorB);
    });

    afterAll(async () => {
        await cleanup();
        await prisma.$disconnect();
    });

    const REMEMBERS = { mode: 'RECALL_AND_REMEMBER', retentionDays: 90, categories: ['OUTCOME', 'FACT'] };

    it('each mode saves in canonical form; a broken setting is refused BY NAME and nothing is stored', async () => {
        const before = await prisma.agentProfileVersion.count({ where: { tenantId: TA } });
        for (const [memory, reason] of [
            [{ mode: 'ALWAYS' }, 'MEMORY_MODE_UNKNOWN'],
            [{ mode: 'RECALL_AND_REMEMBER', categories: ['FACT'] }, 'MEMORY_RETENTION_REQUIRED'],
            [{ mode: 'RECALL_AND_REMEMBER', retentionDays: 45, categories: ['FACT'] }, 'MEMORY_RETENTION_NOT_ON_LADDER'],
            [{ mode: 'RECALL', retentionDays: 30, categories: ['FACT'] }, 'MEMORY_RETENTION_WITHOUT_REMEMBER'],
            [{ mode: 'RECALL', categories: [] }, 'MEMORY_CATEGORIES_REQUIRED'],
            [{ mode: 'RECALL', categories: ['HEALTH'] }, 'MEMORY_CATEGORY_UNKNOWN'],
            [{ mode: 'OFF', categories: ['FACT'] }, 'MEMORY_CATEGORIES_WITHOUT_MEMORY'],
        ] as const) {
            expect(
                await refusalOf(createAgentProfile(authorA(), AGENTS.refusals, version({ memory: memory as AgentProfileVersionInput['memory'] }))),
            ).toMatchObject({ reason });
        }
        // The mode and the tools agree (Step 5), refused by name both ways.
        expect(
            await refusalOf(
                createAgentProfile(authorA(), AGENTS.refusals, { ...version({ memory: { mode: 'RECALL', categories: ['FACT'] } }), toolNames: ['list_risks'] }),
            ),
        ).toMatchObject({ reason: 'MEMORY_RECALL_TOOL_REQUIRED' });
        expect(
            await refusalOf(createAgentProfile(authorA(), AGENTS.refusals, version({ toolNames: ['list_risks', 'recall_memory'] }))),
        ).toMatchObject({ reason: 'MEMORY_RECALL_TOOL_WITHOUT_RECALL' });
        expect(await prisma.agentProfileVersion.count({ where: { tenantId: TA } })).toBe(before);
        // A field the setting does not have is a 400 at the schema.
        expect(AgentProfileVersionSchema.safeParse(version({ memory: { mode: 'RECALL', ceiling: 5 } as never })).success).toBe(false);

        await createAgentProfile(authorA(), AGENTS.refusals, version());
        await createAgentProfileVersion(authorA(), AGENTS.refusals, version({ memory: { mode: 'RECALL', categories: ['PROCEDURE'] } }));
        await createAgentProfileVersion(authorA(), AGENTS.refusals, version({ memory: REMEMBERS }));
        const stored = await prisma.agentProfileVersion.findMany({
            where: { tenantId: TA, profile: { agentId: AGENTS.refusals } },
            orderBy: { version: 'asc' },
            select: { memoryMode: true, memoryRetentionDays: true, memoryCategories: true },
        });
        expect(stored).toEqual([
            { memoryMode: 'OFF', memoryRetentionDays: null, memoryCategories: [] },
            { memoryMode: 'RECALL', memoryRetentionDays: null, memoryCategories: ['PROCEDURE'] },
            { memoryMode: 'RECALL_AND_REMEMBER', memoryRetentionDays: 90, memoryCategories: ['FACT', 'OUTCOME'] },
        ]);
    });

    it('the CHECK holds the shape for every writer', async () => {
        const row = await prisma.agentProfileVersion.findFirstOrThrow({
            where: { tenantId: TA, profile: { agentId: AGENTS.refusals }, status: 'DRAFT' },
            select: { id: true },
        });
        const raw = (set: string, ...values: unknown[]) =>
            prisma.$transaction(async (tx) => {
                await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
                await tx.$executeRawUnsafe(`UPDATE "AgentProfileVersion" SET ${set} WHERE "id" = $1`, row.id, ...values);
            });
        for (const [set, values] of [
            [`"memoryMode" = 'SOMETIMES'`, []],
            [`"memoryRetentionDays" = 45`, []],
            [`"memoryMode" = 'RECALL', "memoryRetentionDays" = 30`, []],
            [`"memoryMode" = 'RECALL_AND_REMEMBER', "memoryRetentionDays" = NULL`, []],
            [`"memoryCategories" = ARRAY['HEALTH']`, []],
            [`"memoryMode" = 'RECALL', "memoryRetentionDays" = NULL, "memoryCategories" = ARRAY[]::text[]`, []],
            [`"memoryMode" = 'OFF', "memoryRetentionDays" = NULL, "memoryCategories" = ARRAY['FACT']`, []],
        ] as const) {
            await expect(raw(set, ...values)).rejects.toThrow(/AgentProfileVersion_memory_shape/);
        }
        // Positive control: a well-formed setting passes the CHECK.
        await raw(`"memoryMode" = 'RECALL', "memoryRetentionDays" = NULL, "memoryCategories" = ARRAY['FACT']`);
    });

    it('approval re-checks and audits it; the approver sees it; the resolver compiles it; the hash does not cover it', async () => {
        const created = await createAgentProfile(authorA(), AGENTS.approved, version({ memory: REMEMBERS }));
        expect(created.instructionsHash).toBe(profileContentHash('Answer questions about the open risks.', null, null));
        await submitAgentProfileVersion(authorA(), AGENTS.approved, 1);
        const view = await getAgentProfile(reviewerA(), AGENTS.approved);
        expect(view.versions[0].memory).toEqual({ mode: 'RECALL_AND_REMEMBER', retentionDays: 90, categories: ['FACT', 'OUTCOME'] });
        // The workspace switch is off by default, and the view says so.
        expect(view.workspaceMemoryEnabled).toBe(false);
        await approveAgentProfileVersion(reviewerA(), AGENTS.approved, 1, { instructionsHash: created.instructionsHash });
        const [audit] = await prisma.auditLog.findMany({
            where: { tenantId: TA, entityId: created.versionId, action: 'AGENT_PROFILE_APPROVED' },
            select: { detailsJson: true },
        });
        expect((audit.detailsJson as { after: Record<string, unknown> }).after.memory).toEqual({
            mode: 'RECALL_AND_REMEMBER',
            retentionDays: 90,
            categories: ['FACT', 'OUTCOME'],
        });

        const { def } = await resolveRunDefinition(authorA({ agentId: AGENTS.approved }), profileRunKey(created.profileId, 1), { trigger: 'ASK' });
        expect(def.profile?.memory).toEqual({ mode: 'RECALL_AND_REMEMBER', retentionDays: 90, categories: ['FACT', 'OUTCOME'] });
    });

    it('a version with memory off compiles exactly as before: no memory in the definition', async () => {
        const off = await prisma.agentProfile.findFirstOrThrow({ where: { tenantId: TA, agentId: AGENTS.refusals }, select: { id: true } });
        // A fresh version with memory off, through approval.
        const v = await createAgentProfileVersion(authorA(), AGENTS.refusals, version());
        await submitAgentProfileVersion(authorA(), AGENTS.refusals, v.version);
        await approveAgentProfileVersion(reviewerA(), AGENTS.refusals, v.version, { instructionsHash: v.instructionsHash });
        const { def } = await resolveRunDefinition(authorA({ agentId: AGENTS.refusals }), profileRunKey(off.id, v.version), { trigger: 'ASK' });
        expect(def.profile).toBeDefined();
        expect('memory' in (def.profile ?? {})).toBe(false);
    });

    it('approval refuses a stored setting this build would not have written', async () => {
        const v = await createAgentProfileVersion(authorA(), AGENTS.approved, version({ memory: { mode: 'RECALL', categories: ['FACT', 'OUTCOME'] } }));
        await submitAgentProfileVersion(authorA(), AGENTS.approved, v.version);
        // Out of canonical order, which the CHECK admits and the writer never stores.
        await prisma.$transaction(async (tx) => {
            await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
            await tx.$executeRawUnsafe(
                `UPDATE "AgentProfileVersion" SET "memoryCategories" = ARRAY['OUTCOME', 'FACT'] WHERE "id" = $1`,
                v.versionId,
            );
        });
        expect(
            await refusalOf(approveAgentProfileVersion(reviewerA(), AGENTS.approved, v.version, { instructionsHash: v.instructionsHash })),
        ).toMatchObject({ reason: 'MEMORY_SETTINGS_UNREADABLE' });
        expect((await prisma.agentProfileVersion.findUniqueOrThrow({ where: { id: v.versionId }, select: { status: true } })).status).toBe('SUBMITTED');
    });

    it('the database freezes an approved version\'s memory settings for every role', async () => {
        const row = await prisma.agentProfileVersion.findFirstOrThrow({
            where: { tenantId: TA, profile: { agentId: AGENTS.approved }, version: 1 },
            select: { id: true, status: true },
        });
        expect(row.status).toBe('APPROVED');
        for (const set of [
            `"memoryMode" = 'OFF', "memoryRetentionDays" = NULL, "memoryCategories" = ARRAY[]::text[]`,
            `"memoryRetentionDays" = 365`,
            `"memoryCategories" = ARRAY['FACT']`,
        ]) {
            await expect(
                prisma.$executeRawUnsafe(`UPDATE "AgentProfileVersion" SET ${set} WHERE "id" = $1`, row.id),
            ).rejects.toThrow(/IMMUTABLE_AGENT_PROFILE_VERSION/);
        }
    });

    it('the workspace switch is an owner\'s oversight setting, and the view follows it per tenant', async () => {
        await setAgentOversightSettings(authorA(), { agentMemoryEnabled: true });
        expect((await getAgentProfile(reviewerA(), AGENTS.approved)).workspaceMemoryEnabled).toBe(true);
        // Tenant B's switch is its own, and still off.
        expect((await getAgentProfile(authorB(), AGENTS.b)).workspaceMemoryEnabled).toBe(false);
        // An ADMIN does not hold the owner's key.
        expect(await refusalOf(setAgentOversightSettings(reviewerA(), { agentMemoryEnabled: false }))).toMatchObject({
            reason: 'AGENT_OVERSIGHT_IS_OWNER_TIER',
        });
        await setAgentOversightSettings(authorA(), { agentMemoryEnabled: false });
        expect((await getAgentProfile(reviewerA(), AGENTS.approved)).workspaceMemoryEnabled).toBe(false);
    });

    it('another tenant never reads or resolves this tenant\'s settings', async () => {
        const a = await prisma.agentProfile.findFirstOrThrow({ where: { tenantId: TA, agentId: AGENTS.approved }, select: { id: true } });
        expect(
            await refusalOf(resolveRunDefinition(authorB({ agentId: AGENTS.b }), profileRunKey(a.id, 1), { trigger: 'ASK' })),
        ).toMatchObject({ reason: 'PROFILE_NOT_FOUND' });
    });
});
