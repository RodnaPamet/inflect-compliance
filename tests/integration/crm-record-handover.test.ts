/**
 * CRM — a sales manager hands over the private records of an owner who left
 * (owner decision, 2027-01-01), against the real database with row-level
 * security live.
 *
 * What it proves: before the handover nobody can open a departed owner's
 * private account or its tasks, the manager included; after it the new owner
 * owns the accounts, the deals there and the private people, the open tasks
 * are theirs and read by them alone, and the move is recorded (one audit row,
 * one `TASK_REASSIGNED` fact per task). Refused: an owner who is still a
 * member, a key, a target who cannot read CRM, the same person twice, and a
 * target whose membership ends while the handover runs: their deactivation
 * waits for it, or it waits for the deactivation and then moves nothing.
 */
import { randomUUID } from 'crypto';
import { PrismaClient, Role } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { resolveTenantContext } from '@/lib/tenant-context';
import type { RequestContext } from '@/app-layer/types';
import { createCrmAccount, getCrmAccount } from '@/app-layer/usecases/crm/accounts';
import { createCrmDeal } from '@/app-layer/usecases/crm/deals';
import { createCrmPerson } from '@/app-layer/usecases/crm/people';
import { createCrmTask, getCrmTask } from '@/app-layer/usecases/crm/tasks';
import { handOverCrmRecords, listCrmDepartedOwners } from '@/app-layer/usecases/crm/record-handover';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(240_000);

const SUITE = randomUUID().slice(0, 8);
const ORG = `crh-${SUITE}`;
const T1 = `crh-t1-${SUITE}`;
const TENANTS = [T1];
const saved = process.env.MODULE_PREVIEW_CRM_TENANTS;
let orgId = '';
const user: Record<'owner' | 'manager' | 'leaver' | 'heir' | 'auditor' | 'stayer' | 'leaver2' | 'heir2', string> = {
    leaver2: '',
    heir2: '',
    owner: '',
    manager: '',
    leaver: '',
    heir: '',
    auditor: '',
    stayer: '',
};

async function ctxOf(userId: string): Promise<RequestContext> {
    const t = await resolveTenantContext({ tenantId: T1 }, userId);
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
        return 'RESOLVED';
    } catch (e) {
        const err = e as { details?: { reason?: string }; message: string };
        return err.details?.reason ?? err.message;
    }
}

let privateAccount = '';
let dealId = '';
let openTask = '';
let personId = '';
let raceAccount = '';
let raceTask = '';

beforeAll(async () => {
    process.env.MODULE_PREVIEW_CRM_TENANTS = TENANTS.join(',');
    orgId = (await prisma.organization.create({ data: { name: ORG, slug: ORG } })).id;
    await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'CRM' } });
    await prisma.tenant.create({ data: { id: T1, name: T1, slug: T1, organizationId: orgId } });
    for (const k of Object.keys(user) as (keyof typeof user)[]) {
        const email = `crh-${k}-${SUITE}@example.test`;
        user[k] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: `CRH ${k}` } })).id;
    }
    await prisma.tenantMembership.createMany({
        data: [
            { tenantId: T1, userId: user.owner, role: Role.OWNER },
            { tenantId: T1, userId: user.manager, role: Role.ADMIN },
            { tenantId: T1, userId: user.leaver, role: Role.EDITOR },
            { tenantId: T1, userId: user.heir, role: Role.EDITOR },
            { tenantId: T1, userId: user.auditor, role: Role.AUDITOR },
            { tenantId: T1, userId: user.stayer, role: Role.EDITOR },
            { tenantId: T1, userId: user.leaver2, role: Role.EDITOR },
            { tenantId: T1, userId: user.heir2, role: Role.EDITOR },
        ],
    });
    const leaver = await ctxOf(user.leaver);
    privateAccount = (await createCrmAccount(leaver, { name: `Kept close ${SUITE}`, visibility: 'PRIVATE' })).id;
    dealId = (await createCrmDeal(leaver, { accountId: privateAccount, title: 'Renewal', amount: '1200.00' })).deal.id;
    openTask = (await createCrmTask(leaver, { accountId: privateAccount, title: 'Call the buyer' })).task.id;
    personId = (await createCrmPerson(leaver, { fullName: `Mira Kept ${SUITE}`, visibility: 'PRIVATE' })).id;
    const stayer = await ctxOf(user.stayer);
    await createCrmAccount(stayer, { name: `Still mine ${SUITE}`, visibility: 'PRIVATE' });
    const leaver2 = await ctxOf(user.leaver2);
    raceAccount = (await createCrmAccount(leaver2, { name: `Raced ${SUITE}`, visibility: 'PRIVATE' })).id;
    raceTask = (await createCrmTask(leaver2, { accountId: raceAccount, title: 'Send the offer' })).task.id;
    // The seller leaves. The second one leaves in the race tests below.
    await prisma.tenantMembership.deleteMany({ where: { tenantId: T1, userId: user.leaver } });
});

afterAll(async () => {
    if (saved === undefined) delete process.env.MODULE_PREVIEW_CRM_TENANTS;
    else process.env.MODULE_PREVIEW_CRM_TENANTS = saved;
    const inTenants = { where: { tenantId: { in: TENANTS } } };
    await deleteAuditRowsForTenants(prisma, TENANTS);
    await prisma.taskReminder.deleteMany(inTenants);
    await prisma.taskComment.deleteMany(inTenants);
    await prisma.taskLink.deleteMany(inTenants);
    await prisma.task.deleteMany(inTenants);
    await prisma.taskKeySequence.deleteMany(inTenants);
    await prisma.moduleOutboxEvent.deleteMany(inTenants);
    await prisma.crmStageChange.deleteMany(inTenants);
    await prisma.crmDeal.deleteMany(inTenants);
    await prisma.crmStage.deleteMany(inTenants);
    await prisma.crmPipeline.deleteMany(inTenants);
    await prisma.crmTimelineEvent.deleteMany(inTenants);
    await prisma.crmPerson.deleteMany(inTenants);
    await prisma.crmAccount.deleteMany(inTenants);
    await prisma.tenant.updateMany({ where: { id: { in: TENANTS } }, data: { deletedAt: new Date() } });
    await prisma.tenantMembership.deleteMany(inTenants);
    await prisma.user.deleteMany({ where: { id: { in: TENANTS.map((t) => `sys_${t}`) } } });
    await prisma.tenant.deleteMany({ where: { id: { in: TENANTS } } });
    await prisma.organization.deleteMany({ where: { id: orgId } });
    const userIds = Object.values(user);
    await deleteAuditRowsForUsers(prisma, userIds);
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
});

describe('handing over a departed owner’s private records', () => {
    it('lists the owner who left, not the one who stays, and names no record', async () => {
        const listed = await listCrmDepartedOwners(await ctxOf(user.manager));
        expect(listed.truncated).toBe(false);
        expect(listed.owners).toEqual([
            { userId: user.leaver, name: 'CRH leaver', privateAccounts: 1, privatePeople: 1, deals: 1 },
        ]);
    });

    it('refuses what it must', async () => {
        const manager = await ctxOf(user.manager);
        expect(await reasonOf(handOverCrmRecords(manager, { fromUserId: user.stayer, toUserId: user.heir }))).toBe(
            'CRM_HANDOVER_OWNER_STILL_MEMBER',
        );
        expect(await reasonOf(handOverCrmRecords(manager, { fromUserId: user.leaver, toUserId: user.leaver }))).toBe(
            'CRM_HANDOVER_SAME_PERSON',
        );
        expect(await reasonOf(handOverCrmRecords(manager, { fromUserId: user.leaver, toUserId: user.auditor }))).toBe(
            'CRM_HANDOVER_TARGET_CANNOT_READ',
        );
        const key = { ...manager, apiKeyId: 'key-1' } as RequestContext;
        expect(await reasonOf(handOverCrmRecords(key, { fromUserId: user.leaver, toUserId: user.heir }))).toBe(
            'CRM_HANDOVER_NEEDS_A_PERSON',
        );
        const seller = await ctxOf(user.heir);
        expect(await reasonOf(handOverCrmRecords(seller, { fromUserId: user.leaver, toUserId: user.heir }))).toBe(
            'CRM_TEAM_MANAGE_REQUIRED',
        );
        expect(await reasonOf(listCrmDepartedOwners(seller))).toBe('CRM_TEAM_MANAGE_REQUIRED');
    });

    it('before it nobody opens them; after it the new owner owns them, alone, and the move is recorded', async () => {
        const manager = await ctxOf(user.manager);
        const heir = await ctxOf(user.heir);
        for (const who of [manager, heir, await ctxOf(user.owner)]) {
            expect(await reasonOf(getCrmAccount(who, privateAccount))).not.toBe('RESOLVED');
            expect(await reasonOf(getCrmTask(who, openTask))).toBe('MODULE_TASK_NOT_FOUND');
        }

        const moved = await handOverCrmRecords(manager, { fromUserId: user.leaver, toUserId: user.heir });
        expect(moved).toEqual({ accounts: 1, people: 1, deals: 1, tasks: 1, more: false });

        const account = await getCrmAccount(heir, privateAccount);
        expect(account).toMatchObject({ ownerUserId: user.heir, visibility: 'PRIVATE' });
        expect((await prisma.crmDeal.findUniqueOrThrow({ where: { id: dealId } })).ownerUserId).toBe(user.heir);
        expect((await prisma.crmPerson.findUniqueOrThrow({ where: { id: personId } })).ownerUserId).toBe(user.heir);
        expect(await getCrmTask(heir, openTask)).toMatchObject({ assigneeUserId: user.heir, private: true });
        // Still private: the manager who handed it over opens neither.
        expect(await reasonOf(getCrmAccount(manager, privateAccount))).not.toBe('RESOLVED');
        expect(await reasonOf(getCrmTask(manager, openTask))).toBe('MODULE_TASK_NOT_FOUND');

        const facts = await prisma.crmTimelineEvent.findMany({
            where: { tenantId: T1, kind: 'TASK_REASSIGNED', dataJson: { path: ['taskId'], equals: openTask } },
        });
        expect(facts).toHaveLength(1);
        expect(facts[0].dataJson).toMatchObject({ assigneeUserId: user.heir, cause: 'OWNER_LEFT' });
        const audit = await prisma.auditLog.findMany({ where: { tenantId: T1, action: 'CRM_RECORDS_HANDED_OVER' } });
        expect(audit).toHaveLength(1);
        expect(audit[0]).toMatchObject({ userId: user.manager, entityId: user.leaver });
        expect(audit[0].detailsJson).toMatchObject({ toUserId: user.heir, accountIds: [privateAccount], personIds: [personId] });

        // Nothing left to hand over, and a second run moves nothing.
        expect((await listCrmDepartedOwners(manager)).owners).toEqual([]);
        expect(await handOverCrmRecords(manager, { fromUserId: user.leaver, toUserId: user.heir })).toEqual({
            accounts: 0,
            people: 0,
            deals: 0,
            tasks: 0,
            more: false,
        });
        expect(await prisma.auditLog.count({ where: { tenantId: T1, action: 'CRM_RECORDS_HANDED_OVER' } })).toBe(1);
    });

    it('the release functions do nothing for an owner who is still a member', async () => {
        const stayer = await ctxOf(user.stayer);
        const acc = await prisma.crmAccount.findFirstOrThrow({ where: { tenantId: T1, ownerUserId: user.stayer } });
        const { task } = await createCrmTask(stayer, { accountId: acc.id, title: 'Mine alone' });
        const manager = await ctxOf(user.manager);
        const { runInTenantContext } = await import('@/lib/db-context');
        const released = await runInTenantContext(manager, (db) =>
            db.$queryRaw<Array<{ n: number }>>`SELECT crm_release_departed_owner_tasks(${user.stayer}, ${[acc.id]}::text[]) AS n`,
        );
        expect(Number(released[0].n)).toBe(0);
        expect((await prisma.task.findUniqueOrThrow({ where: { id: task.id } })).visibleToUserId).toBe(user.stayer);
    });

    it('a deactivation of the new owner that lands during the handover is seen, and nothing moves', async () => {
        const manager = await ctxOf(user.manager);
        await prisma.tenantMembership.deleteMany({ where: { tenantId: T1, userId: user.leaver2 } });
        let commit: () => void = () => undefined;
        const held = new Promise<void>((resolve) => { commit = resolve; });
        let deactivated: () => void = () => undefined;
        const locked = new Promise<void>((resolve) => { deactivated = resolve; });
        // The new owner is deactivated in a transaction that has not committed yet.
        const deactivation = prisma.$transaction(async (tx) => {
            await tx.tenantMembership.updateMany({ where: { tenantId: T1, userId: user.heir2 }, data: { status: 'DEACTIVATED' } });
            deactivated();
            await held;
        }, { timeout: 60_000 });
        await locked;
        const handover = reasonOf(handOverCrmRecords(manager, { fromUserId: user.leaver2, toUserId: user.heir2 }));
        // The handover waits for the deactivation, which then commits.
        await new Promise((r) => setTimeout(r, 750));
        commit();
        await deactivation;
        expect(await handover).toBe('CRM_HANDOVER_TARGET_NOT_ACTIVE');

        // Nothing moved: the account is still the leaver's, and its task still read by them alone.
        expect((await prisma.crmAccount.findUniqueOrThrow({ where: { id: raceAccount } })).ownerUserId).toBe(user.leaver2);
        expect((await prisma.task.findUniqueOrThrow({ where: { id: raceTask } })).visibleToUserId).toBe(user.leaver2);
        await prisma.tenantMembership.updateMany({ where: { tenantId: T1, userId: user.heir2 }, data: { status: 'ACTIVE' } });
    });

    it('a deactivation of the new owner waits for the handover, whose tasks stay private', async () => {
        const manager = await ctxOf(user.manager);
        const { runInTenantContext } = await import('@/lib/db-context');
        // Hold the handover's lock the way the handover does, then try to deactivate.
        let release: () => void = () => undefined;
        const held = new Promise<void>((resolve) => { release = resolve; });
        let locked: () => void = () => undefined;
        const lockTaken = new Promise<void>((resolve) => { locked = resolve; });
        const holder = runInTenantContext(manager, async (db) => {
            await db.$queryRawUnsafe(
                `SELECT 1 FROM "TenantMembership" WHERE "tenantId" = $1 AND "userId" = $2 AND "status" = 'ACTIVE' FOR SHARE`,
                T1,
                user.heir2,
            );
            locked();
            await held;
        }, { timeout: 60_000 });
        await lockTaken;
        let done = false;
        const deactivation = prisma.tenantMembership
            .updateMany({ where: { tenantId: T1, userId: user.heir2 }, data: { status: 'DEACTIVATED' } })
            .then(() => { done = true; });
        await new Promise((r) => setTimeout(r, 750));
        expect(done).toBe(false);
        release();
        await holder;
        await deactivation;
        expect(done).toBe(true);
        await prisma.tenantMembership.updateMany({ where: { tenantId: T1, userId: user.heir2 }, data: { status: 'ACTIVE' } });

        // With the new owner active, the handover moves the account and keeps its task theirs alone.
        expect(await handOverCrmRecords(manager, { fromUserId: user.leaver2, toUserId: user.heir2 })).toMatchObject({ accounts: 1, tasks: 1 });
        expect((await prisma.task.findUniqueOrThrow({ where: { id: raceTask } })).visibleToUserId).toBe(user.heir2);
    });
});
