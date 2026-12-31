/**
 * Agents by module (Inflect Business P12.3c; U25) against the real database:
 * an administrator sees each module's agent work on the workspace's one
 * engine, counted, without the agent register.
 *
 *   - In a workspace holding CRM, CRM's row counts the module's tool calls
 *     from the funnel's `MCP_TOOL_INVOKED` rows (a legacy tool's call is not
 *     CRM's), the agents granted a CRM tool (a retired one is not), and the
 *     MODULE proposals by status (a legacy proposal is not CRM's).
 *   - Nothing older than the window counts.
 *   - A workspace whose organization holds no module shows no module.
 *   - A member without `admin.view` is refused, by the usecase and the route.
 */
import { randomUUID } from 'crypto';
import { NextRequest } from 'next/server';
import { PrismaClient, Role, type SuggestionItemStatus } from '@prisma/client';

import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { appendAuditEntry } from '@/lib/audit/audit-writer';
import { resolveTenantContext } from '@/lib/tenant-context';
import type { RequestContext } from '@/app-layer/types';
import { MODULE_AGENT_USAGE_WINDOW_DAYS, readModuleAgentUsage } from '@/app-layer/usecases/module-agent-usage';
import * as usageRoute from '@/app/api/t/[tenantSlug]/admin/module-agent-usage/route';

// Only the session is mocked: each route request is answered with the context
// the real resolver builds for the member.
const getTenantCtxMock = jest.fn();
jest.mock('@/app-layer/context', () => ({
    getTenantCtx: (params: unknown, req: unknown) => getTenantCtxMock(params, req),
}));

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);

const SUITE = randomUUID().slice(0, 8);
/** Holds CRM. */
const A = `mau-a-${SUITE}`;
/** Its organization holds no module. */
const B = `mau-b-${SUITE}`;
const TENANTS = [A, B];
const ORG_A = `org-mau-a-${SUITE}`;
const ORG_B = `org-mau-b-${SUITE}`;

const saved = process.env.MODULE_PREVIEW_CRM_TENANTS;
const orgIds: Record<string, string> = {};
const users: Record<string, string> = {};
const userIds: string[] = [];

async function member(name: string, tenantId: string, role: Role): Promise<string> {
    if (!users[name]) {
        const email = `${name}-${SUITE}@example.test`;
        users[name] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name } })).id;
        userIds.push(users[name]);
    }
    await prisma.tenantMembership.create({ data: { tenantId, userId: users[name], role } });
    return users[name];
}

async function ctxOf(name: string, tenantId = A): Promise<RequestContext> {
    const t = await resolveTenantContext({ tenantId }, users[name]);
    return makeRequestContext(t.role, {
        requestId: randomUUID(),
        userId: users[name],
        tenantId: t.tenant.id,
        tenantSlug: t.tenant.slug,
        role: t.role,
        membershipRole: t.membership.role,
        permissions: t.permissions,
        appPermissions: t.appPermissions,
        heldModules: t.heldModules,
        ...(t.readOnlyModules?.length ? { readOnlyModules: t.readOnlyModules } : {}),
    });
}

/** One row the tool funnel writes for a call. */
async function toolCall(tenantId: string, tool: string): Promise<void> {
    await appendAuditEntry({
        tenantId,
        userId: users.owner,
        actorType: 'API_KEY',
        entity: 'McpTool',
        entityId: tool,
        action: 'MCP_TOOL_INVOKED',
        requestId: randomUUID(),
        detailsJson: { category: 'access', tool, agentId: null },
    });
}

async function agent(tenantId: string, name: string): Promise<string> {
    const aiSystem = await prisma.aiSystem.create({ data: { tenantId, name: `System ${name}`, ownerUserId: users.owner } });
    const row = await prisma.registeredAgent.create({
        data: {
            tenantId,
            aiSystemId: aiSystem.id,
            name,
            autonomyLevel: 0,
            dataAccessScope: 'READ_TENANT_DATA',
            reversibility: 'REVERSIBLE',
            provenance: 'FIRST_PARTY',
            ownerUserId: users.owner,
        },
    });
    return row.id;
}

async function grant(tenantId: string, agentId: string, toolName: string): Promise<void> {
    await prisma.registeredAgentTool.create({ data: { tenantId, agentId, toolName, grantedByUserId: users.owner } });
}

async function moduleProposal(status: SuggestionItemStatus): Promise<void> {
    await prisma.agentProposal.create({
        data: {
            tenantId: A,
            kind: 'MODULE',
            sourceModule: 'CRM',
            moduleAction: 'task',
            status,
            // Only a refusal that says that the proposal still stood counts as one.
            ...(status === 'REJECTED' ? { overtaken: false } : {}),
            payloadJson: JSON.stringify({ title: 'proposed' }),
        },
    });
}

async function reasonOf(p: Promise<unknown>): Promise<string | undefined> {
    try {
        await p;
    } catch (err) {
        return (err as { details?: { reason?: string } }).details?.reason ?? (err as Error).message;
    }
    return 'no refusal';
}

beforeAll(async () => {
    process.env.MODULE_PREVIEW_CRM_TENANTS = TENANTS.join(',');
    orgIds[ORG_A] = (await prisma.organization.create({ data: { name: ORG_A, slug: ORG_A } })).id;
    orgIds[ORG_B] = (await prisma.organization.create({ data: { name: ORG_B, slug: ORG_B } })).id;
    await prisma.organizationModuleGrant.create({ data: { organizationId: orgIds[ORG_A], module: 'CRM' } });
    await prisma.tenant.create({ data: { id: A, name: A, slug: A, organizationId: orgIds[ORG_A] } });
    await prisma.tenant.create({ data: { id: B, name: B, slug: B, organizationId: orgIds[ORG_B] } });
    await member('owner', A, Role.OWNER);
    await member('owner', B, Role.OWNER);
    await member('ana', A, Role.ADMIN);
    await member('eli', A, Role.EDITOR);

    // Three CRM tool calls over two tools, and a legacy tool's call.
    await toolCall(A, 'crm_list_deals');
    await toolCall(A, 'crm_list_deals');
    await toolCall(A, 'crm_propose_task');
    await toolCall(A, 'list_risks');
    // A call in the other workspace is not this one's.
    await toolCall(B, 'crm_list_deals');

    // Two agents granted CRM tools (one granted two), one granted only a
    // legacy tool, and one retired after its grant was made.
    const seller = await agent(A, 'Seller helper');
    const planner = await agent(A, 'Planner');
    const legacy = await agent(A, 'Risk reader');
    const retired = await agent(A, 'Old helper');
    await grant(A, seller, 'crm_list_deals');
    await grant(A, seller, 'crm_propose_task');
    await grant(A, planner, 'crm_get_sales_metrics');
    await grant(A, legacy, 'list_risks');
    await grant(A, retired, 'crm_list_deals');
    // The database refuses a grant to a retired agent, so retire after it.
    await prisma.registeredAgent.update({ where: { id: retired }, data: { status: 'RETIRED' } });

    for (const status of ['PENDING', 'PENDING', 'ACCEPTED', 'EDITED', 'REJECTED', 'EXPIRED', 'QUARANTINED'] as const) {
        await moduleProposal(status);
    }
    // One made at once is counted by itself: nobody accepted it (Islestone module 6.3e).
    await prisma.agentProposal.create({
        data: {
            tenantId: A, agentId: seller, kind: 'MODULE', sourceModule: 'CRM', moduleAction: 'task', status: 'AUTOMATIC',
            automaticForUserId: users.eli, guardVerdict: 'CLEAN', requiredApprovals: 1, payloadJson: JSON.stringify({ title: 'made' }),
        },
    });
    // A legacy proposal is not CRM's.
    await prisma.agentProposal.create({
        data: { tenantId: A, agentId: seller, kind: 'RISK', status: 'PENDING', payloadJson: JSON.stringify({ title: 'risk' }) },
    });
});

afterAll(async () => {
    if (saved === undefined) delete process.env.MODULE_PREVIEW_CRM_TENANTS;
    else process.env.MODULE_PREVIEW_CRM_TENANTS = saved;
    const inTenants = { where: { tenantId: { in: TENANTS } } };
    await deleteAuditRowsForTenants(prisma, TENANTS);
    await prisma.agentProposal.deleteMany(inTenants);
    await prisma.registeredAgentTool.deleteMany(inTenants);
    await prisma.registeredAgent.deleteMany(inTenants);
    await prisma.aiSystem.deleteMany(inTenants);
    await prisma.tenant.updateMany({ where: { id: { in: TENANTS } }, data: { deletedAt: new Date() } });
    await prisma.tenantMembership.deleteMany(inTenants);
    await prisma.user.deleteMany({ where: { id: { in: TENANTS.map((t) => `sys_${t}`) } } });
    await prisma.tenant.deleteMany({ where: { id: { in: TENANTS } } });
    await deleteOrgAuditRowsForOrganizations(prisma, Object.values(orgIds));
    await prisma.organization.deleteMany({ where: { id: { in: Object.values(orgIds) } } });
    await deleteAuditRowsForUsers(prisma, userIds);
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
});

describe('in a workspace holding CRM', () => {
    it("counts CRM's tool calls, granted agents and proposals, and nothing else", async () => {
        const usage = await readModuleAgentUsage(await ctxOf('ana'));
        expect(usage.windowDays).toBe(MODULE_AGENT_USAGE_WINDOW_DAYS);
        expect(usage.truncated).toBe(false);
        expect(usage.modules).toEqual([
            {
                module: 'CRM',
                access: 'FULL',
                // Three read tools and one propose tool in this build.
                toolsOffered: 4,
                agentsGranted: 2,
                toolCalls: 3,
                proposals: { pending: 2, accepted: 2, rejected: 1, expired: 1, quarantined: 1, automatic: 1 },
                // By skill, without what the guard held back and what was made at once (H7).
                skills: [{ skill: 'task', kind: 'ACTION', proposed: 6, approved: 1, edited: 1, refused: 1, waiting: 2, paused: null }],
            },
        ]);
        // No agent, person or tool name leaves the read.
        expect(JSON.stringify(usage)).not.toMatch(/Seller helper|crm_list_deals|example\.test/);
    });

    it('counts nothing older than the window', async () => {
        const later = new Date(Date.now() + (MODULE_AGENT_USAGE_WINDOW_DAYS + 1) * 86_400_000);
        const usage = await readModuleAgentUsage(await ctxOf('ana'), later);
        expect(usage.modules).toEqual([
            expect.objectContaining({
                module: 'CRM',
                toolCalls: 0,
                // A grant is standing authority, not an event in the window.
                agentsGranted: 2,
                proposals: { pending: 0, accepted: 0, rejected: 0, expired: 0, quarantined: 0, automatic: 0 },
            }),
        ]);
    });

    it('refuses a member who cannot see the admin console', async () => {
        expect(await reasonOf(readModuleAgentUsage(await ctxOf('eli')))).toBe('MODULE_AGENT_USAGE_NEEDS_ADMIN');
    });

    it('answers through the route for an administrator, and refuses an editor there', async () => {
        const get = async (name: string) => {
            getTenantCtxMock.mockResolvedValueOnce(await ctxOf(name));
            return (usageRoute.GET as unknown as (req: NextRequest, c: { params: Promise<Record<string, string>> }) => Promise<Response>)(
                new NextRequest(`http://localhost/api/t/${A}/admin/module-agent-usage`),
                { params: Promise.resolve({ tenantSlug: A }) },
            );
        };
        const ok = await get('ana');
        expect(ok.status).toBe(200);
        expect(await ok.json()).toMatchObject({ modules: [{ module: 'CRM', toolCalls: 3, agentsGranted: 2 }] });
        expect((await get('eli')).status).toBe(403);
    });
});

describe('in a workspace whose organization holds no module', () => {
    it('shows no module', async () => {
        const usage = await readModuleAgentUsage(await ctxOf('owner', B));
        expect(usage.modules).toEqual([]);
        expect(usage.truncated).toBe(false);
    });
});
