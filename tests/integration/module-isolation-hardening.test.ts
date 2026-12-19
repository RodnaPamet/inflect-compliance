/**
 * P02.H — HARDENING OF MODULE ISOLATION (Inflect Business), against the real
 * database with row-level security live.
 *
 * The review's challenge, run end to end on synthetic fixtures:
 *
 *   - two workspaces, and one person who is a member of both (a "dual
 *     member"), each workspace's CRM task seen only by a request that holds
 *     CRM in that workspace;
 *   - access revoked after work was queued and before it ran: an automation
 *     webhook, an assignment email, a module job and a module event, each
 *     queued while the module was held, none of which may act once it is not;
 *   - a worker older than the policy a job was written under leaves it alone;
 *   - pooled connections never carry one request's modules into the next;
 *   - a foreign reference to another workspace's module record is refused by
 *     the database;
 *   - the second workspace keeps working throughout;
 *   - OWNER and ADMIN hold no payroll, bank or treasury key.
 *
 * Contexts are built by the same reader the request builders use
 * (`resolveTenantContext`, behind `getTenantCtx` and `getLegacyCtx`) and by
 * the API-key path, never by hand-setting `heldModules`.
 */
import { PrismaClient, Role } from '@prisma/client';
import { randomUUID } from 'crypto';

jest.mock('@/lib/mailer', () => ({
    ...jest.requireActual('@/lib/mailer'),
    sendEmail: jest.fn(async () => ({ delivered: true })),
}));
jest.mock('@/app-layer/automation/webhook-safety', () => ({
    ...jest.requireActual('@/app-layer/automation/webhook-safety'),
    safeFetch: jest.fn(async () => new Response('ok', { status: 200 })),
}));

import { PrismaPg } from '@prisma/adapter-pg';
import { getTestDatabaseUrl, prismaTestClient } from '../helpers/db';
import { TENANT_TX_OPTIONS } from '@/lib/db/concurrency-limits';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { resolveTenantContext } from '@/lib/tenant-context';
import { runInTenantContext } from '@/lib/db-context';
import { heldModulesSetting, MODULE_POLICY_REVISION, type GrantedModuleId } from '@/lib/modules/gate';
import { readHeldModules, readModuleJobAdmission } from '@/lib/server/module-grants.server';
import { generateApiKey, verifyApiKey } from '@/lib/auth/api-key-auth';
import { RESTRICTED_PERMISSION_KEYS } from '@/lib/permissions';
import { assignTask, getTask, listTasks, setTaskStatus } from '@/app-layer/usecases/task';
import { listTasksTool } from '@/lib/mcp/tools/work-tools';
import { getUnifiedSearch } from '@/app-layer/usecases/search';
import { processOutbox } from '@/app-layer/notifications/processOutbox';
import { enqueueEmail } from '@/app-layer/notifications/enqueue';
import { createAssignmentNotification } from '@/app-layer/notifications/assignment';
import { listMyNotifications } from '@/app-layer/usecases/notification';
import { runAutomationEventDispatch } from '@/app-layer/jobs/automation-event-dispatch';
import { appendModuleEvent } from '@/app-layer/automation/module-outbox';
import { dispatchModuleOutbox, type ModuleOutboxDispatchDeps } from '@/app-layer/jobs/module-outbox-dispatch';
import { executorRegistry } from '@/app-layer/jobs/executor-registry';
import type { JobName, JobRunResult } from '@/app-layer/jobs/types';
import type { RequestContext } from '@/app-layer/types';
import { sendEmail } from '@/lib/mailer';
import { safeFetch } from '@/app-layer/automation/webhook-safety';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);

const SUITE = randomUUID().slice(0, 8);
/** Organization A: CRM and ERP granted. */
const ORG_A = `harden-a-${SUITE}`;
/** Organization B: CRM granted. */
const ORG_B = `harden-b-${SUITE}`;
/** Organization C: flagged workspaces, nothing granted. */
const ORG_C = `harden-c-${SUITE}`;
/** Holds CRM and ERP for the whole suite. */
const A1 = `harden-a1-${SUITE}`;
/** Holds CRM until the person is "revoked" by the workspace opting out. */
const A2 = `harden-a2-${SUITE}`;
/** The second organization's workspace: holds CRM throughout. */
const B1 = `harden-b1-${SUITE}`;
/** Flagged for both modules, but its organization was granted nothing. */
const C1 = `harden-c1-${SUITE}`;
const TENANTS = [A1, A2, B1, C1];
const ORGS = [ORG_A, ORG_B, ORG_C];
const CONSUMER = 'crm-hardening-consumer';
/** A job CRM's published contracts name (`src/lib/modules/crm/events.ts`): an event follows one. */
const EVENT_JOB = 'crm-deal-stage-changed';

const saved = { crm: process.env.MODULE_PREVIEW_CRM_TENANTS, erp: process.env.MODULE_PREVIEW_ERP_TENANTS };
const orgId: Record<string, string> = {};
const user: Record<'dual' | 'owner' | 'admin', string> = { dual: '', owner: '', admin: '' };
const task: Record<'a1Legacy' | 'a1Crm' | 'a2Legacy' | 'a2Crm' | 'b1Legacy' | 'b1Crm' | 'c1Crm', string> = {
    a1Legacy: '',
    a1Crm: '',
    a2Legacy: '',
    a2Crm: '',
    b1Legacy: '',
    b1Crm: '',
    c1Crm: '',
};

/** What `getTenantCtx` / `getLegacyCtx` build for a person, from the same reader. */
async function sessionCtx(tenantId: string, userId = user.dual): Promise<RequestContext> {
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

/**
 * The TASK_ASSIGNED email and bell about a CRM task, written as the engine
 * writes them, each naming the module. Since P05.1b a module task is
 * assigned only from its module (the generic assign refuses it,
 * MODULE_TASK_OWN_ROUTES), and CRM sends no email, so the work "queued
 * while the module was held" is planted here: what is tested is that the
 * outbox and the bell list still ask whether the workspace holds the module.
 */
async function queueCrmAssignmentNotices(tenantId: string, taskId: string, title: string): Promise<void> {
    const ctx = await sessionCtx(tenantId);
    await runInTenantContext(ctx, async (db) => {
        await enqueueEmail(db, {
            tenantId,
            type: 'TASK_ASSIGNED',
            toEmail: `harden-dual-${SUITE}@example.test`,
            entityId: taskId,
            requestId: ctx.requestId,
            sourceModules: ['CRM'],
            payload: { taskTitle: title, taskKey: null, taskType: 'TASK', assigneeName: 'Harden dual', tenantSlug: tenantId },
        });
        await createAssignmentNotification(db, 'TASK_ASSIGNED', {
            tenantId,
            assigneeUserId: user.dual,
            entityId: taskId,
            entityLabel: title,
            entityKey: null,
            tenantSlug: tenantId,
            sourceModule: 'CRM',
        });
    });
}

/**
 * What the API-key path builds for a key of the workspace. It carries
 * `crm:read` beside `tasks:read`: since P05.1a a module's tasks are read only
 * with the module's read key, so a key without it sees no CRM task anywhere.
 */
async function keyCtx(tenantId: string): Promise<RequestContext> {
    const { plaintext, keyHash, keyPrefix } = generateApiKey();
    await prisma.tenantApiKey.create({
        data: { tenantId, name: `harden-${SUITE}`, keyPrefix, keyHash, scopes: ['tasks:read', 'crm:read'], createdById: user.dual },
    });
    const result = await verifyApiKey(plaintext, null);
    if (!result.valid) throw new Error(`key refused: ${result.reason}`);
    return result.ctx;
}

const visibleTaskIds = (ctx: RequestContext) =>
    runInTenantContext(ctx, async (db) =>
        (await db.task.findMany({ where: {}, select: { id: true } })).map((t) => t.id).sort(),
    );

const ids = (rows: ReadonlyArray<{ id: string }>) => rows.map((r) => r.id).sort();

const optOut = (tenantId: string) => prisma.tenantModuleOptOut.create({ data: { tenantId, module: 'CRM' } });
const optIn = (tenantId: string) => prisma.tenantModuleOptOut.deleteMany({ where: { tenantId, module: 'CRM' } });

beforeAll(async () => {
    process.env.MODULE_PREVIEW_CRM_TENANTS = TENANTS.join(',');
    process.env.MODULE_PREVIEW_ERP_TENANTS = [A1, C1].join(',');
    for (const slug of ORGS) {
        orgId[slug] = (await prisma.organization.create({ data: { name: slug, slug } })).id;
    }
    await prisma.organizationModuleGrant.createMany({
        data: [
            { organizationId: orgId[ORG_A], module: 'CRM' },
            { organizationId: orgId[ORG_A], module: 'ERP' },
            { organizationId: orgId[ORG_B], module: 'CRM' },
        ],
    });
    const orgOf: Record<string, string> = { [A1]: ORG_A, [A2]: ORG_A, [B1]: ORG_B, [C1]: ORG_C };
    for (const t of TENANTS) {
        await prisma.tenant.create({ data: { id: t, name: t, slug: t, organizationId: orgId[orgOf[t]] } });
    }
    for (const k of ['dual', 'owner', 'admin'] as const) {
        const email = `harden-${k}-${SUITE}@example.test`;
        user[k] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: `Harden ${k}` } })).id;
    }
    // The dual member: an ADMIN in every workspace of the suite.
    for (const t of TENANTS) {
        await prisma.tenantMembership.create({ data: { tenantId: t, userId: user.dual, role: Role.ADMIN } });
    }
    await prisma.tenantMembership.create({ data: { tenantId: A1, userId: user.owner, role: Role.OWNER } });
    await prisma.tenantMembership.create({ data: { tenantId: A1, userId: user.admin, role: Role.ADMIN } });

    // Written as the owning role, as a seed would.
    const make = (tenantId: string, title: string, sourceModule: GrantedModuleId | null) =>
        prisma.task.create({ data: { tenantId, title, createdByUserId: user.dual, sourceModule } });
    task.a1Legacy = (await make(A1, 'A1 legacy task', null)).id;
    task.a1Crm = (await make(A1, 'A1 CRM task', 'CRM')).id;
    task.a2Legacy = (await make(A2, 'A2 legacy task', null)).id;
    task.a2Crm = (await make(A2, 'A2 CRM task', 'CRM')).id;
    task.b1Legacy = (await make(B1, 'B1 legacy task', null)).id;
    task.b1Crm = (await make(B1, 'B1 CRM task', 'CRM')).id;
    task.c1Crm = (await make(C1, 'C1 CRM task', 'CRM')).id;
});

afterEach(async () => {
    await optIn(A2);
    (sendEmail as jest.Mock).mockClear();
    (safeFetch as jest.Mock).mockClear();
});

afterAll(async () => {
    if (saved.crm === undefined) delete process.env.MODULE_PREVIEW_CRM_TENANTS;
    else process.env.MODULE_PREVIEW_CRM_TENANTS = saved.crm;
    if (saved.erp === undefined) delete process.env.MODULE_PREVIEW_ERP_TENANTS;
    else process.env.MODULE_PREVIEW_ERP_TENANTS = saved.erp;
    const inTenants = { where: { tenantId: { in: TENANTS } } };
    await deleteAuditRowsForTenants(prisma, TENANTS);
    await prisma.notificationOutbox.deleteMany(inTenants);
    await prisma.notification.deleteMany(inTenants);
    await prisma.automationExecution.deleteMany(inTenants);
    await prisma.automationRule.deleteMany(inTenants);
    await prisma.moduleOutboxEvent.deleteMany(inTenants);
    await prisma.taskWatcher.deleteMany(inTenants);
    await prisma.taskComment.deleteMany(inTenants);
    await prisma.taskLink.deleteMany(inTenants);
    await prisma.task.deleteMany(inTenants);
    await prisma.tenantApiKey.deleteMany(inTenants);
    await prisma.tenantModuleOptOut.deleteMany(inTenants);
    // A soft-deleted workspace may be left without an OWNER (the last-OWNER
    // trigger admits its wind-down), so the memberships can go.
    await prisma.tenant.updateMany({ where: { id: { in: TENANTS } }, data: { deletedAt: new Date() } });
    await prisma.tenantMembership.deleteMany(inTenants);
    await prisma.tenant.deleteMany({ where: { id: { in: TENANTS } } });
    await prisma.organization.deleteMany({ where: { id: { in: Object.values(orgId) } } });
    const userIds = Object.values(user);
    await deleteAuditRowsForUsers(prisma, userIds);
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
});

describe('two workspaces and a dual member', () => {
    it('each workspace shows its own CRM task to the same person, never the other’s', async () => {
        const a1 = await sessionCtx(A1);
        const b1 = await sessionCtx(B1);
        expect(a1.heldModules).toEqual(['CRM', 'ERP']);
        expect(b1.heldModules).toEqual(['CRM']);
        expect(await visibleTaskIds(a1)).toEqual([task.a1Legacy, task.a1Crm].sort());
        expect(await visibleTaskIds(b1)).toEqual([task.b1Legacy, task.b1Crm].sort());
        // By id, across the boundary: nothing.
        await expect(getTask(a1, task.b1Crm)).rejects.toThrow(/not found/i);
        await expect(getTask(b1, task.a1Crm)).rejects.toThrow(/not found/i);
    });

    it('a flagged workspace whose organization holds no grant holds nothing, and sees only legacy work', async () => {
        const c1 = await sessionCtx(C1);
        expect(c1.heldModules).toEqual([]);
        expect(await visibleTaskIds(c1)).toEqual([]);
        expect(c1.appPermissions.erp.payroll_view).toBe(false);
    });

    it('revoking the person’s CRM in one workspace takes it away there at the next request, and nowhere else', async () => {
        expect(await visibleTaskIds(await sessionCtx(A2))).toEqual([task.a2Legacy, task.a2Crm].sort());
        await optOut(A2);
        const a2 = await sessionCtx(A2);
        expect(a2.heldModules).toEqual([]);
        expect(await visibleTaskIds(a2)).toEqual([task.a2Legacy]);
        await expect(getTask(a2, task.a2Crm)).rejects.toThrow(/not found/i);
        // The other workspaces of the same person are untouched.
        expect(await visibleTaskIds(await sessionCtx(A1))).toEqual([task.a1Legacy, task.a1Crm].sort());
        expect(await visibleTaskIds(await sessionCtx(B1))).toEqual([task.b1Legacy, task.b1Crm].sort());
    });
});

describe('the same refusal through every way in', () => {
    it('the task list behind /api/t/:slug/tasks and the flat /api/tasks (both build the context with the same reader)', async () => {
        await optOut(A2);
        expect(ids((await listTasks(await sessionCtx(A2), {}, { take: 50 })) as { id: string }[])).toEqual([task.a2Legacy]);
        expect(ids((await listTasks(await sessionCtx(B1), {}, { take: 50 })) as { id: string }[])).toEqual(
            [task.b1Legacy, task.b1Crm].sort(),
        );
    });

    it('the MCP list_tasks tool, which an agent and the assistant call, follows the same context', async () => {
        await optOut(A2);
        const refused = (await listTasksTool.run(await sessionCtx(A2), {})) as { id: string }[];
        expect(ids(refused)).toEqual([task.a2Legacy]);
        const allowed = (await listTasksTool.run(await sessionCtx(B1), {})) as { id: string }[];
        expect(ids(allowed)).toEqual([task.b1Legacy, task.b1Crm].sort());
    });

    it('the search box finds a CRM task only where CRM is held', async () => {
        await optOut(A2);
        const taskHits = async (tenantId: string) =>
            (await getUnifiedSearch(await sessionCtx(tenantId), 'CRM task')).hits
                .filter((h) => h.type === 'task')
                .map((h) => h.id);
        expect(await taskHits(A2)).toEqual([]);
        expect(await taskHits(B1)).toEqual([task.b1Crm]);
    });

    it('an API key of the revoked workspace sees no CRM task; one of the other workspace does', async () => {
        await optOut(A2);
        const revoked = await keyCtx(A2);
        expect(revoked.heldModules).toEqual([]);
        expect(await visibleTaskIds(revoked)).toEqual([task.a2Legacy]);
        const other = await keyCtx(B1);
        expect(other.heldModules).toEqual(['CRM']);
        expect(await visibleTaskIds(other)).toEqual([task.b1Legacy, task.b1Crm].sort());
    });

    it('a write refused for a module not held leaves no audit row to stream, and the task unchanged', async () => {
        await optOut(A2);
        const before = await prisma.auditLog.count({ where: { tenantId: A2, entityId: task.a2Crm } });
        await expect(setTaskStatus(await sessionCtx(A2), task.a2Crm, 'IN_PROGRESS')).rejects.toThrow(/not found/i);
        expect(await prisma.auditLog.count({ where: { tenantId: A2, entityId: task.a2Crm } })).toBe(before);
        expect((await prisma.task.findUnique({ where: { id: task.a2Crm } }))?.status).toBe('OPEN');
    });
});

describe('work queued while the module was held, run after it was revoked', () => {
    it('an automation webhook about a CRM task is not sent once the workspace stops holding CRM; the other workspace’s is', async () => {
        const ruleFor = (tenantId: string) =>
            prisma.automationRule.create({
                data: {
                    tenantId,
                    name: `harden webhook ${SUITE}`,
                    triggerEvent: 'TASK_STATUS_CHANGED',
                    actionType: 'WEBHOOK',
                    status: 'ENABLED',
                    actionConfigJson: { url: 'https://hooks.example.test/inflect' },
                    createdByUserId: user.dual,
                },
            });
        const ruleA2 = await ruleFor(A2);
        const ruleB1 = await ruleFor(B1);
        const queued = (tenantId: string, taskId: string) => ({
            tenantId,
            event: {
                event: 'TASK_STATUS_CHANGED',
                tenantId,
                entityType: 'Task',
                entityId: taskId,
                actorUserId: user.dual,
                emittedAt: new Date().toISOString(),
                stableKey: `${taskId}:OPEN:IN_PROGRESS:${SUITE}`,
                data: { fromStatus: 'OPEN', toStatus: 'IN_PROGRESS', resolution: null },
            },
        });

        // Queued while A2 held CRM; A2 opts out before the worker takes it.
        const a2Job = queued(A2, task.a2Crm);
        await optOut(A2);
        const refused = await runAutomationEventDispatch(a2Job as never);
        expect(refused.executionsCreated).toBe(1);
        const a2Execution = await prisma.automationExecution.findFirstOrThrow({ where: { ruleId: ruleA2.id } });
        expect(a2Execution.status).toBe('FAILED');
        expect(a2Execution.errorMessage).toMatch(/^MODULE_NOT_HELD: the workspace no longer holds CRM/);
        expect(safeFetch).not.toHaveBeenCalled();

        // The second workspace still holds CRM: its webhook is sent.
        await runAutomationEventDispatch(queued(B1, task.b1Crm) as never);
        const b1Execution = await prisma.automationExecution.findFirstOrThrow({ where: { ruleId: ruleB1.id } });
        expect(b1Execution.status).toBe('SUCCEEDED');
        expect(safeFetch).toHaveBeenCalledTimes(1);

        // A legacy task's event in the revoked workspace still fires: only the module's work stops.
        await runAutomationEventDispatch(queued(A2, task.a2Legacy) as never);
        const legacy = await prisma.automationExecution.findMany({ where: { ruleId: ruleA2.id }, orderBy: { createdAt: 'asc' } });
        expect(legacy.map((e) => e.status)).toEqual(['FAILED', 'SUCCEEDED']);
    });

    it('an assignment email about a CRM task, queued while held, is never sent after the opt-out; the other workspace’s is', async () => {
        await queueCrmAssignmentNotices(A2, task.a2Crm, 'A CRM task');
        await queueCrmAssignmentNotices(B1, task.b1Crm, 'A CRM task');
        const a2Mail = await prisma.notificationOutbox.findFirstOrThrow({ where: { tenantId: A2, type: 'TASK_ASSIGNED' } });
        expect(a2Mail.sourceModules).toEqual(['CRM']);

        await optOut(A2);
        await processOutbox({ tenantId: A2 });
        expect(await prisma.notificationOutbox.findUniqueOrThrow({ where: { id: a2Mail.id } })).toMatchObject({
            status: 'FAILED',
            lastError: 'MODULE_NOT_HELD: the workspace no longer holds CRM',
        });
        expect(sendEmail).not.toHaveBeenCalled();

        await processOutbox({ tenantId: B1 });
        const b1Mail = await prisma.notificationOutbox.findFirstOrThrow({ where: { tenantId: B1, type: 'TASK_ASSIGNED' } });
        expect(b1Mail.status).toBe('SENT');
        expect(sendEmail).toHaveBeenCalledTimes(1);
    });

    it('an assignment email about a legacy task names no module and is sent in the revoked workspace', async () => {
        await assignTask(await sessionCtx(A2), task.a2Legacy, user.dual);
        await optOut(A2);
        await processOutbox({ tenantId: A2 });
        const mail = await prisma.notificationOutbox.findFirstOrThrow({
            where: { tenantId: A2, type: 'TASK_ASSIGNED', status: 'SENT' },
        });
        expect(mail.sourceModules).toEqual([]);
        expect(sendEmail).toHaveBeenCalledTimes(1);
    });

    it('a bell about a CRM task leaves the list while the workspace does not hold CRM, and comes back with it; a legacy bell stays', async () => {
        await queueCrmAssignmentNotices(A2, task.a2Crm, 'A CRM task');
        await assignTask(await sessionCtx(A2), task.a2Legacy, user.dual);
        const bellAbout = (taskId: string) =>
            prisma.notification.findFirstOrThrow({
                where: { tenantId: A2, userId: user.dual, type: 'TASK_ASSIGNED', linkUrl: { endsWith: `/tasks/${taskId}` } },
            });
        const crmBell = await bellAbout(task.a2Crm);
        const legacyBell = await bellAbout(task.a2Legacy);
        expect(crmBell.sourceModule).toBe('CRM');
        expect(legacyBell.sourceModule).toBeNull();
        const listed = async () => (await listMyNotifications(await sessionCtx(A2))).map((n) => n.id);

        expect(await listed()).toEqual(expect.arrayContaining([crmBell.id, legacyBell.id]));
        await optOut(A2);
        const whileOut = await listed();
        expect(whileOut).not.toContain(crmBell.id);
        expect(whileOut).toContain(legacyBell.id);
        await optIn(A2);
        expect(await listed()).toEqual(expect.arrayContaining([crmBell.id, legacyBell.id]));
    });

    it('a module job queued for the revoked workspace pauses and runs nothing; the other workspace’s runs', async () => {
        const ran: string[] = [];
        executorRegistry.register(CONSUMER as JobName, async (payload: unknown) => {
            ran.push((payload as { tenantId: string }).tenantId);
            return {
                jobName: CONSUMER,
                jobRunId: randomUUID(),
                success: true,
                startedAt: '',
                completedAt: '',
                durationMs: 0,
                itemsScanned: 1,
                itemsActioned: 1,
                itemsSkipped: 0,
            } as JobRunResult;
        });
        await optOut(A2);
        const paused = await executorRegistry.execute(CONSUMER as JobName, { tenantId: A2 } as never);
        expect(paused.pausedFor).toEqual({ module: 'CRM', reason: 'MODULE_NOT_HELD' });
        const run = await executorRegistry.execute(CONSUMER as JobName, { tenantId: B1 } as never);
        expect(run.success).toBe(true);
        expect(ran).toEqual([B1]);
    });

    it('a module event appended while held is held back, finally, once revoked; the other workspace’s is published', async () => {
        const append = async (tenantId: string, taskId: string) => {
            const ctx = await sessionCtx(tenantId);
            return runInTenantContext(ctx, (db) =>
                appendModuleEvent(db, ctx, { owner: 'CRM', jobName: EVENT_JOB, entityType: 'CrmStageChange', entityId: taskId }),
            );
        };
        const a2Event = await append(A2, task.a2Crm);
        const b1Event = await append(B1, task.b1Crm);
        await optOut(A2);

        const published: string[] = [];
        const deps: ModuleOutboxDispatchDeps = {
            isConsumer: async (name) => name === EVENT_JOB,
            publish: async (_name, payload) => {
                published.push(payload.tenantId);
            },
        };
        expect(await dispatchModuleOutbox({ tenantId: A2 }, deps)).toMatchObject({ published: 0, heldBack: 1 });
        expect(await dispatchModuleOutbox({ tenantId: B1 }, deps)).toMatchObject({ published: 1, heldBack: 0 });
        expect(published).toEqual([B1]);
        expect(await prisma.moduleOutboxEvent.findUniqueOrThrow({ where: { id: a2Event.id } })).toMatchObject({
            heldBackCode: 'MODULE_NOT_HELD',
            publishedAt: null,
        });

        // Opting back in does not revive it: held back is final.
        await optIn(A2);
        expect(await dispatchModuleOutbox({ tenantId: A2 }, deps)).toMatchObject({ published: 0, heldBack: 0 });
        expect((await prisma.moduleOutboxEvent.findUniqueOrThrow({ where: { id: b1Event.id } })).publishedAt).not.toBeNull();
    });
});

describe('a worker older than the policy the work was written under', () => {
    it('leaves the job to a newer worker, records why, and runs current work; the second workspace too', async () => {
        for (const tenantId of [A1, B1]) {
            expect(await readModuleJobAdmission('CRM', { tenantId, policyRevision: MODULE_POLICY_REVISION + 1 })).toEqual({
                admitted: false,
                reason: 'NEWER_POLICY',
            });
            expect(await readModuleJobAdmission('CRM', { tenantId, policyRevision: MODULE_POLICY_REVISION })).toMatchObject({
                admitted: true,
            });
        }
        const newer = await executorRegistry.execute(CONSUMER as JobName, {
            tenantId: B1,
            policyRevision: MODULE_POLICY_REVISION + 1,
        } as never);
        expect(newer.success).toBe(false);
        expect(newer.errorMessage).toMatch(/^MODULE_POLICY_NEWER/);
    });
});

describe('pooled connections', () => {
    it('a transaction’s modules end with it: the same connection, next transaction, holds nothing', async () => {
        // One connection in the pool, so every transaction below reuses it.
        const single = new PrismaClient({
            adapter: new PrismaPg({ connectionString: getTestDatabaseUrl(), max: 1 }),
            transactionOptions: TENANT_TX_OPTIONS,
        });
        try {
            const bind = (held: GrantedModuleId[]) =>
                single.$transaction(async (tx) => {
                    await tx.$executeRaw`SET LOCAL ROLE app_user`;
                    await tx.$executeRaw`SELECT set_config('app.tenant_id', ${A1}, true), set_config('app.held_modules', ${heldModulesSetting(held)}, true)`;
                    const [row] = await tx.$queryRaw<{ pid: number; n: bigint }[]>`
                        SELECT pg_backend_pid() AS pid, count(*) AS n FROM "Task" WHERE "tenantId" = ${A1}`;
                    return { pid: row.pid, visible: Number(row.n) };
                });
            const withCrm = await bind(['CRM']);
            const without = await bind([]);
            expect(without.pid).toBe(withCrm.pid);
            expect(withCrm.visible).toBe(2);
            expect(without.visible).toBe(1);
            // A rolled-back transaction leaves nothing behind either.
            await single
                .$transaction(async (tx) => {
                    await tx.$executeRaw`SELECT set_config('app.held_modules', ${heldModulesSetting(['CRM'])}, true)`;
                    throw new Error('roll back');
                })
                .catch(() => undefined);
            const [after] = await single.$queryRaw<{ pid: number; held: string | null }[]>`
                SELECT pg_backend_pid() AS pid, current_setting('app.held_modules', true) AS held`;
            expect(after.pid).toBe(withCrm.pid);
            expect(after.held ?? '').toBe('');
        } finally {
            await single.$disconnect();
        }
    });

    it('many requests at once, with and without CRM, each see exactly their own set', async () => {
        const holding = await sessionCtx(A1);
        const without = { ...holding, heldModules: [] as GrantedModuleId[] };
        const expected = {
            with: [task.a1Legacy, task.a1Crm].sort(),
            without: [task.a1Legacy],
        };
        const runs = Array.from({ length: 24 }, (_, i) => (i % 2 === 0 ? 'with' : 'without') as 'with' | 'without');
        const seen = await Promise.all(runs.map((k) => visibleTaskIds(k === 'with' ? holding : without)));
        runs.forEach((k, i) => expect(seen[i]).toEqual(expected[k]));
    });
});

describe('foreign references', () => {
    it('no link or comment in one workspace may name another workspace’s module task', async () => {
        await expect(
            prisma.taskLink.create({
                data: { tenantId: B1, taskId: task.a1Crm, entityType: 'CONTROL', entityId: `control-${SUITE}` },
            }),
        ).rejects.toThrow();
        await expect(
            prisma.taskComment.create({ data: { tenantId: B1, taskId: task.a1Crm, body: 'cross', createdByUserId: user.dual } }),
        ).rejects.toThrow();
    });

    it('a request that does not hold CRM cannot attach anything to its own workspace’s CRM task', async () => {
        await optOut(A2);
        const a2 = await sessionCtx(A2);
        await expect(
            runInTenantContext(a2, (db) =>
                db.taskLink.create({
                    data: { tenantId: A2, taskId: task.a2Crm, entityType: 'CONTROL', entityId: `control-${SUITE}` },
                }),
            ),
        ).rejects.toThrow();
    });
});

describe('payroll, bank and treasury', () => {
    it('OWNER and ADMIN of a workspace that holds ERP hold none of the restricted keys without a person’s grant', async () => {
        for (const who of [user.owner, user.admin]) {
            const ctx = await sessionCtx(A1, who);
            expect(ctx.heldModules).toContain('ERP');
            for (const key of RESTRICTED_PERMISSION_KEYS) {
                const [domain, flag] = key.split('.') as ['erp', string];
                expect((ctx.appPermissions[domain] as Record<string, boolean>)[flag]).toBe(false);
            }
        }
    });

    it('a missing grant and a module nobody knows hold nothing', async () => {
        expect(await readHeldModules({ id: C1, slug: C1, organizationId: orgId[ORG_C] })).toEqual([]);
        await expect(
            prisma.$executeRawUnsafe(
                `INSERT INTO "OrganizationModuleGrant" ("id", "organizationId", "module") VALUES ('x-${SUITE}', '${orgId[ORG_C]}', 'HR')`,
            ),
        ).rejects.toThrow();
    });
});
