/**
 * The shared (Platform) surfaces in a workspace that has no GRC (Inflect
 * Business P02.1b), against the real database and the real usecases.
 *
 * Three workspaces: an EXPLICIT organization granted CRM alone, one granted
 * ERP alone, and a LEGACY one. Each EXPLICIT workspace carries GRC rows planted
 * by the fixture, which no route there could write: the question is whether a
 * shared surface would read them or add to them, not whether there are any.
 * Every assertion has its LEGACY twin, which must still pass.
 *
 * Every fixture is synthetic; nothing leaves the process.
 */
import { randomUUID } from 'crypto';
import { NextRequest } from 'next/server';
import { Role, type PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { runInTenantContext } from '@/lib/db-context';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { generateApiKey } from '@/lib/auth/api-key-auth';
import { resolveTenantContext } from '@/lib/tenant-context';
import { NO_POLICY_CARD } from '@/lib/agentic/policy-card';
import { getTenantServerContext } from '@/lib/server/tenant-context.server';
import { COMPLIANCE_WORKSPACE_WHERE } from '@/lib/server/module-grants.server';
import type { RequestContext } from '@/app-layer/types';
import { addTaskLink, createTask, linkTaskEvidence, updateTask } from '@/app-layer/usecases/task';
import { getComplianceCalendarEvents } from '@/app-layer/usecases/compliance-calendar';
import { listMyNotifications } from '@/app-layer/usecases/notification';
import { approveAgentProposal, createAgentProposal } from '@/app-layer/usecases/agent-proposals';
import { testConnectionCredentials, upsertIntegrationConnection } from '@/app-layer/usecases/integrations';
import { completeSharePointConnect } from '@/app-layer/integrations/providers/sharepoint/service';
import { importSharePointItems } from '@/app-layer/integrations/providers/sharepoint/import';
import { runComplianceDigest } from '@/app-layer/jobs/compliance-digest';
import { runCompliancePostureDispatch } from '@/app-layer/jobs/compliance-posture-summary';
import { runSnapshotJob } from '@/app-layer/jobs/snapshot';
import * as mcpRoute from '@/app/api/mcp/route';

const enqueued: Array<{ name: string; payload: { tenantId?: string } }> = [];
jest.mock('@/app-layer/jobs/queue', () => ({
    ...jest.requireActual('@/app-layer/jobs/queue'),
    enqueue: jest.fn(async (name: string, payload: { tenantId?: string }) => {
        enqueued.push({ name, payload });
        return { id: 'synthetic' };
    }),
}));

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(240_000);

const SUITE = randomUUID().slice(0, 8);
const CRM = `exs-crm-${SUITE}`;
const ERP = `exs-erp-${SUITE}`;
const GRC = `exs-grc-${SUITE}`;
/** A workspace of no organization at all: the product as it always was. */
const ALONE = `exs-alone-${SUITE}`;
const TENANTS = [CRM, ERP, GRC, ALONE];
const EXPLICIT = [CRM, ERP];
const LEGACY = [GRC, ALONE];
const REFUSED = 'COMPLIANCE_NOT_IN_WORKSPACE';

const saved = { crm: process.env.MODULE_PREVIEW_CRM_TENANTS, erp: process.env.MODULE_PREVIEW_ERP_TENANTS };
const orgIds: string[] = [];
const keys: Record<string, string> = {};
const planted: Record<string, { control: string; policy: string; risk: string }> = {};
let owner = '';
let second = '';

const DAY = 86_400_000;
const SOON = new Date(Date.now() + 5 * DAY);

async function makeUser(name: string): Promise<string> {
    const email = `exs-${name}-${SUITE}@example.test`;
    return (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: `Shared ${name}` } })).id;
}

async function ctxOf(tenantId: string, userId = owner): Promise<RequestContext> {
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
        const e = err as { status?: number; details?: { reason?: string }; message?: string };
        return e.details?.reason ?? `${e.status ?? 'none'}: ${e.message}`;
    }
    return 'resolved';
}

async function mcp(tenant: string, method: string, params: Record<string, unknown>) {
    const req = new NextRequest('http://localhost/api/mcp', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${keys[tenant]}` },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
    const res = await mcpRoute.POST(req, { params: Promise.resolve({}) } as never);
    return JSON.stringify(await res.json());
}

beforeAll(async () => {
    process.env.MODULE_PREVIEW_CRM_TENANTS = CRM;
    process.env.MODULE_PREVIEW_ERP_TENANTS = ERP;
    owner = await makeUser('owner');
    second = await makeUser('second');
    for (const t of TENANTS) {
        let organizationId: string | null = null;
        if (t !== ALONE) {
            organizationId = (
                await prisma.organization.create({
                    data: { name: t, slug: t, modulePolicy: EXPLICIT.includes(t) ? 'EXPLICIT' : 'LEGACY' },
                })
            ).id;
            orgIds.push(organizationId);
        }
        if (organizationId && t !== GRC) {
            await prisma.organizationModuleGrant.create({ data: { organizationId, module: t === CRM ? 'CRM' : 'ERP' } });
        }
        await prisma.tenant.create({ data: { id: t, name: t, slug: t, organizationId } });
        await prisma.tenantMembership.createMany({
            data: [owner, second].map((userId) => ({ tenantId: t, userId, role: Role.OWNER })),
        });
        await prisma.tenantSecuritySettings.create({ data: { tenantId: t, requireRegisteredAgent: false } });
        const { plaintext, keyHash, keyPrefix } = generateApiKey();
        await prisma.tenantApiKey.create({
            data: { tenantId: t, name: `exs-${SUITE}`, keyPrefix, keyHash, scopes: ['mcp:read', 'controls:read', 'tasks:read'], createdById: owner },
        });
        keys[t] = plaintext;
        const control = await prisma.control.create({ data: { tenantId: t, name: `Planted control ${t}` } });
        const policy = await prisma.policy.create({
            data: { tenantId: t, title: `Planted policy ${t}`, slug: `planted-${t}`, ownerUserId: owner, nextReviewAt: SOON },
        });
        const risk = await prisma.risk.create({ data: { tenantId: t, title: `Planted risk ${t}` } });
        planted[t] = { control: control.id, policy: policy.id, risk: risk.id };
        await prisma.complianceSnapshot.create({ data: { tenantId: t, snapshotDate: new Date('2026-01-01') } });
    }
});

afterAll(async () => {
    for (const [name, value] of [['MODULE_PREVIEW_CRM_TENANTS', saved.crm], ['MODULE_PREVIEW_ERP_TENANTS', saved.erp]] as const) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
    }
    const mine = { where: { tenantId: { in: TENANTS } } };
    await deleteAuditRowsForTenants(prisma, TENANTS);
    await prisma.complianceSnapshot.deleteMany(mine);
    await prisma.notification.deleteMany(mine);
    await prisma.notificationOutbox.deleteMany(mine);
    await prisma.agentProposal.deleteMany(mine);
    await prisma.integrationConnection.deleteMany(mine);
    await prisma.taskLink.deleteMany(mine);
    await prisma.task.deleteMany(mine);
    await prisma.taskKeySequence.deleteMany(mine);
    await prisma.evidence.deleteMany(mine);
    await prisma.risk.deleteMany(mine);
    await prisma.policy.deleteMany(mine);
    await prisma.control.deleteMany(mine);
    await prisma.tenantApiKey.deleteMany(mine);
    await prisma.tenantSecuritySettings.deleteMany(mine);
    await prisma.tenant.updateMany({ where: { id: { in: TENANTS } }, data: { deletedAt: new Date() } });
    await prisma.tenantMembership.deleteMany(mine);
    await prisma.tenant.deleteMany({ where: { id: { in: TENANTS } } });
    await prisma.organizationModuleGrant.deleteMany({ where: { organizationId: { in: orgIds } } });
    await prisma.organization.deleteMany({ where: { id: { in: orgIds } } });
    await deleteAuditRowsForUsers(prisma, [owner, second]);
    await prisma.user.deleteMany({ where: { id: { in: [owner, second] } } });
    await prisma.$disconnect();
});

describe.each(EXPLICIT)('an EXPLICIT workspace (%s)', (tenant) => {
    it('keeps its tasks, and none may name a GRC record or a GRC type', async () => {
        const ctx = await ctxOf(tenant);
        const task = await createTask(ctx, { title: 'Call the supplier', type: 'TASK' });
        expect(await reasonOf(createTask(ctx, { title: 'Gap', type: 'CONTROL_GAP' }))).toBe(REFUSED);
        expect(await reasonOf(createTask(ctx, { title: 'On a control', type: 'TASK', controlId: planted[tenant].control }))).toBe(REFUSED);
        expect(await reasonOf(updateTask(ctx, task.id, { controlId: planted[tenant].control }))).toBe(REFUSED);
        expect(await reasonOf(addTaskLink(ctx, task.id, 'RISK', planted[tenant].risk))).toBe(REFUSED);
        expect(await reasonOf(linkTaskEvidence(ctx, task.id, { url: 'https://example.test/a' }))).toBe(REFUSED);
        await updateTask(ctx, task.id, { title: 'Call the supplier today' });
        expect(await prisma.task.count({ where: { tenantId: tenant } })).toBe(1);
        expect(await prisma.taskLink.count({ where: { tenantId: tenant } })).toBe(0);
        expect(await prisma.evidence.count({ where: { tenantId: tenant } })).toBe(0);
    });

    it('the calendar reads its tasks and no GRC source, and does not call that a permission', async () => {
        const ctx = await ctxOf(tenant);
        await createTask(ctx, { title: 'Dated', type: 'TASK', dueAt: SOON.toISOString() });
        const res = await getComplianceCalendarEvents(ctx, { from: new Date(), to: new Date(Date.now() + 30 * DAY) });
        expect(res.events.length).toBeGreaterThan(0);
        expect([...new Set(res.events.map((e) => e.category))]).toEqual(['task']);
        expect(res.omittedSources).toEqual([]);
    });

    it('an agent at /api/mcp is offered and given no GRC tool', async () => {
        const listed = await mcp(tenant, 'tools/list', {});
        expect(listed).toContain('list_tasks');
        expect(listed).not.toContain('list_controls');
        expect(await mcp(tenant, 'tools/call', { name: 'list_controls', arguments: {} })).not.toContain('Planted control');
    });

    it('the proposal queue takes no GRC record, and approves none that is there', async () => {
        const ctx = await ctxOf(tenant);
        const input = { kind: 'RISK' as const, payload: { title: 'A risk' }, policyCardVersion: NO_POLICY_CARD };
        expect(await reasonOf(createAgentProposal(ctx, input))).toBe(REFUSED);
        const legacy = await createAgentProposal(await ctxOf(GRC), input);
        const row = await prisma.agentProposal.findUniqueOrThrow({ where: { id: legacy.id } });
        // Written inside this workspace's own context, so its payload is under its own key.
        const copy = await runInTenantContext(ctx, (db) =>
            db.agentProposal.create({
                data: { ...row, id: undefined, tenantId: tenant, payloadJson: JSON.stringify(input.payload) } as never,
            }),
        );
        const risks = await prisma.risk.count({ where: { tenantId: tenant } });
        expect(await reasonOf(approveAgentProposal(await ctxOf(tenant, second), copy.id))).toBe(REFUSED);
        expect((await prisma.agentProposal.findUniqueOrThrow({ where: { id: copy.id } })).status).toBe('PENDING');
        expect(await prisma.risk.count({ where: { tenantId: tenant } })).toBe(risks);
    });

    it('connects nothing that only fills a GRC register', async () => {
        const ctx = await ctxOf(tenant);
        const input = { provider: 'personnel', name: 'Checks', configJson: {} };
        expect(await reasonOf(upsertIntegrationConnection(ctx, input))).toBe(REFUSED);
        expect(await reasonOf(testConnectionCredentials(ctx, { provider: 'okta', configJson: {}, secrets: {} }))).toBe(REFUSED);
        expect(await reasonOf(completeSharePointConnect(ctx, { code: 'x', redirectUri: 'https://example.test' }))).toBe(REFUSED);
        const items = [{ driveId: 'd', itemId: 'i', name: 'a.pdf' }];
        expect(await reasonOf(importSharePointItems(ctx, { connectionId: 'none', items } as never))).toBe(REFUSED);
        expect(await prisma.integrationConnection.count({ where: { tenantId: tenant } })).toBe(0);
    });

    it('the bell leaves out a row that only leads to a refused page', async () => {
        const ctx = await ctxOf(tenant);
        await plantBells(tenant);
        const titles = (await listMyNotifications(ctx)).map((n) => n.title).filter((t) => t.startsWith('Bell'));
        expect(titles.sort()).toEqual(['Bell none', 'Bell task']);
    });

    it('the shell is told which pages to offer', async () => {
        const server = await serverContext(tenant);
        expect(server.offeredPages).toEqual(expect.arrayContaining(['tasks', 'calendar', 'admin/members']));
        expect(server.offeredPages).not.toContain('controls');
        expect(server.offeredPages).not.toContain('admin/personnel');
    });
});

describe.each(LEGACY)('a LEGACY workspace is unchanged (%s)', (tenant) => {
    it('tasks take controls, links, evidence and every type', async () => {
        const ctx = await ctxOf(tenant);
        const task = await createTask(ctx, { title: 'Gap', type: 'CONTROL_GAP', controlId: planted[tenant].control });
        await addTaskLink(ctx, task.id, 'RISK', planted[tenant].risk);
        await linkTaskEvidence(ctx, task.id, { url: 'https://example.test/a' });
        expect(await prisma.taskLink.count({ where: { tenantId: tenant, entityType: 'RISK' } })).toBe(1);
    });

    it('the calendar reads GRC sources', async () => {
        const res = await getComplianceCalendarEvents(await ctxOf(tenant), { from: new Date(), to: new Date(Date.now() + 30 * DAY) });
        expect(res.events.map((e) => e.category)).toContain('policy');
    });

    it('an agent at /api/mcp reads controls', async () => {
        expect(await mcp(tenant, 'tools/list', {})).toContain('list_controls');
        expect(await mcp(tenant, 'tools/call', { name: 'list_controls', arguments: {} })).toContain('Planted control');
    });

    it('a risk is proposed and approved', async () => {
        const made = await createAgentProposal(await ctxOf(tenant), {
            kind: 'RISK',
            payload: { title: 'Approved risk' },
            policyCardVersion: NO_POLICY_CARD,
        });
        expect(await reasonOf(approveAgentProposal(await ctxOf(tenant, second), made.id))).toBe('resolved');
        expect(await prisma.risk.count({ where: { tenantId: tenant } })).toBe(2);
    });

    it('internal checks connect', async () => {
        await upsertIntegrationConnection(await ctxOf(tenant), { provider: 'personnel', name: 'Checks', configJson: {} });
        expect(await prisma.integrationConnection.count({ where: { tenantId: tenant } })).toBe(1);
    });

    it('the bell keeps every row, and the shell offers every page', async () => {
        await plantBells(tenant);
        const titles = (await listMyNotifications(await ctxOf(tenant))).map((n) => n.title).filter((t) => t.startsWith('Bell'));
        expect(titles.sort()).toEqual(['Bell control', 'Bell none', 'Bell task']);
        expect((await serverContext(tenant)).offeredPages).toBeUndefined();
    });
});

describe('the scheduled GRC jobs', () => {
    it('cover a LEGACY workspace, with or without an organization, and no EXPLICIT one', async () => {
        const rows = await prisma.tenant.findMany({
            where: { id: { in: TENANTS }, deletedAt: null, ...COMPLIANCE_WORKSPACE_WHERE },
            select: { id: true },
        });
        expect(rows.map((r) => r.id).sort()).toEqual([...LEGACY].sort());
        const keysCovered = await prisma.tenantApiKey.findMany({
            where: { tenantId: { in: TENANTS }, tenant: COMPLIANCE_WORKSPACE_WHERE },
            select: { tenantId: true },
        });
        expect(keysCovered.map((r) => r.tenantId).sort()).toEqual([...LEGACY].sort());
    });

    it('the posture summary is dispatched for LEGACY workspaces only', async () => {
        enqueued.length = 0;
        await runCompliancePostureDispatch({});
        const mine = enqueued.map((e) => e.payload.tenantId).filter((id) => TENANTS.includes(id ?? ''));
        expect(mine.sort()).toEqual([...LEGACY].sort());
    });

    it('the nightly snapshot is written for LEGACY workspaces only', async () => {
        await runSnapshotJob();
        const rows = await prisma.complianceSnapshot.findMany({
            where: { tenantId: { in: TENANTS }, snapshotDate: { gt: new Date('2026-02-01') } },
            select: { tenantId: true },
        });
        expect(rows.map((r) => r.tenantId).sort()).toEqual([...LEGACY].sort());
    });

    it('the digest skips an EXPLICIT workspace even when it is asked for by name', async () => {
        const scanned = async (tenantId: string) =>
            (await runComplianceDigest({ tenantId, recipientOverrides: [`digest-${SUITE}@example.test`] })).result.itemsScanned;
        for (const t of EXPLICIT) expect(await scanned(t)).toBe(0);
        for (const t of LEGACY) expect(await scanned(t)).toBe(1);
    });
});

async function plantBells(tenant: string) {
    await prisma.notification.createMany({
        data: [
            { title: 'Bell control', linkUrl: `/t/${tenant}/controls/${planted[tenant].control}` },
            { title: 'Bell task', linkUrl: `/t/${tenant}/tasks` },
            { title: 'Bell none', linkUrl: null },
        ].map((row) => ({ ...row, tenantId: tenant, userId: owner, message: 'Synthetic' })),
    });
}

function serverContext(tenantSlug: string) {
    return getTenantServerContext({
        tenantSlug,
        userId: owner,
        ssoTenantId: null,
        signInMethod: 'credentials',
        entraGateDeniedTenantIds: [],
        mfa: {},
        pathname: null,
    });
}
