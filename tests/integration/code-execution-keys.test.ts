/**
 * THE FOUR KEYS TO `run_code` (agent code execution, Step 4,
 * `docs/agent-code-execution-design.md`, "Who may use it: four keys and a
 * brake"), through the real usecases and the real database.
 *
 * The step's "done when": each refusal is named and tested, and the census of
 * the switch's writers has exactly one entry (the census is
 * `tests/guards/code-execution-switch-single-writer.test.ts`; this suite proves
 * the writer's own refusals and its audit row). Each key, off, refuses by name:
 *
 *   1. the deployment veto            CODE_EXECUTION_OFF, whatever the workspace says
 *   2. the workspace switch           CODE_EXECUTION_OFF at the grant, save, approval and start
 *   3. the register grant             TOOL_NOT_GRANTED at save
 *   4. the profile's engine           PROFILE_CODE_NOT_RUNNABLE where it runs no code
 *                                     (since Step 7 every engine that runs a profile runs
 *                                     code, so this is the brake a revert of a flip restores;
 *                                     its refusal is tested in the unit suite)
 *
 * and off keeps the set-up: an existing grant and an approved version stay, and
 * revoking always works. Another workspace is never affected. The brake and the
 * call itself are `tests/integration/code-execution-run-code.test.ts`.
 *
 * The env is mocked at its boundary (profiles on, the code-execution override
 * controlled per test); the usecases, the reader and the database are real.
 */
let mockCodeSwitch: string | undefined;
// The billing mode, read once at module load in production; SELFHOSTED (every
// workspace ENTERPRISE) unless a case says SaaS (D-CX-7, Step 6).
let mockBillingMode: 'SAAS' | 'SELFHOSTED' = 'SELFHOSTED';
jest.mock('@/lib/billing/billing-mode', () => ({
    getBillingMode: () => mockBillingMode,
}));
jest.mock('@/env', () => {
    const actual = jest.requireActual('@/env') as { env: Record<string, unknown> };
    return {
        env: new Proxy(actual.env, {
            get: (target, key) => {
                if (key === 'AGENT_PROFILES') return '1';
                if (key === 'AGENT_CODE_EXECUTION') return mockCodeSwitch;
                return Reflect.get(target, key);
            },
        }),
    };
});

import { randomUUID } from 'crypto';
import { PrismaClient, type Role } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';

import { DB_URL, DB_AVAILABLE } from './db-helper';
import { hashForLookup } from '@/lib/security/encryption';
import { createTenantWithDek } from '@/lib/security/tenant-key-manager';
import { getCodeExecutionSwitch, setCodeExecutionSwitch } from '@/app-layer/usecases/code-execution-switch';
import { grantAgentTool, listAgentTools, revokeAgentTool } from '@/app-layer/usecases/agent-tool-exposure';
import {
    approveAgentProfileVersion,
    createAgentProfile,
    createAgentProfileVersion,
    getAgentProfile,
    submitAgentProfileVersion,
} from '@/app-layer/usecases/agent-profiles';
import { resolveRunDefinition } from '@/app-layer/usecases/agent-profile-runs';
import type { AgentProfileVersionInput } from '@/app-layer/schemas/agent-profile.schemas';
import { profileRunKey } from '@/lib/agentic/agent-profile';
import { codeExecutionDecisionFor } from '@/lib/agentic/agent-switches-policy';
import type { RequestContext } from '@/app-layer/types';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { TENANT_TX_OPTIONS } from '@/lib/db/concurrency-limits';

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: DB_URL }), transactionOptions: TENANT_TX_OPTIONS });
const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(180_000);

const SUITE = `cxk-${randomUUID().slice(0, 8)}`;
const TA = `ta-${SUITE}`;
const TB = `tb-${SUITE}`;
const USERS = { ownerA: `ua-owner-${SUITE}`, adminA: `ua-admin-${SUITE}`, ownerB: `ub-owner-${SUITE}` };
const AGENTS = { coder: `ag-coder-${SUITE}`, plain: `ag-plain-${SUITE}`, metadata: `ag-meta-${SUITE}`, b: `ag-b-${SUITE}` };

const ctx = (tenantId: string, role: Role, userId: string, over: Partial<RequestContext> = {}): RequestContext =>
    makeRequestContext(role, { tenantId, tenantSlug: tenantId, userId, ...over });
const ownerA = (over: Partial<RequestContext> = {}) => ctx(TA, 'OWNER', USERS.ownerA, over);
const adminA = () => ctx(TA, 'ADMIN', USERS.adminA);
const ownerB = () => ctx(TB, 'OWNER', USERS.ownerB);

const version = (over: Partial<AgentProfileVersionInput> = {}): AgentProfileVersionInput => ({
    instructions: 'Summarise the open risks exactly, computing the totals with a program.',
    toolNames: ['list_risks', 'run_code'],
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

const switchRow = (tenantId: string) =>
    prisma.tenantSecuritySettings.findUnique({ where: { tenantId }, select: { codeExecutionEnabled: true } });
const switchAudits = (tenantId: string) =>
    prisma.auditLog.findMany({ where: { tenantId, action: 'CODE_EXECUTION_SWITCH_CHANGED' }, orderBy: { createdAt: 'asc' } });
const grants = (agentId: string) =>
    prisma.registeredAgentTool.findMany({ where: { agentId }, select: { toolName: true }, orderBy: { toolName: 'asc' } });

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

describeFn('the four keys to run_code (real DB)', () => {
    beforeAll(async () => {
        mockCodeSwitch = undefined;
        await prisma.$connect();
        await cleanup();
        for (const t of [TA, TB]) await createTenantWithDek({ id: t, name: t, slug: t });
        const member = async (tenantId: string, id: string, role: Role) => {
            const email = `${id}@example.test`;
            await prisma.user.create({ data: { id, email, emailHash: hashForLookup(email) } });
            await prisma.tenantMembership.create({ data: { tenantId, userId: id, role, status: 'ACTIVE' } });
        };
        await member(TA, USERS.ownerA, 'OWNER');
        await member(TA, USERS.adminA, 'ADMIN');
        await member(TB, USERS.ownerB, 'OWNER');
        const agent = async (tenantId: string, id: string, owner: string, dataAccessScope: 'READ_TENANT_DATA' | 'READ_METADATA') => {
            const sys = await prisma.aiSystem.create({ data: { tenantId, name: `sys-${id}` } });
            await prisma.registeredAgent.create({
                data: {
                    id,
                    tenantId,
                    aiSystemId: sys.id,
                    name: `agent ${id}`,
                    autonomyLevel: 2,
                    dataAccessScope,
                    reversibility: 'REVERSIBLE',
                    provenance: 'FIRST_PARTY',
                    ownerUserId: owner,
                    status: 'ACTIVE',
                },
            });
            await prisma.registeredAgentTool.create({ data: { tenantId, agentId: id, toolName: 'list_risks', grantedByUserId: owner } });
        };
        await agent(TA, AGENTS.coder, USERS.ownerA, 'READ_TENANT_DATA');
        await agent(TA, AGENTS.plain, USERS.ownerA, 'READ_TENANT_DATA');
        await agent(TA, AGENTS.metadata, USERS.ownerA, 'READ_METADATA');
        await agent(TB, AGENTS.b, USERS.ownerB, 'READ_TENANT_DATA');
    });

    beforeEach(() => {
        mockCodeSwitch = undefined;
    });

    afterAll(async () => {
        mockCodeSwitch = undefined;
        await cleanup();
        await prisma.$disconnect();
    });

    describe('the switch has one writer: an owner, in person, audited', () => {
        it('an admin, an API key, an agent and a job are each refused by name, and nothing is written', async () => {
            expect(await refusalOf(setCodeExecutionSwitch(adminA(), true))).toMatchObject({ reason: 'CODE_EXECUTION_SWITCH_IS_OWNER_TIER' });
            for (const over of [{ apiKeyId: 'key-1' }, { agentId: AGENTS.coder }, { actorType: 'JOB' as const }]) {
                expect(await refusalOf(setCodeExecutionSwitch(ownerA(over), true))).toMatchObject({
                    reason: 'CODE_EXECUTION_SWITCH_NOT_A_PERSON',
                });
            }
            expect(await switchRow(TA)).toBeNull();
            expect(await switchAudits(TA)).toHaveLength(0);
            // Every admin reads where it stands.
            expect(await getCodeExecutionSwitch(adminA())).toEqual({
                enabled: false,
                deployment: 'UNSET',
                planIncludes: true,
                effective: { on: false, basis: 'WORKSPACE_OFF' },
            });
        });

        it('an owner turns it on and off; each change is one audit row naming before, after and the override', async () => {
            const on = await setCodeExecutionSwitch(ownerA(), true);
            expect(on).toEqual({ enabled: true, deployment: 'UNSET', planIncludes: true, effective: { on: true, basis: 'WORKSPACE_ON' } });
            expect(await switchRow(TA)).toEqual({ codeExecutionEnabled: true });
            // The same answer again writes nothing.
            await setCodeExecutionSwitch(ownerA(), true);
            const audits = await switchAudits(TA);
            expect(audits).toHaveLength(1);
            expect(audits[0].entityId).toBe(TA);
            expect(audits[0].userId).toBe(USERS.ownerA);
            expect(JSON.stringify(audits[0].detailsJson)).toContain('"category":"access"');

            await setCodeExecutionSwitch(ownerA(), false);
            expect(await switchAudits(TA)).toHaveLength(2);
            expect((await codeExecutionDecisionFor({ tenantId: TA })).on).toBe(false);
        });

        it("another workspace's switch is its own", async () => {
            await setCodeExecutionSwitch(ownerA(), true);
            expect(await codeExecutionDecisionFor({ tenantId: TA })).toEqual({ on: true, basis: 'WORKSPACE_ON' });
            expect(await codeExecutionDecisionFor({ tenantId: TB })).toEqual({ on: false, basis: 'WORKSPACE_OFF' });
            expect(await codeExecutionDecisionFor({ tenantSlug: TB })).toEqual({ on: false, basis: 'WORKSPACE_OFF' });
            await setCodeExecutionSwitch(ownerA(), false);
        });

        it('the operator overrides it both ways; a stored choice stays for when the override is lifted', async () => {
            await setCodeExecutionSwitch(ownerA(), true);
            mockCodeSwitch = '0';
            expect(await codeExecutionDecisionFor({ tenantId: TA })).toEqual({ on: false, basis: 'DEPLOYMENT_OFF' });
            mockCodeSwitch = '1';
            expect(await codeExecutionDecisionFor({ tenantId: TB })).toEqual({ on: true, basis: 'DEPLOYMENT_ON' });
            // A toggle the operator overrides is still recorded, with the override.
            await setCodeExecutionSwitch(ownerA(), false);
            expect(await getCodeExecutionSwitch(ownerA())).toEqual({
                enabled: false,
                deployment: 'ON',
                planIncludes: true,
                effective: { on: true, basis: 'DEPLOYMENT_ON' },
            });
            mockCodeSwitch = undefined;
            expect((await codeExecutionDecisionFor({ tenantId: TA })).on).toBe(false);
        });
    });

    describe('the plan (D-CX-7: Pro and Enterprise)', () => {
        afterEach(async () => {
            mockBillingMode = 'SELFHOSTED';
            mockCodeSwitch = undefined;
            await prisma.billingAccount.deleteMany({ where: { tenantId: { in: [TA, TB] } } });
            await prisma.tenantSecuritySettings.updateMany({ where: { tenantId: { in: [TA, TB] } }, data: { codeExecutionEnabled: false } });
        });

        const account = (tenantId: string, plan: 'FREE' | 'TRIAL' | 'PRO' | 'ENTERPRISE') =>
            prisma.billingAccount.upsert({
                where: { tenantId },
                create: { tenantId, plan, stripeCustomerId: `cus_${tenantId}` },
                update: { plan },
            });

        it('self-hosted is Enterprise: the workspace decides, with no billing account read', async () => {
            expect((await getCodeExecutionSwitch(ownerA())).planIncludes).toBe(true);
        });

        it.each(['FREE', 'TRIAL'] as const)('a SaaS workspace on %s is off by its plan, and turning it on is refused', async (plan) => {
            mockBillingMode = 'SAAS';
            await account(TA, plan);
            expect(await codeExecutionDecisionFor({ tenantId: TA })).toEqual({ on: false, basis: 'PLAN_EXCLUDES' });
            expect(await refusalOf(setCodeExecutionSwitch(ownerA(), true))).toMatchObject({ reason: 'CODE_EXECUTION_NOT_ENTITLED' });
            expect(await switchRow(TA)).not.toEqual({ codeExecutionEnabled: true });
            // The operator's ON does not give it to a plan that does not include it.
            mockCodeSwitch = '1';
            expect(await codeExecutionDecisionFor({ tenantId: TA })).toEqual({ on: false, basis: 'PLAN_EXCLUDES' });
        });

        it('a SaaS workspace with no billing account is FREE, and is off', async () => {
            mockBillingMode = 'SAAS';
            expect(await codeExecutionDecisionFor({ tenantSlug: TB })).toEqual({ on: false, basis: 'PLAN_EXCLUDES' });
        });

        it.each(['PRO', 'ENTERPRISE'] as const)('a SaaS workspace on %s decides for itself', async (plan) => {
            mockBillingMode = 'SAAS';
            await account(TA, plan);
            expect(await codeExecutionDecisionFor({ tenantId: TA })).toEqual({ on: false, basis: 'WORKSPACE_OFF' });
            expect((await setCodeExecutionSwitch(ownerA(), true)).effective).toEqual({ on: true, basis: 'WORKSPACE_ON' });
        });

        it('a workspace that moved to a smaller plan is off, and can still turn its stored choice off', async () => {
            mockBillingMode = 'SAAS';
            await account(TA, 'PRO');
            await setCodeExecutionSwitch(ownerA(), true);
            await account(TA, 'FREE');
            expect(await codeExecutionDecisionFor({ tenantId: TA })).toEqual({ on: false, basis: 'PLAN_EXCLUDES' });
            // Every surface that asks the switch refuses by the plan's name.
            expect(await refusalOf(grantAgentTool(ownerA(), AGENTS.coder, { toolName: 'run_code' }))).toMatchObject({
                reason: 'CODE_EXECUTION_OFF',
                details: { basis: 'PLAN_EXCLUDES' },
            });
            expect((await setCodeExecutionSwitch(ownerA(), false)).enabled).toBe(false);
        });

        it('the operator\'s veto still comes first', async () => {
            mockBillingMode = 'SAAS';
            await account(TA, 'PRO');
            mockCodeSwitch = '0';
            expect(await codeExecutionDecisionFor({ tenantId: TA })).toEqual({ on: false, basis: 'DEPLOYMENT_OFF' });
        });
    });

    describe('key 3, the grant', () => {
        it('while the switch is off, run_code is neither offered nor grantable', async () => {
            const view = await listAgentTools(ownerA(), AGENTS.coder);
            expect(view.available).not.toContain('run_code');
            expect(await refusalOf(grantAgentTool(ownerA(), AGENTS.coder, { toolName: 'run_code' }))).toMatchObject({
                reason: 'CODE_EXECUTION_OFF',
                details: { basis: 'WORKSPACE_OFF' },
            });
            mockCodeSwitch = 'no';
            expect(await refusalOf(grantAgentTool(ownerA(), AGENTS.coder, { toolName: 'run_code' }))).toMatchObject({
                reason: 'CODE_EXECUTION_OFF',
                details: { basis: 'DEPLOYMENT_OFF' },
            });
            expect((await grants(AGENTS.coder)).map((g) => g.toolName)).toEqual(['list_risks']);
        });

        it('switched on, it is offered and granted as a read tool; an agent limited to metadata is refused it', async () => {
            await setCodeExecutionSwitch(ownerA(), true);
            const view = await listAgentTools(ownerA(), AGENTS.coder);
            expect(view.available).toContain('run_code');
            await grantAgentTool(ownerA(), AGENTS.coder, { toolName: 'run_code' });
            expect((await grants(AGENTS.coder)).map((g) => g.toolName)).toEqual(['list_risks', 'run_code']);
            // The read class's data reach (owner decision 2026-12-20).
            const meta = await refusalOf(grantAgentTool(ownerA(), AGENTS.metadata, { toolName: 'run_code' }));
            expect(meta).not.toBe('NO_REFUSAL');
            expect(meta).not.toMatchObject({ reason: 'CODE_EXECUTION_OFF' });
            expect((await grants(AGENTS.metadata)).map((g) => g.toolName)).toEqual(['list_risks']);
            // Another workspace, whose owner chose nothing, still cannot grant it.
            expect(await refusalOf(grantAgentTool(ownerB(), AGENTS.b, { toolName: 'run_code' }))).toMatchObject({
                reason: 'CODE_EXECUTION_OFF',
            });
        });
    });

    describe('key 4, the profile, and admission', () => {
        it('a version naming run_code without the grant is refused by name', async () => {
            expect(await refusalOf(createAgentProfile(ownerA(), AGENTS.plain, version()))).toMatchObject({
                reason: 'TOOL_NOT_GRANTED',
            });
        });

        it('while the switch is off, a save is refused by name and nothing is stored', async () => {
            await setCodeExecutionSwitch(ownerA(), false);
            const before = await prisma.agentProfileVersion.count({ where: { tenantId: TA } });
            expect(await refusalOf(createAgentProfile(ownerA(), AGENTS.coder, version()))).toMatchObject({
                reason: 'CODE_EXECUTION_OFF',
            });
            expect(await prisma.agentProfileVersion.count({ where: { tenantId: TA } })).toBe(before);
            // The grant made while it was on stays: off keeps the set-up.
            expect((await grants(AGENTS.coder)).map((g) => g.toolName)).toContain('run_code');
            // A version not naming the tool is unaffected.
            await createAgentProfile(ownerA(), AGENTS.plain, version({ toolNames: ['list_risks'] }));
        });

        it("where the workspace's profiles run on Managed Agents, run_code is offered too (Step 7)", async () => {
            await setCodeExecutionSwitch(ownerA(), true);
            await prisma.tenantSecuritySettings.update({ where: { tenantId: TA }, data: { agentDriver: 'MANAGED_AGENTS' } });
            try {
                const view = await getAgentProfile(ownerA(), AGENTS.coder);
                expect(view.options.tools).toContain('run_code');
                expect(view.options.codeExecution).toEqual({ offered: true, reason: null });
            } finally {
                await prisma.tenantSecuritySettings.update({ where: { tenantId: TA }, data: { agentDriver: 'STATIC' } });
            }
        });

        it('with every key on it saves and is approved; off again, approval and the start are refused, and the version stays', async () => {
            await setCodeExecutionSwitch(ownerA(), true);
            const view = await getAgentProfile(ownerA(), AGENTS.coder);
            expect(view.options.tools).toContain('run_code');
            expect(view.options.codeExecution).toEqual({ offered: true, reason: null });

            const created = await createAgentProfile(ownerA(), AGENTS.coder, version());
            await submitAgentProfileVersion(ownerA(), AGENTS.coder, 1);
            await approveAgentProfileVersion(adminA(), AGENTS.coder, 1, { instructionsHash: created.instructionsHash });
            const { def } = await resolveRunDefinition(ownerA({ agentId: AGENTS.coder }), profileRunKey(created.profileId, 1), { trigger: 'ASK' });
            expect(def.profile?.toolNames).toContain('run_code');

            // A second version waits for approval; the owner turns the switch off.
            await createAgentProfileVersion(ownerA(), AGENTS.coder, version({ maxTurns: 12 }));
            await submitAgentProfileVersion(ownerA(), AGENTS.coder, 2);
            const v2 = await prisma.agentProfileVersion.findFirstOrThrow({
                where: { tenantId: TA, profileId: created.profileId, version: 2 },
                select: { instructionsHash: true },
            });
            await setCodeExecutionSwitch(ownerA(), false);
            expect(
                await refusalOf(approveAgentProfileVersion(adminA(), AGENTS.coder, 2, { instructionsHash: v2.instructionsHash })),
            ).toMatchObject({ reason: 'CODE_EXECUTION_OFF' });
            expect(
                await refusalOf(resolveRunDefinition(ownerA({ agentId: AGENTS.coder }), profileRunKey(created.profileId, 1), { trigger: 'ASK' })),
            ).toMatchObject({ reason: 'CODE_EXECUTION_OFF' });
            // Kept: version 1 is still the approved one, version 2 still waits.
            const stored = await prisma.agentProfileVersion.findMany({
                where: { tenantId: TA, profileId: created.profileId },
                orderBy: { version: 'asc' },
                select: { status: true },
            });
            expect(stored.map((r) => r.status)).toEqual(['APPROVED', 'SUBMITTED']);

            // On again: the same version starts, untouched.
            await setCodeExecutionSwitch(ownerA(), true);
            await resolveRunDefinition(ownerA({ agentId: AGENTS.coder }), profileRunKey(created.profileId, 1), { trigger: 'ASK' });
        });

        it('revoking the grant is allowed while the switch is off', async () => {
            await setCodeExecutionSwitch(ownerA(), false);
            await revokeAgentTool(ownerA(), AGENTS.coder, 'run_code');
            expect((await grants(AGENTS.coder)).map((g) => g.toolName)).toEqual(['list_risks']);
        });
    });
});
