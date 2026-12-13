/**
 * A MODULE'S WORK IN THE BACKGROUND FOLLOWS THE MODULE (Inflect Business
 * P02.3, decisions U23 and U26), against the real database with row-level
 * security live.
 *
 * Three rules a job must keep, each read when the job RUNS:
 *
 *   - a module's own job (`crm-…` / `erp-…`) runs only for a workspace that
 *     holds the module now, asked by the executor registry;
 *   - a job's context carries the modules its workspace holds, so the task
 *     engine's row policy shows it the module's tasks there and nowhere else,
 *     and every key of a module it does not hold is off;
 *   - a job that reads the task engine across workspaces through the owning
 *     client, which the row policy does not bind, keeps a module's rows only
 *     where the workspace holds the module.
 *
 * The reader behind all three is the request's: the release flag, the
 * organization's live grant, and no opt-out.
 */
import { PrismaClient, Role } from '@prisma/client';
import { randomUUID } from 'crypto';

import { prismaTestClient } from '../helpers/db';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { tenantSystemUserId } from '@/lib/tenant-system-user';
import {
    keepRowsOfHeldModules,
    readHeldModulesById,
    readHeldModulesByTenantIds,
    readModuleJobAdmission,
} from '@/lib/server/module-grants.server';
import {
    buildSystemContext,
    buildTenantSystemJobContext,
    resolveInitiatorContext,
    resolveMemberContext,
} from '@/app-layer/context-system';
import { executorRegistry } from '@/app-layer/jobs/executor-registry';
import type { JobName, JobRunResult } from '@/app-layer/jobs/types';
import { runInTenantContext } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';
import type { GrantedModuleId } from '@/lib/modules/gate';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const SUITE = randomUUID().slice(0, 8);
const ORG = `module-jobs-org-${SUITE}`;
/** Holds CRM: flagged, its organization granted CRM, no opt-out. */
const HOLD = `module-jobs-hold-${SUITE}`;
/** Flagged and under the same organization, but switched off for CRM. */
const OPTED = `module-jobs-opted-${SUITE}`;
/** Under the same organization, but the release flag does not name it. */
const UNFLAGGED = `module-jobs-unflagged-${SUITE}`;
/** Flagged and granted, then soft-deleted. */
const DELETED = `module-jobs-deleted-${SUITE}`;
const TENANTS = [HOLD, OPTED, UNFLAGGED, DELETED];
const EMAIL = `module-jobs-${SUITE}@example.test`;

const saved = { crm: process.env.MODULE_PREVIEW_CRM_TENANTS, erp: process.env.MODULE_PREVIEW_ERP_TENANTS };
let orgId = '';
let userId = '';
const task: Record<'legacy' | 'crm' | 'erp' | 'optedLegacy' | 'optedCrm', string> = {
    legacy: '',
    crm: '',
    erp: '',
    optedLegacy: '',
    optedCrm: '',
};

const visibleIds = (ctx: RequestContext) =>
    runInTenantContext(ctx, async (db) =>
        (await db.task.findMany({ where: { tenantId: ctx.tenantId }, select: { id: true } })).map((t) => t.id).sort(),
    );

beforeAll(async () => {
    process.env.MODULE_PREVIEW_CRM_TENANTS = [HOLD, OPTED, DELETED].join(',');
    delete process.env.MODULE_PREVIEW_ERP_TENANTS;
    const org = await prisma.organization.create({ data: { name: ORG, slug: ORG } });
    orgId = org.id;
    await prisma.organizationModuleGrant.create({ data: { organizationId: org.id, module: 'CRM' } });
    for (const t of TENANTS) {
        await prisma.tenant.create({ data: { id: t, name: t, slug: t, organizationId: org.id } });
    }
    await prisma.tenant.update({ where: { id: DELETED }, data: { deletedAt: new Date() } });
    await prisma.tenantModuleOptOut.create({ data: { tenantId: OPTED, module: 'CRM' } });
    const user = await prisma.user.create({ data: { email: EMAIL, emailHash: hashForLookup(EMAIL) } });
    userId = user.id;
    for (const t of [HOLD, OPTED]) {
        await prisma.tenantMembership.create({ data: { tenantId: t, userId, role: Role.ADMIN } });
    }

    // Written as the owning role, as a seed would: the row policy binds
    // `app_user`, never the owner.
    const make = (tenantId: string, title: string, sourceModule: GrantedModuleId | null) =>
        prisma.task.create({ data: { tenantId, title, createdByUserId: userId, sourceModule } });
    task.legacy = (await make(HOLD, 'A legacy task', null)).id;
    task.crm = (await make(HOLD, 'A CRM task', 'CRM')).id;
    task.erp = (await make(HOLD, 'An ERP task', 'ERP')).id;
    task.optedLegacy = (await make(OPTED, 'A legacy task where CRM is switched off', null)).id;
    task.optedCrm = (await make(OPTED, 'A CRM task where CRM is switched off', 'CRM')).id;
});

afterAll(async () => {
    if (saved.crm === undefined) delete process.env.MODULE_PREVIEW_CRM_TENANTS;
    else process.env.MODULE_PREVIEW_CRM_TENANTS = saved.crm;
    if (saved.erp === undefined) delete process.env.MODULE_PREVIEW_ERP_TENANTS;
    else process.env.MODULE_PREVIEW_ERP_TENANTS = saved.erp;
    await deleteAuditRowsForTenants(prisma, TENANTS);
    await prisma.task.deleteMany({ where: { tenantId: { in: TENANTS } } });
    await prisma.tenantMembership.deleteMany({ where: { tenantId: { in: TENANTS } } });
    await prisma.tenantModuleOptOut.deleteMany({ where: { tenantId: { in: TENANTS } } });
    await prisma.tenant.deleteMany({ where: { id: { in: TENANTS } } });
    await prisma.organization.deleteMany({ where: { id: orgId } });
    const systemUsers = TENANTS.map(tenantSystemUserId);
    await deleteAuditRowsForUsers(prisma, [userId, ...systemUsers]);
    await prisma.user.deleteMany({ where: { id: { in: [userId, ...systemUsers] } } });
    await prisma.$disconnect();
});

describe('the reader a job asks, by workspace id', () => {
    it('holding, switched off, unflagged, soft-deleted and unknown workspaces', async () => {
        expect(await readHeldModulesById(HOLD)).toEqual(['CRM']);
        expect(await readHeldModulesById(OPTED)).toEqual([]);
        expect(await readHeldModulesById(UNFLAGGED)).toEqual([]);
        expect(await readHeldModulesById(DELETED)).toEqual([]);
        expect(await readHeldModulesById(`no-such-workspace-${SUITE}`)).toEqual([]);
    });

    it('many at once give the same answers, one entry per id asked', async () => {
        const held = await readHeldModulesByTenantIds([HOLD, OPTED, UNFLAGGED, DELETED, HOLD, `nope-${SUITE}`]);
        expect(Object.fromEntries(held)).toEqual({
            [HOLD]: ['CRM'],
            [OPTED]: [],
            [UNFLAGGED]: [],
            [DELETED]: [],
            [`nope-${SUITE}`]: [],
        });
    });

    it('a withdrawn grant is read at once: nothing is held', async () => {
        await prisma.organizationModuleGrant.updateMany({
            where: { organizationId: orgId, module: 'CRM' },
            data: { revokedAt: new Date() },
        });
        try {
            expect(await readHeldModulesById(HOLD)).toEqual([]);
            expect(await readModuleJobAdmission('CRM', { tenantId: HOLD })).toEqual({
                admitted: false,
                reason: 'MODULE_NOT_HELD',
            });
        } finally {
            await prisma.organizationModuleGrant.updateMany({
                where: { organizationId: orgId, module: 'CRM' },
                data: { revokedAt: null },
            });
        }
        expect(await readHeldModulesById(HOLD)).toEqual(['CRM']);
    });
});

describe('a module job is admitted only where its module is held', () => {
    it('admits the workspace that holds it, with what it holds', async () => {
        expect(await readModuleJobAdmission('CRM', { tenantId: HOLD, other: 1 })).toEqual({
            admitted: true,
            heldModules: ['CRM'],
        });
    });

    it('refuses a workspace that does not hold it, and a module nobody granted', async () => {
        for (const tenantId of [OPTED, UNFLAGGED, DELETED]) {
            expect(await readModuleJobAdmission('CRM', { tenantId })).toEqual({
                admitted: false,
                reason: 'MODULE_NOT_HELD',
            });
        }
        expect(await readModuleJobAdmission('ERP', { tenantId: HOLD })).toEqual({
            admitted: false,
            reason: 'MODULE_NOT_HELD',
        });
    });

    it('refuses a payload that names no workspace', async () => {
        for (const payload of [undefined, null, {}, { tenantId: '' }, { tenantId: '  ' }, { tenantId: 7 }, 'x']) {
            expect(await readModuleJobAdmission('CRM', payload)).toEqual({ admitted: false, reason: 'NO_TENANT' });
        }
    });

    it('the registry runs the job for the holding workspace and pauses it for the one switched off', async () => {
        const ran: string[] = [];
        const CRM_JOB = `crm-fixture-sweep-${SUITE}` as JobName;
        executorRegistry.register(CRM_JOB, (async (payload: { tenantId: string }) => {
            ran.push(payload.tenantId);
            return {
                jobName: CRM_JOB,
                jobRunId: 'fixture',
                success: true,
                startedAt: new Date().toISOString(),
                completedAt: new Date().toISOString(),
                durationMs: 1,
                itemsScanned: 1,
                itemsActioned: 1,
                itemsSkipped: 0,
            } satisfies JobRunResult;
        }) as never);

        const held = await executorRegistry.execute(CRM_JOB, { tenantId: HOLD } as never);
        const opted = await executorRegistry.execute(CRM_JOB, { tenantId: OPTED } as never);

        expect(ran).toEqual([HOLD]);
        expect(held).toMatchObject({ success: true, itemsActioned: 1 });
        expect(held.pausedFor).toBeUndefined();
        expect(opted).toMatchObject({ success: true, itemsActioned: 0, pausedFor: { module: 'CRM', reason: 'MODULE_NOT_HELD' } });
    });
});

describe("a job's context carries the modules its workspace holds", () => {
    it('the system job context: sees the module task where it is held, not where it is switched off', async () => {
        const held = await buildTenantSystemJobContext({ tenantId: HOLD, job: 'module-jobs-fixture' });
        const opted = await buildTenantSystemJobContext({ tenantId: OPTED, job: 'module-jobs-fixture' });
        expect(held.heldModules).toEqual(['CRM']);
        expect(opted.heldModules).toBeUndefined();
        expect(await visibleIds(held)).toEqual([task.legacy, task.crm].sort());
        expect(await visibleIds(opted)).toEqual([task.optedLegacy]);
    });

    it('a context built with no read holds nothing and sees no module task', async () => {
        const ctx = buildSystemContext({ tenantId: HOLD, job: 'module-jobs-fixture' });
        expect(ctx.heldModules).toBeUndefined();
        expect(await visibleIds(ctx)).toEqual([task.legacy]);
    });

    it("a member's context, and an initiator's, read the workspace's modules when the job runs", async () => {
        const member = await resolveMemberContext({ tenantId: HOLD, userId, job: 'module-jobs-fixture' });
        const initiator = await resolveInitiatorContext({ tenantId: HOLD, userId, requestId: `module-jobs-${SUITE}` });
        const optedMember = await resolveMemberContext({ tenantId: OPTED, userId, job: 'module-jobs-fixture' });
        expect(member?.heldModules).toEqual(['CRM']);
        expect(initiator?.heldModules).toEqual(['CRM']);
        expect(optedMember?.heldModules).toBeUndefined();
        expect(await visibleIds(member!)).toEqual([task.legacy, task.crm].sort());
        expect(await visibleIds(optedMember!)).toEqual([task.optedLegacy]);
    });

    it('a module the workspace does not hold leaves every one of its keys off', async () => {
        const member = await resolveMemberContext({ tenantId: HOLD, userId, job: 'module-jobs-fixture' });
        const system = await buildTenantSystemJobContext({ tenantId: HOLD, job: 'module-jobs-fixture' });
        for (const ctx of [member!, system]) {
            const erp = (ctx.appPermissions as unknown as Record<string, Record<string, boolean> | undefined>).erp;
            for (const value of Object.values(erp ?? {})) expect(value).toBe(false);
        }
    });
});

describe('a cross-workspace job reading through the owning client keeps only the held modules’ rows', () => {
    it('keeps every legacy row and a module row only where its workspace holds the module', async () => {
        const rows = await prisma.task.findMany({
            where: { tenantId: { in: [HOLD, OPTED] } },
            select: { id: true, tenantId: true, sourceModule: true },
        });
        expect(rows).toHaveLength(5);
        const kept = (await keepRowsOfHeldModules(rows)).map((r) => r.id).sort();
        expect(kept).toEqual([task.legacy, task.crm, task.optedLegacy].sort());
    });

    it('rows with no module are returned as they are, with no read', async () => {
        const rows = [{ tenantId: HOLD, sourceModule: null }, { tenantId: OPTED, sourceModule: null }];
        expect(await keepRowsOfHeldModules(rows)).toEqual(rows);
    });

    it('with the release flag naming nobody, every module row is dropped', async () => {
        const flag = process.env.MODULE_PREVIEW_CRM_TENANTS;
        delete process.env.MODULE_PREVIEW_CRM_TENANTS;
        try {
            const rows = await prisma.task.findMany({
                where: { tenantId: { in: [HOLD, OPTED] } },
                select: { id: true, tenantId: true, sourceModule: true },
            });
            expect((await keepRowsOfHeldModules(rows)).map((r) => r.id).sort()).toEqual(
                [task.legacy, task.optedLegacy].sort(),
            );
            expect(await readHeldModulesById(HOLD)).toEqual([]);
        } finally {
            process.env.MODULE_PREVIEW_CRM_TENANTS = flag;
        }
    });
});
