/**
 * A cached page or aggregate is the reader's own, against the real database
 * with row-level security live and a cache in front of it.
 *
 * What a workspace member may see of the one task engine depends on who they
 * are: a module's task only with the module's read key, and a task on a
 * private record only by the person it names. Row security decides that when
 * the rows are read, and a cache hit reads no rows, so the cache's key has to
 * carry the same difference and the read check has to run on the hit. Each
 * case here fills the cache as one person and then reads as another.
 */
jest.mock('ioredis', () => require('ioredis-mock'));
process.env.REDIS_URL = 'redis://localhost:6379';

const mockGetTenantCtx = jest.fn();
jest.mock('@/app-layer/context', () => ({
    ...jest.requireActual('@/app-layer/context'),
    getTenantCtx: (...args: unknown[]) => mockGetTenantCtx(...args),
}));
jest.mock('next-intl/server', () => ({
    getLocale: async () => 'en',
    getTranslations: async () => (key: string) => key,
}));
// The client islands: only the props the server hands them are read here.
jest.mock('@/app/t/[tenantSlug]/(app)/tasks/TasksClient', () => ({ TasksClient: () => null }));
jest.mock('@/app/t/[tenantSlug]/(app)/controls/ControlsClient', () => ({ ControlsClient: () => null }));
jest.mock('@/app/t/[tenantSlug]/(app)/dashboard/DashboardClient', () => ({ __esModule: true, default: () => null }));
jest.mock('@/app/t/[tenantSlug]/(app)/dashboard/RecentActivityCard', () => ({ __esModule: true, default: () => null }));
jest.mock('@/app/t/[tenantSlug]/(app)/dashboard/AgenticGovernanceCard', () => ({ __esModule: true, default: () => null }));

import { randomUUID } from 'crypto';
import type { ReactElement } from 'react';
import type { NextRequest } from 'next/server';
import { PrismaClient, Role } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { resolveTenantContext } from '@/lib/tenant-context';
import { disconnectRedis, getRedis } from '@/lib/redis';
import { bumpEntityCacheVersion } from '@/lib/cache/list-cache';
import type { RequestContext } from '@/app-layer/types';
import { createCrmAccount } from '@/app-layer/usecases/crm/accounts';
import { completeCrmTask, createCrmTask } from '@/app-layer/usecases/crm/tasks';
import TasksPage from '@/app/t/[tenantSlug]/(app)/tasks/page';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import ControlsPage from '@/app/t/[tenantSlug]/(app)/controls/page';
import DashboardPage from '@/app/t/[tenantSlug]/(app)/dashboard/page';
import { GET as readinessOverview } from '@/app/api/t/[tenantSlug]/audits/readiness/overview/route';
import { GET as taskMetrics } from '@/app/api/t/[tenantSlug]/tasks/metrics/route';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(240_000);

const SUITE = randomUUID().slice(0, 8);
const TENANT = `crr-${SUITE}`;
const PRIVATE_TITLE = `Private follow-up ${SUITE}`;
const saved = process.env.MODULE_PREVIEW_CRM_TENANTS;
let organizationId = '';
let cycleId = '';
let legacyTask = '';
let privateTask: { id: string; version: number };
const user = { seller: '', colleague: '', auditor: '' };

async function ctxOf(who: keyof typeof user): Promise<RequestContext> {
    const t = await resolveTenantContext({ tenantId: TENANT }, user[who]);
    return makeRequestContext(t.role, {
        requestId: randomUUID(),
        userId: user[who],
        tenantId: t.tenant.id,
        tenantSlug: t.tenant.slug,
        role: t.role,
        membershipRole: t.membership.role,
        permissions: t.permissions,
        appPermissions: t.appPermissions,
        heldModules: t.heldModules,
    });
}

type Page = (props: {
    params: Promise<{ tenantSlug: string }>;
    searchParams: Promise<Record<string, string | string[] | undefined>>;
}) => Promise<unknown>;

/** What a server page renders for the person reading it. */
async function render<T>(page: Page, ctx: RequestContext): Promise<ReactElement<T>> {
    mockGetTenantCtx.mockResolvedValue(ctx);
    return (await page({
        params: Promise.resolve({ tenantSlug: TENANT }),
        searchParams: Promise.resolve({}),
    })) as ReactElement<T>;
}

/** The props a server page hands its client island, for the person reading it. */
const propsFor = async <T>(page: Page, ctx: RequestContext): Promise<T> => (await render<T>(page, ctx)).props;

const taskIdsFor = async (ctx: RequestContext) =>
    (await propsFor<{ initialTasks: Array<{ id: string }> }>(TasksPage, ctx)).initialTasks.map((t) => t.id);

const openTasksFor = async (ctx: RequestContext) =>
    (await propsFor<{ initialExec: { taskSummary: { open: number } } }>(DashboardPage, ctx)).initialExec.taskSummary.open;

type Handler = (req: NextRequest, args: { params: Promise<{ tenantSlug: string }> }) => Promise<Response>;

async function get(handler: unknown, path: string, ctx: RequestContext): Promise<Response> {
    mockGetTenantCtx.mockResolvedValue(ctx);
    const req = {
        method: 'GET',
        url: `https://app.example.com${path}`,
        headers: new Headers(),
        nextUrl: { pathname: path, protocol: 'https:', host: 'app.example.com', searchParams: new URLSearchParams() },
    } as unknown as NextRequest;
    return (handler as Handler)(req, { params: Promise.resolve({ tenantSlug: TENANT }) });
}

beforeAll(async () => {
    process.env.MODULE_PREVIEW_CRM_TENANTS = TENANT;
    organizationId = (await prisma.organization.create({ data: { name: TENANT, slug: TENANT } })).id;
    await prisma.organizationModuleGrant.create({ data: { organizationId, module: 'CRM' } });
    await prisma.tenant.create({ data: { id: TENANT, name: TENANT, slug: TENANT, organizationId } });
    for (const k of Object.keys(user) as (keyof typeof user)[]) {
        const email = `crr-${k}-${SUITE}@example.test`;
        user[k] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: `CRR ${k}` } })).id;
    }
    await prisma.tenantMembership.createMany({
        data: [
            { tenantId: TENANT, userId: user.seller, role: Role.EDITOR },
            { tenantId: TENANT, userId: user.colleague, role: Role.EDITOR },
            { tenantId: TENANT, userId: user.auditor, role: Role.AUDITOR },
        ],
    });
    legacyTask = (await prisma.task.create({ data: { tenantId: TENANT, title: 'Review the access policy', createdByUserId: user.seller } })).id;
    await prisma.control.create({ data: { tenantId: TENANT, name: 'Access is reviewed', createdByUserId: user.seller } });
    cycleId = (
        await prisma.auditCycle.create({
            data: { tenantId: TENANT, frameworkKey: 'ISO27001', frameworkVersion: '2022', name: 'Yearly', createdByUserId: user.seller },
        })
    ).id;
    const seller = await ctxOf('seller');
    const account = await createCrmAccount(seller, { name: `Private prospect ${SUITE}`, visibility: 'PRIVATE' });
    privateTask = (
        await createCrmTask(seller, {
            accountId: account.id,
            title: PRIVATE_TITLE,
            deadline: { kind: 'DATE', on: '2026-01-05', timeZone: 'Europe/Sofia' },
        })
    ).task;
});

beforeEach(async () => {
    await getRedis()!.flushall();
});

afterAll(async () => {
    if (saved === undefined) delete process.env.MODULE_PREVIEW_CRM_TENANTS;
    else process.env.MODULE_PREVIEW_CRM_TENANTS = saved;
    await disconnectRedis();
    const inTenant = { where: { tenantId: TENANT } };
    await deleteAuditRowsForTenants(prisma, [TENANT]);
    await prisma.taskLink.deleteMany(inTenant);
    await prisma.task.deleteMany(inTenant);
    await prisma.taskKeySequence.deleteMany(inTenant);
    await prisma.moduleOutboxEvent.deleteMany(inTenant);
    await prisma.auditCycle.deleteMany(inTenant);
    await prisma.control.deleteMany(inTenant);
    await prisma.crmTimelineEvent.deleteMany(inTenant);
    await prisma.crmAccount.deleteMany(inTenant);
    await prisma.tenant.update({ where: { id: TENANT }, data: { deletedAt: new Date() } });
    await prisma.tenantMembership.deleteMany(inTenant);
    await prisma.user.deleteMany({ where: { id: `sys_${TENANT}` } });
    await prisma.tenant.deleteMany({ where: { id: TENANT } });
    await prisma.organization.deleteMany({ where: { id: organizationId } });
    const userIds = Object.values(user);
    await deleteAuditRowsForUsers(prisma, userIds);
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
});

describe('a server-rendered page', () => {
    it('the task list holds a private task for the person it names and for nobody else', async () => {
        expect(await taskIdsFor(await ctxOf('seller'))).toEqual(expect.arrayContaining([legacyTask, privateTask.id]));
        // A colleague with the same role and the same module, then somebody who
        // may not read the module at all.
        for (const other of ['colleague', 'auditor'] as const) {
            const ids = await taskIdsFor(await ctxOf(other));
            expect(ids).toContain(legacyTask);
            expect(ids).not.toContain(privateTask.id);
        }
        // Its owner still reads it from the cache.
        expect(await taskIdsFor(await ctxOf('seller'))).toContain(privateTask.id);
    });

    it('the dashboard counts a private task for the person it names alone', async () => {
        expect(await openTasksFor(await ctxOf('seller'))).toBe(2);
        expect(await openTasksFor(await ctxOf('colleague'))).toBe(1);
        expect(await openTasksFor(await ctxOf('auditor'))).toBe(1);
    });

    it('somebody who may not read the list is refused while it is cached, as when it is not', async () => {
        const reader = await ctxOf('colleague');
        const withheld: RequestContext = {
            ...(await ctxOf('auditor')),
            appPermissions: { ...reader.appPermissions, controls: { ...reader.appPermissions.controls, view: false } },
        };
        const pageFor = async (ctx: RequestContext) => {
            const { type, props } = await render(ControlsPage, ctx);
            return { type, props };
        };
        const refused = { type: ForbiddenPage, props: {} };
        expect(await pageFor(withheld)).toEqual(refused);

        const { initialControls } = await propsFor<{ initialControls: unknown[] }>(ControlsPage, reader);
        expect(initialControls).toHaveLength(1);
        expect(await pageFor(withheld)).toEqual(refused);
    });
});

describe('a cached aggregate', () => {
    it('the readiness overview names a private overdue task to its owner alone', async () => {
        const path = `/api/t/${TENANT}/audits/readiness/overview`;
        const own = await get(readinessOverview, path, await ctxOf('seller'));
        expect(own.status).toBe(200);
        const mine = await own.json();
        expect(mine.scoresByCycleId[cycleId]).toBeDefined();
        expect(JSON.stringify(mine)).toContain(PRIVATE_TITLE);

        for (const other of ['colleague', 'auditor'] as const) {
            const res = await get(readinessOverview, path, await ctxOf(other));
            expect(res.status).toBe(200);
            const body = await res.json();
            expect(body.scoresByCycleId[cycleId]).toBeDefined();
            expect(JSON.stringify(body)).not.toContain(PRIVATE_TITLE);
        }
    });

    it('a person’s own task figures follow a task write at once, not at the end of the cache’s life', async () => {
        const path = `/api/t/${TENANT}/tasks/metrics`;
        const seller = await ctxOf('seller');
        const before = await (await get(taskMetrics, path, seller)).json();
        await prisma.task.create({ data: { tenantId: TENANT, title: 'Added meanwhile', createdByUserId: user.seller } });
        await bumpEntityCacheVersion(seller, 'task');
        const after = await (await get(taskMetrics, path, seller)).json();
        expect(after.total).toBe(before.total + 1);
    });

    it('and a completed module task leaves them at once', async () => {
        const path = `/api/t/${TENANT}/tasks/metrics`;
        const seller = await ctxOf('seller');
        expect((await (await get(taskMetrics, path, seller)).json()).overdue).toBe(1);
        await completeCrmTask(seller, privateTask.id, { expectedVersion: privateTask.version });
        expect((await (await get(taskMetrics, path, seller)).json()).overdue).toBe(0);
    });
});
