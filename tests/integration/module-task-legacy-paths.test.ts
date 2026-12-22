/**
 * THE LEGACY PATHS LEAVE A MODULE'S TASK TO ITS MODULE, against the real
 * database with row-level security live.
 *
 * A CRM task lives in the same table as a legacy one, and a person in a
 * workspace holding CRM sees it. Seeing it is not writing it: the generic
 * usecases refuse by name (`MODULE_TASK_OWN_ROUTES`), evidence included,
 * whichever door the evidence comes through. And its deadline is reminded by
 * the module, once per due version, so the daily deadline digest reads the
 * legacy product's tasks alone.
 */
process.env.STORAGE_PROVIDER = 'local';
process.env.FILE_STORAGE_ROOT = process.env.FILE_STORAGE_ROOT || '/tmp/test-module-task-legacy-paths';

import { PrismaClient, Role } from '@prisma/client';
import { randomUUID } from 'crypto';

import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { runDeadlineMonitor } from '@/app-layer/jobs/deadline-monitor';
import { uploadEvidenceFile } from '@/app-layer/usecases/evidence';
import { getTask, linkTaskEvidence, unlinkTaskEvidence } from '@/app-layer/usecases/task';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const SUITE = randomUUID().slice(0, 8);
const TENANT = `module-task-legacy-${SUITE}`;
const EMAIL = `module-task-legacy-${SUITE}@example.test`;

const savedFlag = process.env.MODULE_PREVIEW_CRM_TENANTS;
let orgId = '';
let userId = '';
const task = { legacy: '', crm: '' };

const ctx = () => makeRequestContext(Role.ADMIN, {
    tenantId: TENANT, tenantSlug: TENANT, userId, heldModules: ['CRM'],
});
const upload = (taskId: string, name: string) =>
    uploadEvidenceFile(ctx(), new File([`${name} ${randomUUID()}`], `${name}.txt`, { type: 'text/plain' }), {
        title: name, taskId,
    });

beforeAll(async () => {
    // Held for real, so the digest leaves the CRM task out by rule and not
    // because the workspace does not hold the module.
    process.env.MODULE_PREVIEW_CRM_TENANTS = TENANT;
    const org = await prisma.organization.create({ data: { name: TENANT, slug: `${TENANT}-org` } });
    orgId = org.id;
    await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'CRM' } });
    await prisma.tenant.create({ data: { id: TENANT, name: TENANT, slug: TENANT, organizationId: orgId } });
    const user = await prisma.user.create({ data: { email: EMAIL, emailHash: hashForLookup(EMAIL) } });
    userId = user.id;
    await prisma.tenantMembership.create({ data: { tenantId: TENANT, userId, role: Role.ADMIN } });

    const dueAt = new Date(Date.now() + 86_400_000);
    const make = (title: string, sourceModule: 'CRM' | null) =>
        prisma.task.create({
            data: { tenantId: TENANT, title, createdByUserId: userId, assigneeUserId: userId, dueAt, sourceModule },
        });
    task.legacy = (await make('A legacy task', null)).id;
    task.crm = (await make('A CRM task', 'CRM')).id;
});

afterAll(async () => {
    if (savedFlag === undefined) delete process.env.MODULE_PREVIEW_CRM_TENANTS;
    else process.env.MODULE_PREVIEW_CRM_TENANTS = savedFlag;
    const where = { tenantId: TENANT };
    await deleteAuditRowsForTenants(prisma, [TENANT]);
    await prisma.notification.deleteMany({ where });
    await prisma.evidence.deleteMany({ where });
    await prisma.fileRecord.deleteMany({ where });
    await prisma.task.deleteMany({ where });
    await prisma.tenantMembership.deleteMany({ where });
    await prisma.tenant.deleteMany({ where: { id: TENANT } });
    await prisma.organization.deleteMany({ where: { id: orgId } });
    await deleteAuditRowsForUsers(prisma, [userId]);
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.$disconnect();
});

it('the person sees both tasks, so a refusal below is about writing', async () => {
    expect((await getTask(ctx(), task.legacy)).id).toBe(task.legacy);
    expect((await getTask(ctx(), task.crm)).id).toBe(task.crm);
});

describe('the daily deadline digest', () => {
    it('lists the legacy task and leaves the CRM task to CRM', async () => {
        const { items } = await runDeadlineMonitor({ tenantId: TENANT });
        expect(items.filter((i) => i.entityType === 'TASK').map((i) => i.entityId)).toEqual([task.legacy]);
    });
});

describe('evidence on a task', () => {
    it('an upload naming a CRM task is refused by name and records nothing', async () => {
        await expect(upload(task.crm, 'refused')).rejects.toMatchObject({
            status: 409, details: { reason: 'MODULE_TASK_OWN_ROUTES' },
        });
        expect(await prisma.evidence.count({ where: { tenantId: TENANT } })).toBe(0);
        expect(await prisma.fileRecord.count({ where: { tenantId: TENANT } })).toBe(0);
    });

    it('an upload naming a legacy task still attaches to it', async () => {
        const evidence = await upload(task.legacy, 'attached');
        const row = await prisma.evidence.findUniqueOrThrow({ where: { id: evidence.id }, select: { taskId: true } });
        expect(row.taskId).toBe(task.legacy);
        await unlinkTaskEvidence(ctx(), task.legacy, evidence.id);
        expect((await prisma.evidence.findUniqueOrThrow({ where: { id: evidence.id } })).taskId).toBeNull();
    });

    it('linking to a CRM task, and detaching from one, are refused by name', async () => {
        await expect(linkTaskEvidence(ctx(), task.crm, { url: 'https://example.test/a' })).rejects.toMatchObject({
            details: { reason: 'MODULE_TASK_OWN_ROUTES' },
        });
        const row = await prisma.evidence.create({
            data: { tenantId: TENANT, title: 'On a CRM task', type: 'TEXT', content: 'x', taskId: task.crm },
        });
        await expect(unlinkTaskEvidence(ctx(), task.crm, row.id)).rejects.toMatchObject({
            details: { reason: 'MODULE_TASK_OWN_ROUTES' },
        });
        expect((await prisma.evidence.findUniqueOrThrow({ where: { id: row.id } })).taskId).toBe(task.crm);
    });
});
