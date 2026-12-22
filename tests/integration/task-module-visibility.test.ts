/**
 * THE TASK ENGINE SHOWS A MODULE'S TASK ONLY TO A REQUEST THAT HOLDS THE
 * MODULE (Inflect Business P02.2a, decision U23), against the real database
 * with row-level security live.
 *
 * One engine serves every module, so a CRM task sits in the same table as a
 * GRC task. `Task.sourceModule` names the module; the RESTRICTIVE row policy
 * `module_visibility` shows it, and its links, comments and watchers, only to
 * a transaction whose request holds the module (`app.held_modules`, bound by
 * `runInTenantContext` from `RequestContext.heldModules`). The context
 * builders fill `heldModules` from the real reader: the release flag, the
 * organization's grant and no opt-out. A context that holds nothing (a job,
 * until P02.3) sees no module task, and cannot write one.
 *
 * P05.1a narrows both halves: the request binds only the held modules whose
 * read key the person holds (`crm.view`), so an auditor in a CRM workspace
 * sees no CRM task; and a module task on a record private to its owner
 * (`Task.visibleToUserId`) is that person's alone (`task_visible_to`), the
 * workspace's OWNER included.
 */
import { PrismaClient, Role } from '@prisma/client';
import { randomUUID } from 'crypto';

import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { readHeldModules } from '@/lib/server/module-grants.server';
import { runInTenantContext, runInTenantReadContext, withTenantDb } from '@/lib/db-context';
import { generateApiKey, verifyApiKey } from '@/lib/auth/api-key-auth';
import { getTask, getTaskActivity, listTasks } from '@/app-layer/usecases/task';
import { logEvent } from '@/app-layer/events/audit';
import type { RequestContext } from '@/app-layer/types';
import type { GrantedModuleId } from '@/lib/modules/gate';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const SUITE = randomUUID().slice(0, 8);
const ORG = `task-modules-org-${SUITE}`;
/** Holds CRM: flagged, its organization granted CRM, no opt-out. */
const HOLD = `task-modules-hold-${SUITE}`;
/** Flagged and under the same organization, but switched off for CRM. */
const OPTED = `task-modules-opted-${SUITE}`;
const TENANTS = [HOLD, OPTED];
const EMAIL = `task-modules-${SUITE}@example.test`;
const OTHER_EMAIL = `task-modules-other-${SUITE}@example.test`;

const saved = { crm: process.env.MODULE_PREVIEW_CRM_TENANTS, erp: process.env.MODULE_PREVIEW_ERP_TENANTS };
let orgId = '';
let userId = '';
/** Another person in the holding workspace, its OWNER. */
let otherId = '';
const task: Record<'legacy' | 'crm' | 'erp' | 'optedCrm' | 'privateCrm', string> = {
    legacy: '', crm: '', erp: '', optedCrm: '', privateCrm: '',
};

const ctxFor = (tenantId: string, heldModules?: GrantedModuleId[]): RequestContext =>
    makeRequestContext(Role.ADMIN, {
        tenantId,
        tenantSlug: tenantId,
        userId,
        ...(heldModules ? { heldModules } : {}),
    });

const visibleIds = (ctx: RequestContext) =>
    runInTenantContext(ctx, async (db) =>
        (await db.task.findMany({ where: { tenantId: ctx.tenantId }, select: { id: true } })).map((t) => t.id).sort(),
    );

const childCounts = (ctx: RequestContext, taskId: string) =>
    runInTenantContext(ctx, async (db) => ({
        links: await db.taskLink.count({ where: { taskId } }),
        comments: await db.taskComment.count({ where: { taskId } }),
        watchers: await db.taskWatcher.count({ where: { taskId } }),
    }));

const refusal = async (p: Promise<unknown>) => {
    try {
        await p;
        return 'RESOLVED';
    } catch (e) {
        return (e as Error).message;
    }
};

beforeAll(async () => {
    process.env.MODULE_PREVIEW_CRM_TENANTS = TENANTS.join(',');
    delete process.env.MODULE_PREVIEW_ERP_TENANTS;
    const org = await prisma.organization.create({ data: { name: ORG, slug: ORG } });
    orgId = org.id;
    await prisma.organizationModuleGrant.create({ data: { organizationId: org.id, module: 'CRM' } });
    for (const t of TENANTS) {
        await prisma.tenant.create({ data: { id: t, name: t, slug: t, organizationId: org.id } });
    }
    await prisma.tenantModuleOptOut.create({ data: { tenantId: OPTED, module: 'CRM' } });
    const user = await prisma.user.create({ data: { email: EMAIL, emailHash: hashForLookup(EMAIL) } });
    userId = user.id;
    for (const t of TENANTS) {
        await prisma.tenantMembership.create({ data: { tenantId: t, userId, role: Role.ADMIN } });
    }
    const other = await prisma.user.create({ data: { email: OTHER_EMAIL, emailHash: hashForLookup(OTHER_EMAIL) } });
    otherId = other.id;
    await prisma.tenantMembership.create({ data: { tenantId: HOLD, userId: otherId, role: Role.OWNER } });

    // Written as the owning role, as a migration or a seed would: the row
    // policy binds `app_user`, never the owner.
    const make = (tenantId: string, title: string, sourceModule: GrantedModuleId | null) =>
        prisma.task.create({ data: { tenantId, title, createdByUserId: userId, sourceModule } });
    task.legacy = (await make(HOLD, 'A legacy task', null)).id;
    task.crm = (await make(HOLD, 'A CRM task', 'CRM')).id;
    task.erp = (await make(HOLD, 'An ERP task', 'ERP')).id;
    task.optedCrm = (await make(OPTED, 'A CRM task where CRM is switched off', 'CRM')).id;
    task.privateCrm = (
        await prisma.task.create({
            data: { tenantId: HOLD, title: 'A CRM task on a private account', createdByUserId: userId, sourceModule: 'CRM', visibleToUserId: userId },
        })
    ).id;
    await prisma.taskComment.create({
        data: { tenantId: HOLD, taskId: task.privateCrm, body: 'A comment on the private task', createdByUserId: userId },
    });
    await prisma.taskLink.create({
        data: { tenantId: HOLD, taskId: task.crm, entityType: 'CONTROL', entityId: `control-${SUITE}` },
    });
    await prisma.taskComment.create({
        data: { tenantId: HOLD, taskId: task.crm, body: 'A comment on the CRM task', createdByUserId: userId },
    });
    await prisma.taskWatcher.create({ data: { tenantId: HOLD, taskId: task.crm, userId } });
});

afterAll(async () => {
    if (saved.crm === undefined) delete process.env.MODULE_PREVIEW_CRM_TENANTS;
    else process.env.MODULE_PREVIEW_CRM_TENANTS = saved.crm;
    if (saved.erp === undefined) delete process.env.MODULE_PREVIEW_ERP_TENANTS;
    else process.env.MODULE_PREVIEW_ERP_TENANTS = saved.erp;
    await deleteAuditRowsForTenants(prisma, TENANTS);
    await prisma.taskWatcher.deleteMany({ where: { tenantId: { in: TENANTS } } });
    await prisma.taskComment.deleteMany({ where: { tenantId: { in: TENANTS } } });
    await prisma.taskLink.deleteMany({ where: { tenantId: { in: TENANTS } } });
    await prisma.task.deleteMany({ where: { tenantId: { in: TENANTS } } });
    await prisma.tenantApiKey.deleteMany({ where: { tenantId: { in: TENANTS } } });
    // The last-OWNER guard admits removing an OWNER only from a soft-deleted workspace.
    await prisma.tenant.updateMany({ where: { id: { in: TENANTS } }, data: { deletedAt: new Date() } });
    await prisma.tenantMembership.deleteMany({ where: { tenantId: { in: TENANTS } } });
    await prisma.tenant.deleteMany({ where: { id: { in: TENANTS } } });
    await prisma.organization.deleteMany({ where: { id: orgId } });
    await deleteAuditRowsForUsers(prisma, [userId, otherId]);
    await prisma.user.deleteMany({ where: { id: { in: [userId, otherId] } } });
    await prisma.$disconnect();
});

describe('the reader decides what a request holds', () => {
    it('the workspace with the grant holds CRM; the one switched off holds nothing', async () => {
        expect(await readHeldModules({ id: HOLD, slug: HOLD, organizationId: orgId })).toEqual(['CRM']);
        expect(await readHeldModules({ id: OPTED, slug: OPTED, organizationId: orgId })).toEqual([]);
    });
});

describe('a module task is seen only by a request that holds its module', () => {
    it('holding CRM: the legacy task and the CRM tasks, never the ERP task', async () => {
        expect(await visibleIds(ctxFor(HOLD, ['CRM']))).toEqual([task.legacy, task.crm, task.privateCrm].sort());
    });

    it('holding nothing: the legacy task alone', async () => {
        expect(await visibleIds(ctxFor(HOLD, []))).toEqual([task.legacy]);
    });

    it('a context that never says (a job, until P02.3) holds nothing', async () => {
        expect(await visibleIds(ctxFor(HOLD))).toEqual([task.legacy]);
        const viaTenantDb = await withTenantDb(HOLD, async (db) =>
            (await db.task.findMany({ where: { tenantId: HOLD }, select: { id: true } })).map((t) => t.id),
        );
        expect(viaTenantDb).toEqual([task.legacy]);
    });

    it('the read-replica context binds the same answer', async () => {
        const ids = await runInTenantReadContext(ctxFor(HOLD, ['CRM']), async (db) =>
            (await db.task.findMany({ where: { tenantId: HOLD }, select: { id: true } })).map((t) => t.id).sort(),
        );
        expect(ids).toEqual([task.legacy, task.crm, task.privateCrm].sort());
        const none = await runInTenantReadContext(ctxFor(HOLD, []), async (db) =>
            db.task.count({ where: { tenantId: HOLD } }),
        );
        expect(none).toBe(1);
    });

    it('a name the registry does not know lists nothing', async () => {
        const forged = { ...ctxFor(HOLD), heldModules: ['CRM,ERP'] } as unknown as RequestContext;
        expect(await visibleIds(forged)).toEqual([task.legacy]);
    });

    it('the task usecases follow: listed and opened while held, a 404 when not', async () => {
        const holding = ctxFor(HOLD, ['CRM']);
        const notHolding = ctxFor(HOLD, []);
        expect((await listTasks(holding)).map((t) => t.id)).toContain(task.crm);
        expect((await listTasks(notHolding)).map((t) => t.id)).not.toContain(task.crm);
        expect((await getTask(holding, task.crm)).id).toBe(task.crm);
        expect(await refusal(getTask(notHolding, task.crm))).toBe('Task not found');
    });
});

describe('its links, comments and watchers follow the task', () => {
    it('seen while the module is held', async () => {
        expect(await childCounts(ctxFor(HOLD, ['CRM']), task.crm)).toEqual({ links: 1, comments: 1, watchers: 1 });
    });

    it('none of them seen when it is not', async () => {
        expect(await childCounts(ctxFor(HOLD, []), task.crm)).toEqual({ links: 0, comments: 0, watchers: 0 });
    });

    it('a comment cannot be written on a task the request cannot see', async () => {
        const message = await refusal(
            runInTenantContext(ctxFor(HOLD, []), (db) =>
                db.taskComment.create({
                    data: { tenantId: HOLD, taskId: task.crm, body: 'should not land', createdByUserId: userId },
                }),
            ),
        );
        expect(message).toMatch(/row-level security/);
        expect(await prisma.taskComment.count({ where: { taskId: task.crm } })).toBe(1);
    });
});

describe('a module task is written only by a request that holds its module', () => {
    /**
     * P05.1b: a module task is written only by its module's writer, which a
     * transaction names (`app.task_writer_module`). Named here directly, so
     * each refusal below is the row policy's and not the usecase's.
     */
    const asWriter = (db: { $executeRawUnsafe: (q: string, ...v: unknown[]) => Promise<number> }, moduleId: GrantedModuleId) =>
        db.$executeRawUnsafe(`SELECT set_config('app.task_writer_module', $1, true)`, moduleId);

    it('holding CRM writes a CRM task; holding nothing cannot', async () => {
        const written = await runInTenantContext(ctxFor(HOLD, ['CRM']), async (db) => {
            await asWriter(db, 'CRM');
            return db.task.create({ data: { tenantId: HOLD, title: 'Written while held', createdByUserId: userId, sourceModule: 'CRM' } });
        });
        expect(written.sourceModule).toBe('CRM');
        const message = await refusal(
            runInTenantContext(ctxFor(HOLD, []), async (db) => {
                await asWriter(db, 'CRM');
                return db.task.create({ data: { tenantId: HOLD, title: 'Not held', createdByUserId: userId, sourceModule: 'CRM' } });
            }),
        );
        expect(message).toMatch(/row-level security/);
        await prisma.task.delete({ where: { id: written.id } });
    });

    it('holding CRM without naming its writer cannot write a CRM task (P05.1b)', async () => {
        const message = await refusal(
            runInTenantContext(ctxFor(HOLD, ['CRM']), (db) =>
                db.task.create({ data: { tenantId: HOLD, title: 'No writer', createdByUserId: userId, sourceModule: 'CRM' } }),
            ),
        );
        expect(message).toMatch(/row-level security/);
        const renamed = await runInTenantContext(ctxFor(HOLD, ['CRM']), (db) =>
            db.task.updateMany({ where: { id: task.crm }, data: { title: 'Renamed without the writer' } }),
        );
        expect(renamed.count).toBe(0);
    });

    it('holding CRM cannot write an ERP task, whichever writer it names', async () => {
        for (const writer of ['CRM', 'ERP'] as const) {
            const message = await refusal(
                runInTenantContext(ctxFor(HOLD, ['CRM']), async (db) => {
                    await asWriter(db, writer);
                    return db.task.create({ data: { tenantId: HOLD, title: 'Wrong module', createdByUserId: userId, sourceModule: 'ERP' } });
                }),
            );
            expect(message).toMatch(/row-level security/);
        }
    });
});

describe('a task keeps its module', () => {
    it('no writer moves a task to the legacy product or another module, the owning role included', async () => {
        expect(await refusal(prisma.task.update({ where: { id: task.crm }, data: { sourceModule: null } }))).toMatch(
            /TASK_SOURCE_MODULE_FROZEN/,
        );
        expect(await refusal(prisma.task.update({ where: { id: task.legacy }, data: { sourceModule: 'CRM' } }))).toMatch(
            /TASK_SOURCE_MODULE_FROZEN/,
        );
        // Any other change to the row is untouched by the trigger.
        await prisma.task.update({ where: { id: task.crm }, data: { title: 'A CRM task, renamed' } });
        expect((await prisma.task.findUniqueOrThrow({ where: { id: task.crm } })).sourceModule).toBe('CRM');
    });
});

describe('an API key carries what its workspace holds', () => {
    it('a key of the holding workspace sees the CRM task; one of the switched-off workspace does not', async () => {
        const keyFor = async (tenantId: string, scopes = ['tasks:read', 'crm:read']) => {
            const { plaintext, keyHash, keyPrefix } = generateApiKey();
            await prisma.tenantApiKey.create({
                data: { tenantId, name: `tasks-${SUITE}`, keyPrefix, keyHash, scopes, createdById: userId },
            });
            const result = await verifyApiKey(plaintext, null);
            if (!result.valid) throw new Error(`key refused: ${result.reason}`);
            return result.ctx;
        };
        const holding = await keyFor(HOLD);
        expect(holding.heldModules).toEqual(['CRM']);
        expect(await visibleIds(holding)).toEqual([task.legacy, task.crm, task.privateCrm].sort());

        // P05.1a: a key without `crm:read` holds CRM and reads none of its tasks.
        const tasksOnly = await keyFor(HOLD, ['tasks:read']);
        expect(tasksOnly.heldModules).toEqual(['CRM']);
        expect(await visibleIds(tasksOnly)).toEqual([task.legacy]);

        const opted = await keyFor(OPTED);
        expect(opted.heldModules).toEqual([]);
        expect(await visibleIds(opted)).toEqual([]);
    });

    it('switching the module off for the workspace takes the task away from the next request', async () => {
        await prisma.tenantModuleOptOut.create({ data: { tenantId: HOLD, module: 'CRM' } });
        try {
            const held = await readHeldModules({ id: HOLD, slug: HOLD, organizationId: orgId });
            expect(held).toEqual([]);
            expect(await visibleIds(ctxFor(HOLD, held))).toEqual([task.legacy]);
        } finally {
            await prisma.tenantModuleOptOut.deleteMany({ where: { tenantId: HOLD, module: 'CRM' } });
        }
    });
});

describe('who may read a module\'s tasks narrows by its read key (P05.1a)', () => {
    const auditor = () => makeRequestContext(Role.AUDITOR, { tenantId: HOLD, tenantSlug: HOLD, userId, heldModules: ['CRM'] });
    const adminWithout = () => {
        const ctx = ctxFor(HOLD, ['CRM']);
        return { ...ctx, appPermissions: { ...ctx.appPermissions, crm: { ...ctx.appPermissions.crm, view: false } } } as RequestContext;
    };

    it('an auditor in a workspace holding CRM sees the legacy task alone', async () => {
        expect(auditor().appPermissions.crm.view).toBe(false);
        expect(await visibleIds(auditor())).toEqual([task.legacy]);
        expect(await childCounts(auditor(), task.crm)).toEqual({ links: 0, comments: 0, watchers: 0 });
    });

    it('the task list leaves the CRM task out, and opening it is a 404', async () => {
        expect((await listTasks(auditor())).map((t) => t.id)).toEqual([task.legacy]);
        expect(await refusal(getTask(auditor(), task.crm))).toBe('Task not found');
    });

    it('the key decides, not the role: an admin whose custom role drops crm.view sees no CRM task', async () => {
        expect(await visibleIds(adminWithout())).toEqual([task.legacy]);
    });

    it('nor may such a request write a CRM task', async () => {
        const message = await refusal(
            runInTenantContext(adminWithout(), async (db) => {
                await db.$executeRawUnsafe(`SELECT set_config('app.task_writer_module', 'CRM', true)`);
                return db.task.create({ data: { tenantId: HOLD, title: 'No read key', createdByUserId: userId, sourceModule: 'CRM' } });
            }),
        );
        expect(message).toMatch(/row-level security/);
    });
});

describe('a private module task is its person\'s alone (P05.1a)', () => {
    const ownerCtx = () => makeRequestContext(Role.OWNER, { tenantId: HOLD, tenantSlug: HOLD, userId: otherId, heldModules: ['CRM'] });

    it('the person it names sees it and its comment', async () => {
        expect(await visibleIds(ctxFor(HOLD, ['CRM']))).toContain(task.privateCrm);
        expect((await childCounts(ctxFor(HOLD, ['CRM']), task.privateCrm)).comments).toBe(1);
    });

    it('nobody else does, the workspace OWNER included: not the task, not its comment', async () => {
        expect(await visibleIds(ownerCtx())).toEqual([task.legacy, task.crm].sort());
        expect(await childCounts(ownerCtx(), task.privateCrm)).toEqual({ links: 0, comments: 0, watchers: 0 });
        expect(await refusal(getTask(ownerCtx(), task.privateCrm))).toBe('Task not found');
        expect((await listTasks(ownerCtx())).map((t) => t.id)).not.toContain(task.privateCrm);
    });

    it('a transaction naming no person (a job, withTenantDb) sees none', async () => {
        const noPerson = { ...ctxFor(HOLD, ['CRM']), userId: undefined } as unknown as RequestContext;
        expect(await visibleIds(noPerson)).toEqual([task.legacy, task.crm].sort());
        const viaTenantDb = await withTenantDb(HOLD, async (db) => db.task.count({ where: { id: task.privateCrm } }));
        expect(viaTenantDb).toBe(0);
    });

    it('nobody can change it, or make a task private to somebody else', async () => {
        const changed = await runInTenantContext(ownerCtx(), (db) =>
            db.task.updateMany({ where: { id: task.privateCrm }, data: { title: 'Taken over' } }),
        );
        expect(changed.count).toBe(0);
        const message = await refusal(
            runInTenantContext(ownerCtx(), (db) =>
                db.task.create({
                    data: { tenantId: HOLD, title: 'For somebody else', createdByUserId: otherId, sourceModule: 'CRM', visibleToUserId: userId },
                }),
            ),
        );
        expect(message).toMatch(/row-level security/);
        expect((await prisma.task.findUniqueOrThrow({ where: { id: task.privateCrm } })).title).toBe('A CRM task on a private account');
    });

    it('only a module task is ever private: the database refuses a private legacy task', async () => {
        expect(
            await refusal(
                prisma.task.create({ data: { tenantId: HOLD, title: 'Private legacy', createdByUserId: userId, visibleToUserId: userId } }),
            ),
        ).toMatch(/Task_visible_to_only_on_module_task/);
    });
});

describe('the activity of a task follows the task', () => {
    beforeAll(async () => {
        for (const id of [task.legacy, task.crm, task.privateCrm]) {
            await runInTenantContext(ctxFor(HOLD, ['CRM']), (db) =>
                logEvent(db, ctxFor(HOLD, ['CRM']), {
                    action: 'TASK_UPDATED',
                    entityType: 'Task',
                    entityId: id,
                    detailsJson: { category: 'entity_lifecycle', entityName: 'Task', operation: 'updated', summary: 'Updated' },
                }),
            );
        }
    });

    it('whoever opens the task reads its activity', async () => {
        const holding = ctxFor(HOLD, ['CRM']);
        for (const id of [task.legacy, task.crm, task.privateCrm]) {
            expect((await getTask(holding, id)).id).toBe(id);
            expect((await getTaskActivity(holding, id)).map((row) => row.entityId)).toContain(id);
        }
    });

    it('a task on a private record is not found for anybody else, the OWNER included', async () => {
        const owner = makeRequestContext(Role.OWNER, { tenantId: HOLD, tenantSlug: HOLD, userId: otherId, heldModules: ['CRM'] });
        expect(await refusal(getTask(owner, task.privateCrm))).toBe('Task not found');
        expect(await refusal(getTaskActivity(owner, task.privateCrm))).toBe('Task not found');
    });

    it('a module task is not found without its module', async () => {
        expect(await refusal(getTaskActivity(ctxFor(HOLD, []), task.crm))).toBe('Task not found');
        expect((await getTaskActivity(ctxFor(HOLD, []), task.legacy)).length).toBeGreaterThan(0);
    });

    it('a task that does not exist is not found', async () => {
        expect(await refusal(getTaskActivity(ctxFor(HOLD, ['CRM']), 'no-such-task'))).toBe('Task not found');
    });
});
