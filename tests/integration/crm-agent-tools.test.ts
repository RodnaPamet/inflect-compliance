/**
 * P11.3c — CRM'S AGENT TOOLS THROUGH THE ONE MCP FUNNEL (Inflect Business, U25).
 *
 * The tools are read in `tests/unit/crm/agent-tools.test.ts` with their
 * usecases mocked. This drives the REAL `/api/mcp` route with REAL
 * agent-bound keys, so the half that only exists on the wire is proved:
 *
 *   - A WORKSPACE HOLDING CRM (EXPLICIT, CRM only: ERP, GRC and Audit are off)
 *     is offered the three tools, and a key carrying `crm:read` lists the
 *     deals its principal may see, through the seller's own usecase: a deal at
 *     another member's PRIVATE account is not listed, whoever's key asks.
 *   - THE SCOPE. A key without `crm:read` is never offered the tools and a call
 *     is refused in-band (`scope_denied`).
 *   - A WORKSPACE WITHOUT CRM is offered nothing of CRM, and a call is refused
 *     as an unknown tool even though a grant row names it: the offer follows
 *     the module, never the grant.
 *   - ARGUMENTS. The schema is strict: a `tenantId` member is refused, never
 *     read as a way to reach another workspace.
 *
 * Suite-unique ids keep it parallel-safe.
 */
import { randomUUID } from 'crypto';
import { NextRequest } from 'next/server';
import { PrismaClient, Role } from '@prisma/client';

import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { generateApiKey } from '@/lib/auth/api-key-auth';
import { resolveTenantContext } from '@/lib/tenant-context';
import { POST } from '@/app/api/mcp/route';
import { RpcErrorCode } from '@/lib/mcp/protocol';
import { MCP_MODULE_READ_TOOL_NAMES } from '@/lib/mcp/tool-catalogue';
import type { RequestContext } from '@/app-layer/types';
import { createCrmAccount } from '@/app-layer/usecases/crm/accounts';
import { createCrmDeal, listCrmDeals } from '@/app-layer/usecases/crm/deals';
import { rebuildRunContext } from '@/app-layer/usecases/workflow-runs';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);

const SUITE = randomUUID().slice(0, 8);
const ORG_A = `cat-a-${SUITE}`;
const ORG_B = `cat-b-${SUITE}`;
/** CRM alone: EXPLICIT policy, CRM granted, nothing else. */
const T1 = `cat-t1-${SUITE}`;
/** Flagged, but its organization holds no grant: CRM is off. */
const T2 = `cat-t2-${SUITE}`;
const TENANTS = [T1, T2];
const CRM_TOOLS = [...MCP_MODULE_READ_TOOL_NAMES.CRM];

const saved = process.env.MODULE_PREVIEW_CRM_TENANTS;
const orgId: Record<string, string> = {};
const user = { owner: '', seller: '', seller2: '', owner2: '' };
const fixture = { teamDealId: '', privateDealId: '' };
const keys = { crm: '', noScope: '', otherWorkspace: '' };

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

async function rpc(token: string, body: unknown): Promise<unknown> {
    const req = new NextRequest('http://localhost/api/mcp', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify(body),
    });
    const res = await POST(req, { params: Promise.resolve({}) } as never);
    expect(res.status).toBe(200);
    return res.json();
}

type RpcReply = { result?: { content?: Array<{ text: string }> }; error?: { code: number; message: string } };
const callTool = async (token: string, name: string, args: unknown): Promise<RpcReply> =>
    (await rpc(token, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })) as RpcReply;
const resultOf = (reply: RpcReply) => {
    const text = reply.result?.content?.[0]?.text;
    return text === undefined ? undefined : JSON.parse(text);
};
const listedTools = async (token: string): Promise<string[]> =>
    ((await rpc(token, { jsonrpc: '2.0', id: 2, method: 'tools/list' })) as {
        result: { tools: Array<{ name: string }> };
    }).result.tools.map((t) => t.name);

/** An ACTIVE, scored agent owned by `ownerUserId`, granted every CRM tool. */
async function seedAgent(tenantId: string, ownerUserId: string): Promise<string> {
    const aiSystem = await prisma.aiSystem.create({ data: { tenantId, name: `CRM helper host ${SUITE}`, ownerUserId } });
    const agent = await prisma.registeredAgent.create({
        data: {
            tenantId,
            aiSystemId: aiSystem.id,
            name: `CRM helper ${SUITE}`,
            autonomyLevel: 2,
            dataAccessScope: 'READ_TENANT_DATA',
            reversibility: 'REVERSIBLE',
            provenance: 'FIRST_PARTY',
            ownerUserId,
            status: 'ACTIVE',
            riskTier: 'LOW',
            riskTierScoredAt: new Date(),
        },
    });
    await prisma.registeredAgentTool.createMany({
        data: CRM_TOOLS.map((toolName) => ({ tenantId, agentId: agent.id, toolName, grantedByUserId: ownerUserId })),
    });
    return agent.id;
}

async function mintKey(tenantId: string, createdById: string, agentId: string, scopes: string[]): Promise<string> {
    const { plaintext, keyHash, keyPrefix } = generateApiKey();
    await prisma.tenantApiKey.create({
        data: { tenantId, name: `${scopes.join('+')}-${randomUUID().slice(0, 6)}`, keyPrefix, keyHash, scopes, createdById, agentId },
    });
    return plaintext;
}

beforeAll(async () => {
    process.env.MODULE_PREVIEW_CRM_TENANTS = TENANTS.join(',');
    orgId[ORG_A] = (await prisma.organization.create({ data: { name: ORG_A, slug: ORG_A, modulePolicy: 'EXPLICIT' } })).id;
    orgId[ORG_B] = (await prisma.organization.create({ data: { name: ORG_B, slug: ORG_B } })).id;
    await prisma.organizationModuleGrant.create({ data: { organizationId: orgId[ORG_A], module: 'CRM' } });
    await prisma.tenant.create({ data: { id: T1, name: T1, slug: T1, organizationId: orgId[ORG_A] } });
    await prisma.tenant.create({ data: { id: T2, name: T2, slug: T2, organizationId: orgId[ORG_B] } });
    for (const k of Object.keys(user) as (keyof typeof user)[]) {
        const email = `cat-${k}-${SUITE}@example.test`;
        user[k] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: `CAT ${k}` } })).id;
    }
    await prisma.tenantMembership.createMany({
        data: [
            { tenantId: T1, userId: user.owner, role: Role.OWNER },
            { tenantId: T1, userId: user.seller, role: Role.EDITOR },
            { tenantId: T1, userId: user.seller2, role: Role.EDITOR },
            { tenantId: T2, userId: user.owner2, role: Role.OWNER },
        ],
    });

    const seller = await ctxOf(T1, user.seller);
    const team = await createCrmAccount(seller, { name: 'Albatross Holdings' });
    fixture.teamDealId = (await createCrmDeal(seller, { accountId: team.id, title: 'Albatross renewal', amount: '1250' })).deal.id;
    const seller2 = await ctxOf(T1, user.seller2);
    const hidden = await createCrmAccount(seller2, { name: 'Hidden Holdings', visibility: 'PRIVATE' });
    fixture.privateDealId = (await createCrmDeal(seller2, { accountId: hidden.id, title: 'Hidden deal', amount: '700' })).deal.id;

    // The keys act for the first seller, through an agent the OWNER owns.
    const agent = await seedAgent(T1, user.owner);
    keys.crm = await mintKey(T1, user.seller, agent, ['mcp:read', 'crm:read']);
    keys.noScope = await mintKey(T1, user.seller, agent, ['mcp:read']);
    const otherAgent = await seedAgent(T2, user.owner2);
    keys.otherWorkspace = await mintKey(T2, user.owner2, otherAgent, ['mcp:read', 'crm:read']);
});

afterAll(async () => {
    if (saved === undefined) delete process.env.MODULE_PREVIEW_CRM_TENANTS;
    else process.env.MODULE_PREVIEW_CRM_TENANTS = saved;
    const inTenants = { where: { tenantId: { in: TENANTS } } };
    await deleteAuditRowsForTenants(prisma, TENANTS);
    await prisma.registeredAgentTool.deleteMany(inTenants);
    await prisma.tenantApiKey.deleteMany(inTenants);
    await prisma.registeredAgent.deleteMany(inTenants);
    await prisma.aiSystem.deleteMany(inTenants);
    await prisma.moduleOutboxEvent.deleteMany(inTenants);
    await prisma.crmStageChange.deleteMany(inTenants);
    await prisma.crmDeal.deleteMany(inTenants);
    await prisma.crmStage.deleteMany(inTenants);
    await prisma.crmPipeline.deleteMany(inTenants);
    await prisma.crmTimelineEvent.deleteMany(inTenants);
    await prisma.crmAccount.deleteMany(inTenants);
    await prisma.tenant.updateMany({ where: { id: { in: TENANTS } }, data: { deletedAt: new Date() } });
    await prisma.tenantMembership.deleteMany(inTenants);
    await prisma.user.deleteMany({ where: { id: { in: TENANTS.map((t) => `sys_${t}`) } } });
    await prisma.tenant.deleteMany({ where: { id: { in: TENANTS } } });
    await prisma.organization.deleteMany({ where: { id: { in: Object.values(orgId) } } });
    const userIds = Object.values(user);
    await deleteAuditRowsForUsers(prisma, userIds);
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
});

describe('CRM agent tools through /api/mcp', () => {
    it('a workspace holding CRM alone is offered the three tools', async () => {
        expect(await listedTools(keys.crm)).toEqual(expect.arrayContaining(CRM_TOOLS));
    });

    it('lists the deals the key’s principal may see, never a deal at another member’s private account', async () => {
        const reply = await callTool(keys.crm, 'crm_list_deals', { outcome: 'all' });
        expect(reply.error).toBeUndefined();
        const ids = (resultOf(reply) as { items: Array<{ id: string }> }).items.map((d) => d.id);
        expect(ids).toContain(fixture.teamDealId);
        expect(ids).not.toContain(fixture.privateDealId);
    });

    it('reads the sales metrics through the report’s own usecase', async () => {
        const reply = await callTool(keys.crm, 'crm_get_sales_metrics', { days: 30 });
        expect(reply.error).toBeUndefined();
        expect(resultOf(reply)).toEqual(
            expect.objectContaining({ metrics: expect.objectContaining({ open_value: expect.anything(), outstanding_invoices: expect.anything() }) }),
        );
    });

    it('a key without crm:read is never offered the tools, and a call is a scope refusal', async () => {
        const listed = await listedTools(keys.noScope);
        for (const name of CRM_TOOLS) expect(listed).not.toContain(name);
        const reply = await callTool(keys.noScope, 'crm_list_deals', {});
        expect(resultOf(reply)).toBeUndefined();
        expect(reply.error?.message).toMatch(/scope/i);
    });

    it('a workspace without CRM is offered nothing of CRM, and a granted tool is still unknown there', async () => {
        const listed = await listedTools(keys.otherWorkspace);
        for (const name of CRM_TOOLS) expect(listed).not.toContain(name);
        const reply = await callTool(keys.otherWorkspace, 'crm_list_deals', {});
        expect(resultOf(reply)).toBeUndefined();
        expect(reply.error).toBeDefined();
    });

    it('a tenantId member is refused as an invalid argument, never read', async () => {
        const reply = await callTool(keys.crm, 'crm_list_deals', { tenantId: T2 });
        expect(resultOf(reply)).toBeUndefined();
        expect(reply.error?.code).toBe(RpcErrorCode.InvalidParams);
    });

    it('a run a worker executes for the seller lists the seller’s deals, as an inline run does', async () => {
        const run = {
            id: `run-${SUITE}`,
            workflowKey: 'profile:test',
            tenantId: T1,
            startedByUserId: user.seller,
            triggeredViaKeyId: null,
            agentId: null,
            agentInvokeDepth: null,
            inboundPeerId: null,
            inboundHostConsumerId: null,
        };
        const ctx = await rebuildRunContext(run);
        const ids = (await listCrmDeals(ctx!, { outcome: 'all' })).items.map((d) => d.id);
        expect(ids).toContain(fixture.teamDealId);
        expect(ids).not.toContain(fixture.privateDealId);
    });
});
