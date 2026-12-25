/**
 * P11.3c — THE LIGHTWEIGHT AGENT BUILDER, through the real usecases and the
 * real database (Inflect Business, U25).
 *
 * The builder's own decisions are unit-tested with the register mocked. This
 * runs the register's REAL acts under the builder, in a workspace whose
 * organization holds CRM alone (EXPLICIT: ERP, GRC and Audit are off), so
 * the half that only exists in the database is proved:
 *
 *   - BUILDING registers the agent and its EU AI Act entry, grants each CRM
 *     tool through the register's grant, and writes and submits version 1,
 *     all with what the builder derived (autonomy, data scope) and the
 *     person's own classification;
 *   - A SECOND CLICK with the same name makes no second agent;
 *   - FOUR EYES: the author cannot approve their own version; a second person
 *     can, naming the hash they read;
 *   - the agent is then RISK-ASSESSED and SWITCHED ON through the builder, and
 *     its next step follows each act;
 *   - an agent holding a legacy tool is the full register's: a 404 here;
 *   - a workspace WITHOUT CRM is offered no tool and cannot build.
 *
 * The profile switch is mocked at the env boundary, as the profile
 * integration tests do. Suite-unique ids keep it parallel-safe.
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
import { PrismaClient, Role } from '@prisma/client';

import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { createTenantWithDek } from '@/lib/security/tenant-key-manager';
import { resolveTenantContext } from '@/lib/tenant-context';
import type { RequestContext } from '@/app-layer/types';
import {
    approveBuilderAgentVersion,
    buildAgent,
    completeBuilderAgentRiskAssessment,
    getAgentBuilder,
    getBuilderAgent,
    getBuilderAgentRiskAssessment,
    saveBuilderAgentRiskAnswer,
    setBuilderAgentStatus,
} from '@/app-layer/usecases/agent-builder';
import { MCP_MODULE_PROPOSE_TOOL_NAMES, MCP_MODULE_READ_TOOL_NAMES } from '@/lib/mcp/tool-catalogue';

const assessmentFixture = require('../../prisma/fixtures/agent-risk-assessment.json') as {
    domains: Array<{ id: number; code: string; name: string; description: string; sortOrder: number }>;
    questions: Array<{
        id: string;
        domainId: number;
        criticality: string;
        text: string;
        guidance: string | null;
        mappings: { asi: string[]; imda: string[] };
    }>;
};

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);

const SUITE = randomUUID().slice(0, 8);
const ORG_A = `abl-a-${SUITE}`;
const ORG_B = `abl-b-${SUITE}`;
/** CRM alone: EXPLICIT policy, CRM granted, nothing else. */
const T1 = `abl-t1-${SUITE}`;
/** Flagged, but its organization holds no grant: CRM is off. */
const T2 = `abl-t2-${SUITE}`;
const TENANTS = [T1, T2];

const saved = process.env.MODULE_PREVIEW_CRM_TENANTS;
const orgId: Record<string, string> = {};
const user = { owner: '', admin: '', owner2: '' };
const state = { agentId: '', legacyAgentId: '' };

const CLASSIFICATION = {
    prohibitedPractice: null,
    isAnnexIProductSafetyComponent: false,
    annexIIIArea: null,
    transparencyCase: null,
};
const NAME = `Pipeline reviewer ${SUITE}`;
const INSTRUCTIONS = 'Read the open deals and report the open value per currency, never converted. Read only.';

async function ctxOf(tenantId: string, userId: string): Promise<RequestContext> {
    const t = await resolveTenantContext({ tenantId }, userId);
    return makeRequestContext(t.role, {
        requestId: randomUUID(),
        userId,
        tenantId: t.tenant.id,
        tenantSlug: t.tenant.slug,
        role: t.role,
        membershipRole: t.membership.role,
        permissions: t.permissions,
        appPermissions: t.appPermissions,
        heldModules: t.heldModules,
    });
}

async function reasonOf(p: Promise<unknown>): Promise<string> {
    try {
        await p;
    } catch (err) {
        const reason = (err as { details?: { reason?: unknown } }).details?.reason;
        return typeof reason === 'string' ? reason : `THREW:${(err as Error).message}`;
    }
    return 'NO_REFUSAL';
}

const buildInput = (over: Record<string, unknown> = {}) => ({
    name: NAME,
    templateKey: 'CRM:pipelineReview',
    classification: CLASSIFICATION,
    behaviour: {
        instructions: INSTRUCTIONS,
        toolNames: ['crm_list_deals', 'crm_get_sales_metrics'],
        allowedTriggers: ['ASK', 'TEST_RUN'],
    },
    ...over,
});

/**
 * The risk questionnaire's shared reference rows, upserted as the shipped seed
 * does (and as `agent-assessment-isolation` does): the deployment carries
 * them, so they are never cleared.
 */
async function seedAssessmentReference(): Promise<void> {
    for (const d of assessmentFixture.domains) {
        const data = { code: d.code, name: d.name, description: d.description, sortOrder: d.sortOrder };
        await prisma.agentAssessmentDomain.upsert({ where: { id: d.id }, update: data, create: { id: d.id, ...data } });
    }
    for (const q of assessmentFixture.questions) {
        const data = {
            domainId: q.domainId,
            text: q.text,
            guidance: q.guidance ?? null,
            mappingsJson: q.mappings,
            criticality: q.criticality,
        };
        await prisma.agentAssessmentQuestion.upsert({ where: { id: q.id }, update: data, create: { id: q.id, ...data } });
    }
}

beforeAll(async () => {
    process.env.MODULE_PREVIEW_CRM_TENANTS = TENANTS.join(',');
    await seedAssessmentReference();
    orgId[ORG_A] = (await prisma.organization.create({ data: { name: ORG_A, slug: ORG_A, modulePolicy: 'EXPLICIT' } })).id;
    orgId[ORG_B] = (await prisma.organization.create({ data: { name: ORG_B, slug: ORG_B } })).id;
    await prisma.organizationModuleGrant.create({ data: { organizationId: orgId[ORG_A], module: 'CRM' } });
    await createTenantWithDek({ id: T1, name: T1, slug: T1, organization: { connect: { id: orgId[ORG_A] } } });
    await createTenantWithDek({ id: T2, name: T2, slug: T2, organization: { connect: { id: orgId[ORG_B] } } });
    for (const k of Object.keys(user) as (keyof typeof user)[]) {
        const email = `abl-${k}-${SUITE}@example.test`;
        user[k] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: `ABL ${k}` } })).id;
    }
    await prisma.tenantMembership.createMany({
        data: [
            { tenantId: T1, userId: user.owner, role: Role.OWNER },
            { tenantId: T1, userId: user.admin, role: Role.ADMIN },
            { tenantId: T2, userId: user.owner2, role: Role.OWNER },
        ],
    });

    // An agent the full register set up over a legacy tool: never the builder's.
    const sys = await prisma.aiSystem.create({ data: { tenantId: T1, name: `legacy host ${SUITE}`, ownerUserId: user.owner } });
    const legacy = await prisma.registeredAgent.create({
        data: {
            tenantId: T1,
            aiSystemId: sys.id,
            name: `Legacy agent ${SUITE}`,
            autonomyLevel: 1,
            dataAccessScope: 'READ_TENANT_DATA',
            reversibility: 'REVERSIBLE',
            provenance: 'FIRST_PARTY',
            ownerUserId: user.owner,
        },
    });
    await prisma.registeredAgentTool.create({
        data: { tenantId: T1, agentId: legacy.id, toolName: 'list_controls', grantedByUserId: user.owner },
    });
    state.legacyAgentId = legacy.id;
});

afterAll(async () => {
    if (saved === undefined) delete process.env.MODULE_PREVIEW_CRM_TENANTS;
    else process.env.MODULE_PREVIEW_CRM_TENANTS = saved;
    const inTenants = { where: { tenantId: { in: TENANTS } } };
    await deleteAuditRowsForTenants(prisma, TENANTS);
    await prisma.agentRiskAssessmentAnswer.deleteMany(inTenants).catch(() => {});
    await prisma.agentRiskAssessment.deleteMany(inTenants).catch(() => {});
    await prisma.agentProfileVersion.deleteMany(inTenants).catch(() => {});
    await prisma.agentProfile.deleteMany(inTenants).catch(() => {});
    await prisma.registeredAgentTool.deleteMany(inTenants);
    await prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
        await tx.$executeRawUnsafe(`DELETE FROM "RegisteredAgent" WHERE "tenantId" = ANY($1::text[])`, TENANTS);
        await tx.$executeRawUnsafe(`DELETE FROM "AiSystem" WHERE "tenantId" = ANY($1::text[])`, TENANTS);
    });
    await prisma.tenant.updateMany({ where: { id: { in: TENANTS } }, data: { deletedAt: new Date() } });
    await prisma.tenantMembership.deleteMany(inTenants);
    await prisma.user.deleteMany({ where: { id: { in: TENANTS.map((t) => `sys_${t}`) } } });
    await prisma.tenant.deleteMany({ where: { id: { in: TENANTS } } });
    await prisma.organization.deleteMany({ where: { id: { in: Object.values(orgId) } } });
    const userIds = Object.values(user);
    await deleteAuditRowsForUsers(prisma, userIds);
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
});

describe('the agent builder in a CRM-only workspace', () => {
    it('offers CRM’s tools and templates, and shows no agent of the full register', async () => {
        const page = await getAgentBuilder(await ctxOf(T1, user.owner));
        expect(page.tools.every((t) => t.module === 'CRM')).toBe(true);
        expect(page.tools.filter((t) => t.capability === 'read').map((t) => t.name)).toEqual([
            ...MCP_MODULE_READ_TOOL_NAMES.CRM,
        ]);
        // P11.3c3b: the module's propose tools, now their brake is released.
        expect(page.tools.filter((t) => t.capability === 'propose').map((t) => t.name)).toEqual([
            ...MCP_MODULE_PROPOSE_TOOL_NAMES.CRM,
        ]);
        expect(page.templates.map((t) => t.key)).toEqual(['CRM:pipelineReview', 'CRM:salesBrief']);
        expect(page.agents.map((a) => a.id)).not.toContain(state.legacyAgentId);
    });

    it('builds: registers, grants the CRM tools and submits version 1, with what it derived', async () => {
        const owner = await ctxOf(T1, user.owner);
        const built = await buildAgent(owner, buildInput());
        state.agentId = built.agentId;
        expect(built.behaviour).toMatchObject({ version: 1, status: 'SUBMITTED' });

        const agent = await prisma.registeredAgent.findUniqueOrThrow({
            where: { id: built.agentId },
            select: { status: true, autonomyLevel: true, dataAccessScope: true, ownerUserId: true, aiSystemId: true },
        });
        expect(agent).toMatchObject({ status: 'DRAFT', autonomyLevel: 1, dataAccessScope: 'READ_TENANT_DATA', ownerUserId: user.owner });
        const sys = await prisma.aiSystem.findUniqueOrThrow({ where: { id: agent.aiSystemId! }, select: { riskTier: true } });
        expect(sys.riskTier).not.toBe('UNCLASSIFIED');

        const grants = await prisma.registeredAgentTool.findMany({
            where: { tenantId: T1, agentId: built.agentId },
            select: { toolName: true },
            orderBy: { toolName: 'asc' },
        });
        expect(grants.map((g) => g.toolName)).toEqual(['crm_get_sales_metrics', 'crm_list_deals']);
        const versions = await prisma.agentProfileVersion.findMany({
            where: { tenantId: T1, profile: { agentId: built.agentId } },
            select: { version: true, status: true, toolNames: true },
        });
        expect(versions).toEqual([{ version: 1, status: 'SUBMITTED', toolNames: ['crm_get_sales_metrics', 'crm_list_deals'] }]);
    });

    it('a second click with the same name makes no second agent', async () => {
        const owner = await ctxOf(T1, user.owner);
        expect(await reasonOf(buildAgent(owner, buildInput({ name: NAME.toUpperCase() })))).toBe('AGENT_NAME_IN_USE');
        expect(await prisma.registeredAgent.count({ where: { tenantId: T1, name: NAME } })).toBe(1);
    });

    it('the author cannot approve their own version; a second person can', async () => {
        const owner = await ctxOf(T1, user.owner);
        const admin = await ctxOf(T1, user.admin);
        const view = await getBuilderAgent(admin, state.agentId);
        expect(view.agent.nextStep).toBe('AWAIT_APPROVAL');
        const hash = view.profile.versions.find((v: { version: number }) => v.version === 1)!.instructionsHash as string;

        expect(await reasonOf(approveBuilderAgentVersion(owner, state.agentId, 1, { instructionsHash: hash }))).toBe('SELF_DECISION');
        await approveBuilderAgentVersion(admin, state.agentId, 1, { instructionsHash: hash });
        expect((await getBuilderAgent(admin, state.agentId)).agent.nextStep).toBe('ASSESS_RISK');
    });

    it('is risk-assessed and switched on through the builder', async () => {
        const admin = await ctxOf(T1, user.admin);
        expect(await reasonOf(setBuilderAgentStatus(admin, state.agentId, 'ACTIVE'))).toBe('UNSCORED');

        const assessment = await getBuilderAgentRiskAssessment(admin, state.agentId);
        const firstQuestion = (assessment as { questions: Array<{ id: string }> }).questions[0].id;
        await saveBuilderAgentRiskAnswer(admin, state.agentId, { questionId: firstQuestion, answer: 'YES' });
        await completeBuilderAgentRiskAssessment(admin, state.agentId);
        expect((await getBuilderAgent(admin, state.agentId)).agent.nextStep).toBe('SWITCH_ON');

        await setBuilderAgentStatus(admin, state.agentId, 'ACTIVE');
        const page = await getAgentBuilder(admin);
        expect(page.agents.find((a) => a.id === state.agentId)?.nextStep).toBe('ON');
    });

    it('builds an agent that proposes: it is granted the propose tool and derives autonomy 2', async () => {
        const owner = await ctxOf(T1, user.owner);
        const built = await buildAgent(
            owner,
            buildInput({
                name: `Proposer ${SUITE}`,
                behaviour: {
                    instructions: INSTRUCTIONS,
                    toolNames: ['crm_list_deals', 'crm_propose_task'],
                    allowedTriggers: ['ASK', 'TEST_RUN'],
                },
            }),
        );
        const agent = await prisma.registeredAgent.findUniqueOrThrow({
            where: { id: built.agentId },
            select: { autonomyLevel: true, dataAccessScope: true },
        });
        expect(agent.autonomyLevel).toBe(2);
        const grants = await prisma.registeredAgentTool.findMany({
            where: { tenantId: T1, agentId: built.agentId },
            select: { toolName: true },
            orderBy: { toolName: 'asc' },
        });
        expect(grants.map((g) => g.toolName)).toEqual(['crm_list_deals', 'crm_propose_task']);
        // Its runs are offered the tool: a version that only answers would withhold it.
        const versions = await prisma.agentProfileVersion.findMany({ where: { tenantId: T1, profile: { agentId: built.agentId } }, select: { outputKind: true } });
        expect(versions).toEqual([{ outputKind: 'ANSWER_AND_PROPOSALS' }]);
        const reads = await prisma.agentProfileVersion.findFirstOrThrow({ where: { tenantId: T1, profile: { agentId: state.agentId } }, select: { outputKind: true } });
        expect(reads.outputKind).toBe('ANSWER_ONLY');
        const view = await getBuilderAgent(owner, built.agentId);
        expect(view.agent.id).toBe(built.agentId);
    });

    it('an agent holding a legacy tool is the full register’s: a 404 here, and nothing changes', async () => {
        const admin = await ctxOf(T1, user.admin);
        expect(await reasonOf(getBuilderAgent(admin, state.legacyAgentId))).toBe('AGENT_NOT_IN_BUILDER');
        expect(await reasonOf(setBuilderAgentStatus(admin, state.legacyAgentId, 'SUSPENDED'))).toBe('AGENT_NOT_IN_BUILDER');
        const row = await prisma.registeredAgent.findUniqueOrThrow({ where: { id: state.legacyAgentId }, select: { status: true } });
        expect(row.status).toBe('DRAFT');
    });

    it('another workspace’s agent is a 404 in this one', async () => {
        const other = await ctxOf(T2, user.owner2);
        expect(await reasonOf(getBuilderAgent(other, state.agentId))).toBe('AGENT_NOT_IN_BUILDER');
    });
});

describe('the agent builder in a workspace without CRM', () => {
    it('offers no tool and no template, and cannot build', async () => {
        const owner2 = await ctxOf(T2, user.owner2);
        const page = await getAgentBuilder(owner2);
        expect(page.tools).toEqual([]);
        expect(page.templates).toEqual([]);
        expect(await reasonOf(buildAgent(owner2, buildInput({ name: `Other ${SUITE}`, templateKey: null })))).toBe('NO_MODULE_TOOLS');
        expect(await prisma.registeredAgent.count({ where: { tenantId: T2 } })).toBe(0);
    });
});
