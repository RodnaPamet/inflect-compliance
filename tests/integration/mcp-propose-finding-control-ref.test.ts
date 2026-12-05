/**
 * `controlRef` on `propose_finding` (#6121), through the REAL funnel: the real
 * `search_controls` (its gate, its usecase, RLS), the real proposal queue, and
 * a real database. The unit suite covers every branch with the search mocked;
 * this proves the resolution reads what the register holds, the user's choice
 * becomes the queued `controlId`, and nothing is queued until it is made.
 */
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';

import { runProposeToolAskingUser } from '@/lib/mcp/tools/propose-tools';
import { controlRefRequestKey } from '@/lib/mcp/tools/control-ref';
import { resolveMcpInvocation } from '@/lib/mcp/auth';
import { runInTenantContext } from '@/lib/db/rls-middleware';
import { hashForLookup } from '@/lib/security/encryption';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import type { McpInputRequiredResult, McpToolResult } from '@/lib/mcp/protocol';

import { DB_URL, DB_AVAILABLE } from './db-helper';
import { TENANT_TX_OPTIONS } from '@/lib/db/concurrency-limits';

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: DB_URL }), transactionOptions: TENANT_TX_OPTIONS });
const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(120_000);

const TENANT = 'pfcr-tenant';
let ownerId = '';
let agentId = '';
const ids: Record<string, string> = {};

const finding = (extra: Record<string, unknown>) => ({
    title: 'pfcr finding',
    severity: 'LOW',
    type: 'OBSERVATION',
    ...extra,
});

async function invocation() {
    return resolveMcpInvocation(
        makeRequestContext('OWNER', { tenantId: TENANT, tenantSlug: TENANT, userId: ownerId, agentId }),
    );
}

async function queuedControlIds(): Promise<Array<string | null>> {
    const rows = await runInTenantContext(
        makeRequestContext('OWNER', { tenantId: TENANT, userId: ownerId }),
        (db) =>
            db.agentProposal.findMany({
                where: { tenantId: TENANT, kind: 'FINDING' },
                select: { payloadJson: true },
                orderBy: { createdAt: 'asc' },
            }),
    );
    return rows.map((r) => (JSON.parse(r.payloadJson) as { controlId?: string }).controlId ?? null);
}

describeFn('propose_finding resolves a controlRef through search_controls', () => {
    beforeAll(async () => {
        await prisma.$connect();
        await prisma.tenant.upsert({ where: { id: TENANT }, update: {}, create: { id: TENANT, name: TENANT, slug: TENANT } });
        await prisma.agentProposal.deleteMany({ where: { tenantId: TENANT } });
        await prisma.registeredAgentTool.deleteMany({ where: { tenantId: TENANT } });
        await prisma.registeredAgent.deleteMany({ where: { tenantId: TENANT } });
        await prisma.aiSystem.deleteMany({ where: { tenantId: TENANT } });
        await prisma.control.deleteMany({ where: { tenantId: TENANT } });

        ownerId = `${TENANT}-owner`;
        const email = `${ownerId}@example.test`;
        await prisma.user.upsert({ where: { id: ownerId }, update: {}, create: { id: ownerId, email, emailHash: hashForLookup(email) } });
        await prisma.tenantMembership.upsert({
            where: { tenantId_userId: { tenantId: TENANT, userId: ownerId } },
            update: { role: 'OWNER', status: 'ACTIVE' },
            create: { tenantId: TENANT, userId: ownerId, role: 'OWNER', status: 'ACTIVE' },
        });
        const aiSystem = await prisma.aiSystem.create({ data: { tenantId: TENANT, name: 'pfcr host', ownerUserId: ownerId } });
        const agent = await prisma.registeredAgent.create({
            data: {
                tenantId: TENANT, aiSystemId: aiSystem.id, name: 'pfcr agent', autonomyLevel: 4,
                dataAccessScope: 'READ_TENANT_DATA', reversibility: 'REVERSIBLE', provenance: 'FIRST_PARTY',
                ownerUserId: ownerId, status: 'ACTIVE', riskTier: 'LOW', riskTierScoredAt: new Date(),
            },
        });
        agentId = agent.id;
        for (const toolName of ['propose_finding', 'search_controls']) {
            await prisma.registeredAgentTool.create({ data: { tenantId: TENANT, agentId, toolName, grantedByUserId: ownerId } });
        }
        for (const [code, name] of [
            ['PFCR-1', 'Pfcr access review'],
            ['PFCR-2', 'Pfcr access logging'],
            ['PFCR-3', 'Pfcr backup'],
        ]) {
            const c = await prisma.control.create({ data: { tenantId: TENANT, code, name } });
            ids[code] = c.id;
        }
    });

    afterAll(async () => {
        await prisma.agentProposal.deleteMany({ where: { tenantId: TENANT } });
        await prisma.control.deleteMany({ where: { tenantId: TENANT } });
        await deleteAuditRowsForTenants(prisma, [TENANT]);
        await prisma.$disconnect();
    });

    it('links an exact code with nobody asked', async () => {
        await prisma.agentProposal.deleteMany({ where: { tenantId: TENANT } });
        const out = (await runProposeToolAskingUser(
            await invocation(), 'propose_finding', { items: [finding({ controlRef: 'pfcr-3' })] }, { supported: true, responses: {} },
        )) as McpToolResult;
        expect(out.content).toBeDefined();
        expect(await queuedControlIds()).toEqual([ids['PFCR-3']]);
    });

    it('asks the user to choose among the matches, queues nothing until they do, then queues their choice', async () => {
        await prisma.agentProposal.deleteMany({ where: { tenantId: TENANT } });
        const inv = await invocation();
        const args = { items: [finding({ controlRef: 'Pfcr access' })] };

        const asked = (await runProposeToolAskingUser(inv, 'propose_finding', args, { supported: true, responses: {} })) as McpInputRequiredResult;
        expect(asked.resultType).toBe('input_required');
        const form = asked.inputRequests[controlRefRequestKey(0)].params.requestedSchema as {
            properties: { controlId: { oneOf: Array<{ const: string; title: string }> } };
        };
        const offered = form.properties.controlId.oneOf.map((o) => o.const).sort();
        expect(offered).toEqual([ids['PFCR-1'], ids['PFCR-2']].sort());
        expect(await queuedControlIds()).toEqual([]);

        await runProposeToolAskingUser(inv, 'propose_finding', args, {
            supported: true,
            responses: { [controlRefRequestKey(0)]: { action: 'accept', content: { controlId: ids['PFCR-2'] } } },
        });
        expect(await queuedControlIds()).toEqual([ids['PFCR-2']]);
    });

    it('refuses a chosen control the search does not return, and a client that cannot be asked gets the candidates', async () => {
        await prisma.agentProposal.deleteMany({ where: { tenantId: TENANT } });
        const inv = await invocation();
        const args = { items: [finding({ controlRef: 'Pfcr access' })] };
        await expect(
            runProposeToolAskingUser(inv, 'propose_finding', args, {
                supported: true,
                responses: { [controlRefRequestKey(0)]: { action: 'accept', content: { controlId: ids['PFCR-3'] } } },
            }),
        ).rejects.toThrow(/not one of those that match/);
        await expect(runProposeToolAskingUser(inv, 'propose_finding', args, undefined)).rejects.toThrow(
            new RegExp(`controlId ${ids['PFCR-1']}|controlId ${ids['PFCR-2']}`),
        );
        expect(await queuedControlIds()).toEqual([]);
    });

    it('cannot resolve a name for an agent not granted search_controls', async () => {
        await prisma.registeredAgentTool.deleteMany({ where: { tenantId: TENANT, toolName: 'search_controls' } });
        try {
            await expect(
                runProposeToolAskingUser(await invocation(), 'propose_finding', { items: [finding({ controlRef: 'PFCR-3' })] }, undefined),
            ).rejects.toThrow(/search_controls/);
            expect(await queuedControlIds()).toEqual([]);
        } finally {
            await prisma.registeredAgentTool.create({
                data: { tenantId: TENANT, agentId, toolName: 'search_controls', grantedByUserId: ownerId },
            });
        }
    });
});
