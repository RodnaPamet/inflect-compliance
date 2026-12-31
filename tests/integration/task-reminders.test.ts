/**
 * P05.3 — DEADLINE REMINDERS FOR A MODULE'S TASKS (Inflect Business, U23),
 * against the real database with row-level security live.
 *
 * The release gate this part carries: a completed task generates no late
 * reminder, and a delayed duplicate job yields one visible notice for the
 * current assignee. Around it, what the hardening review challenges: a
 * reassignment and a revoked owner while delivery is delayed, a moved
 * deadline (only the current due version is reminded), a private task, quiet
 * hours, a workspace that stops holding CRM, email refused by the database,
 * and the rebuild that puts the waiting reminders back from the tasks.
 */
import { randomUUID } from 'crypto';
import { PrismaClient, Role } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { resolveTenantContext } from '@/lib/tenant-context';
import type { RequestContext } from '@/app-layer/types';
import { createCrmAccount } from '@/app-layer/usecases/crm/accounts';
import {
    cancelCrmTask,
    completeCrmTask,
    createCrmTask,
    listCrmTasks,
    reassignCrmTask,
    reopenCrmTask,
    rescheduleCrmTask,
} from '@/app-layer/usecases/crm/tasks';
import { addCrmPrivateNote } from '@/app-layer/usecases/crm/private-notes';
import { getTaskReminderPreferences, setTaskReminderPreferences } from '@/app-layer/usecases/task-reminders';
import { bindModuleTaskWriter } from '@/app-layer/usecases/task-module-writer';
import { runInTenantContext } from '@/lib/db-context';
import { dispatchTaskReminders, taskReminderDedupeKey } from '@/app-layer/jobs/task-reminder-dispatch';
import { rebuildTaskReminders } from '@/app-layer/jobs/task-reminder-rebuild';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(240_000);

const SUITE = randomUUID().slice(0, 8);
const ORG_A = `trm-a-${SUITE}`;
const ORG_B = `trm-b-${SUITE}`;
/** Holds CRM beside the legacy product. */
const T1 = `trm-t1-${SUITE}`;
/** Holds CRM until a test takes its grant away. */
const T2 = `trm-t2-${SUITE}`;
const TENANTS = [T1, T2];

const saved = process.env.MODULE_PREVIEW_CRM_TENANTS;
const orgId: Record<string, string> = {};
const user: Record<'owner' | 'manager' | 'seller' | 'seller2' | 'auditor' | 'owner2', string> = {
    owner: '',
    manager: '',
    seller: '',
    seller2: '',
    auditor: '',
    owner2: '',
};

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;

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

async function reasonOf(p: Promise<unknown>): Promise<string> {
    try {
        await p;
        return 'RESOLVED';
    } catch (e) {
        const err = e as { details?: { reason?: string }; message: string };
        return err.details?.reason ?? err.message;
    }
}

/** A timed deadline this far ahead, on a whole minute so the plan is exact. */
function dueIn(ms: number): Date {
    return new Date(Math.floor((Date.now() + ms) / 60_000) * 60_000);
}

const remindersOf = (taskId: string) =>
    prisma.taskReminder.findMany({ where: { taskId }, orderBy: [{ dueVersion: 'asc' }, { createdAt: 'asc' }] });

const noticesOf = (tenantId: string, taskId: string) =>
    prisma.notification.findMany({
        where: { tenantId, dedupeKey: { startsWith: `${tenantId}:TASK_REMINDER:${taskId}:` } },
        orderBy: { createdAt: 'asc' },
    });

let account = '';

beforeAll(async () => {
    process.env.MODULE_PREVIEW_CRM_TENANTS = TENANTS.join(',');
    orgId[ORG_A] = (await prisma.organization.create({ data: { name: ORG_A, slug: ORG_A } })).id;
    orgId[ORG_B] = (await prisma.organization.create({ data: { name: ORG_B, slug: ORG_B } })).id;
    await prisma.organizationModuleGrant.createMany({
        data: [
            { organizationId: orgId[ORG_A], module: 'CRM' },
            { organizationId: orgId[ORG_B], module: 'CRM' },
        ],
    });
    await prisma.tenant.create({ data: { id: T1, name: T1, slug: T1, organizationId: orgId[ORG_A] } });
    await prisma.tenant.create({ data: { id: T2, name: T2, slug: T2, organizationId: orgId[ORG_B] } });
    for (const k of Object.keys(user) as (keyof typeof user)[]) {
        const email = `trm-${k}-${SUITE}@example.test`;
        user[k] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: `TRM ${k}` } })).id;
    }
    await prisma.tenantMembership.createMany({
        data: [
            { tenantId: T1, userId: user.owner, role: Role.OWNER },
            { tenantId: T1, userId: user.manager, role: Role.ADMIN },
            { tenantId: T1, userId: user.seller, role: Role.EDITOR },
            { tenantId: T1, userId: user.seller2, role: Role.EDITOR },
            { tenantId: T1, userId: user.auditor, role: Role.AUDITOR },
            { tenantId: T2, userId: user.owner2, role: Role.OWNER },
        ],
    });
    account = (await createCrmAccount(await ctxOf(T1, user.seller), { name: 'Albatross Holdings' })).id;
});

afterAll(async () => {
    if (saved === undefined) delete process.env.MODULE_PREVIEW_CRM_TENANTS;
    else process.env.MODULE_PREVIEW_CRM_TENANTS = saved;
    const inTenants = { where: { tenantId: { in: TENANTS } } };
    await deleteAuditRowsForTenants(prisma, TENANTS);
    await prisma.notification.deleteMany(inTenants);
    await prisma.taskReminder.deleteMany(inTenants);
    await prisma.userNotificationPreference.deleteMany(inTenants);
    await prisma.crmPrivateNote.deleteMany(inTenants);
    await prisma.taskLink.deleteMany(inTenants);
    await prisma.task.deleteMany(inTenants);
    await prisma.taskKeySequence.deleteMany(inTenants);
    await prisma.moduleOutboxEvent.deleteMany(inTenants);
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
    await prisma.$disconnect();
});

describe('the reminder a task asks for', () => {
    it('is written with the task, for its assignee, an hour before a timed deadline', async () => {
        const seller = await ctxOf(T1, user.seller);
        const due = dueIn(3 * DAY);
        const { task } = await createCrmTask(seller, {
            accountId: account,
            title: 'Call about the renewal',
            deadline: { kind: 'TIME', at: due },
        });
        const rows = await remindersOf(task.id);
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({
            tenantId: T1,
            dueVersion: task.dueVersion,
            channel: 'IN_APP',
            sourceModule: 'CRM',
            recipientUserId: user.seller,
            status: 'PENDING',
        });
        expect(rows[0].fireAt.getTime()).toBe(due.getTime() - HOUR);
    });

    it('is changed only inside its module’s own writer transaction', async () => {
        const seller = await ctxOf(T1, user.seller);
        const { task } = await createCrmTask(seller, {
            accountId: account,
            title: 'Send the quote',
            deadline: { kind: 'TIME', at: dueIn(2 * DAY) },
        });
        const [row] = await remindersOf(task.id);
        const later = new Date(row.fireAt.getTime() + 60_000);
        // Without the module named as writer, the row policies hide the row from an update.
        const unnamed = await runInTenantContext(seller, (db) =>
            db.taskReminder.updateMany({ where: { id: row.id }, data: { fireAt: later } }),
        );
        expect(unnamed.count).toBe(0);
        const named = await runInTenantContext(seller, async (db) => {
            await bindModuleTaskWriter(db, seller, 'CRM');
            return db.taskReminder.updateMany({ where: { id: row.id }, data: { fireAt: later } });
        });
        expect(named.count).toBe(1);
        // The writer is named only for a module the workspace holds, and only for a person.
        await expect(
            reasonOf(runInTenantContext(seller, (db) => bindModuleTaskWriter(db, { ...seller, heldModules: [] }, 'CRM'))),
        ).resolves.toBe('MODULE_NOT_GRANTED');
        await expect(
            reasonOf(runInTenantContext(seller, (db) => bindModuleTaskWriter(db, { ...seller, userId: '' }, 'CRM'))),
        ).resolves.toBe('MODULE_TASK_NEEDS_PERSON');
        // Settled, so the tenant-wide passes below never meet it.
        await cancelCrmTask(seller, task.id, task.version);
    });

    it('stays in its own workspace: another workspace reads none of it and changes none of it', async () => {
        const seller = await ctxOf(T1, user.seller);
        const { task } = await createCrmTask(seller, {
            accountId: account,
            title: 'Book the visit',
            deadline: { kind: 'TIME', at: dueIn(2 * DAY) },
        });
        const [row] = await remindersOf(task.id);
        const other = await ctxOf(T2, user.owner2);
        expect(other.heldModules).toContain('CRM');
        const seen = await runInTenantContext(other, (db) => db.taskReminder.findMany({ where: { taskId: task.id } }));
        expect(seen).toEqual([]);
        const changed = await runInTenantContext(other, async (db) => {
            await bindModuleTaskWriter(db, other, 'CRM');
            return db.taskReminder.updateMany({ where: { id: row.id }, data: { status: 'CANCELLED', settledAt: new Date(), outcome: 'TASK_CLOSED' } });
        });
        expect(changed.count).toBe(0);
        await expect(
            runInTenantContext(other, async (db) => {
                await bindModuleTaskWriter(db, other, 'CRM');
                return db.taskReminder.create({
                    data: {
                        tenantId: T1,
                        taskId: task.id,
                        dueVersion: task.dueVersion + 1,
                        channel: 'IN_APP',
                        sourceModule: 'CRM',
                        recipientUserId: user.owner2,
                        fireAt: new Date(),
                    },
                });
            }),
        ).rejects.toThrow();
        expect((await remindersOf(task.id)).map((r) => [r.status, r.recipientUserId])).toEqual([['PENDING', user.seller]]);
        await cancelCrmTask(seller, task.id, task.version);
    });

    it('is not written for a task with no deadline, nobody assigned, or a deadline already passed', async () => {
        const seller = await ctxOf(T1, user.seller);
        const none = (await createCrmTask(seller, { accountId: account, title: 'Someday' })).task;
        const nobody = (
            await createCrmTask(seller, { accountId: account, title: 'Anyone', assigneeUserId: null, deadline: { kind: 'TIME', at: dueIn(DAY) } })
        ).task;
        const late = (
            await createCrmTask(seller, { accountId: account, title: 'Late', deadline: { kind: 'DATE', on: '2026-01-05' } })
        ).task;
        for (const t of [none, nobody, late]) expect(await remindersOf(t.id)).toEqual([]);
    });

    it('is never written for the legacy product’s task', async () => {
        const legacy = await prisma.task.create({
            data: { tenantId: T1, title: 'Review the access policy', createdByUserId: user.owner, dueAt: dueIn(DAY) },
        });
        expect(await remindersOf(legacy.id)).toEqual([]);
        // The database refuses one whose module is not the task's.
        await expect(
            prisma.taskReminder.create({
                data: { tenantId: T1, taskId: legacy.id, dueVersion: 1, sourceModule: 'CRM', recipientUserId: user.owner, fireAt: new Date() },
            }),
        ).rejects.toThrow(/TASK_REMINDER_MODULE_MISMATCH/);
    });

    it('cannot be an email: external delivery stays off in the database', async () => {
        const seller = await ctxOf(T1, user.seller);
        const { task } = await createCrmTask(seller, { accountId: account, title: 'Email me', deadline: { kind: 'TIME', at: dueIn(DAY) } });
        await expect(
            prisma.taskReminder.create({
                data: {
                    tenantId: T1,
                    taskId: task.id,
                    dueVersion: task.dueVersion,
                    channel: 'EMAIL',
                    sourceModule: 'CRM',
                    recipientUserId: user.seller,
                    fireAt: new Date(),
                },
            }),
        ).rejects.toThrow(/TaskReminder_in_app_only/);
    });
});

describe('the gate', () => {
    it('a completed task generates no late reminder', async () => {
        const seller = await ctxOf(T1, user.seller);
        const due = dueIn(2 * DAY);
        const { task } = await createCrmTask(seller, { accountId: account, title: 'Send the quote', deadline: { kind: 'TIME', at: due } });
        await completeCrmTask(seller, task.id, { expectedVersion: task.version });
        const [row] = await remindersOf(task.id);
        expect(row).toMatchObject({ status: 'CANCELLED', outcome: 'TASK_CLOSED' });

        const pass = await dispatchTaskReminders({ tenantId: T1, now: new Date(due.getTime() - HOUR + 1_000) });
        expect(pass.sent).toBe(0);
        expect(await noticesOf(T1, task.id)).toEqual([]);
    });

    it('a delayed duplicate job yields one visible notice for the current assignee', async () => {
        const seller = await ctxOf(T1, user.seller);
        const due = dueIn(2 * DAY);
        const { task } = await createCrmTask(seller, { accountId: account, title: 'Confirm the delivery date', deadline: { kind: 'TIME', at: due } });
        const fire = new Date(due.getTime() - HOUR + 5_000);

        // Two copies of the same pass at once, then a third late.
        const passes = await Promise.all([
            dispatchTaskReminders({ tenantId: T1, now: fire }),
            dispatchTaskReminders({ tenantId: T1, now: fire }),
        ]);
        const late = await dispatchTaskReminders({ tenantId: T1, now: new Date(fire.getTime() + 10 * 60_000) });
        expect(passes.reduce((n, p) => n + p.sent, 0) + late.sent).toBe(1);

        const notices = await noticesOf(T1, task.id);
        expect(notices).toHaveLength(1);
        expect(notices[0]).toMatchObject({
            userId: user.seller,
            type: 'TASK_DUE',
            sourceModule: 'CRM',
            dedupeKey: taskReminderDedupeKey(T1, task.id, task.dueVersion),
            linkUrl: `/t/${T1}/crm/tasks?task=${task.id}`,
        });
        expect(notices[0].message).toContain('Confirm the delivery date');
        const [row] = await remindersOf(task.id);
        expect(row).toMatchObject({ status: 'SENT', notificationId: notices[0].id, outcome: null });

        // A sent reminder is final for every writer.
        await expect(prisma.taskReminder.update({ where: { id: row.id }, data: { status: 'CANCELLED', outcome: 'X' } })).rejects.toThrow(
            /TASK_REMINDER_SENT_IS_FINAL/,
        );
        // Reopened, the same due version is not reminded twice.
        const done = await completeCrmTask(seller, task.id, { expectedVersion: task.version });
        await reopenCrmTask(seller, task.id, done.task.version);
        expect(await remindersOf(task.id)).toHaveLength(1);
        expect((await remindersOf(task.id))[0].status).toBe('SENT');
    });
});

describe('while delivery is delayed', () => {
    it('a reassignment moves the reminder to the new assignee, and the former one hears nothing', async () => {
        const seller = await ctxOf(T1, user.seller);
        const due = dueIn(2 * DAY);
        const { task } = await createCrmTask(seller, { accountId: account, title: 'Chase the signature', deadline: { kind: 'TIME', at: due } });
        const manager = await ctxOf(T1, user.manager);
        await reassignCrmTask(manager, task.id, { expectedVersion: task.version, assigneeUserId: user.seller2 });
        const rows = await remindersOf(task.id);
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({ recipientUserId: user.seller2, status: 'PENDING' });

        await dispatchTaskReminders({ tenantId: T1, now: new Date(due.getTime() - HOUR + 1_000) });
        const notices = await noticesOf(T1, task.id);
        expect(notices.map((n) => n.userId)).toEqual([user.seller2]);
    });

    it('a row still naming the former assignee is re-pointed at send, never sent to them', async () => {
        const seller = await ctxOf(T1, user.seller);
        const due = dueIn(2 * DAY);
        const { task } = await createCrmTask(seller, { accountId: account, title: 'Book the visit', deadline: { kind: 'TIME', at: due } });
        await reassignCrmTask(await ctxOf(T1, user.manager), task.id, { expectedVersion: task.version, assigneeUserId: user.seller2 });
        // A row written before the reassignment, by a writer that raced it.
        await prisma.taskReminder.updateMany({ where: { taskId: task.id }, data: { recipientUserId: user.seller } });

        const fire = new Date(due.getTime() - HOUR + 1_000);
        const first = await dispatchTaskReminders({ tenantId: T1, now: fire });
        expect(first.left).toBeGreaterThanOrEqual(1);
        expect(await noticesOf(T1, task.id)).toEqual([]);
        expect((await remindersOf(task.id))[0].recipientUserId).toBe(user.seller2);
        await dispatchTaskReminders({ tenantId: T1, now: new Date(fire.getTime() + 60_000) });
        expect((await noticesOf(T1, task.id)).map((n) => n.userId)).toEqual([user.seller2]);
    });

    it('a revoked owner gets nothing, and their reminder is declined', async () => {
        const manager = await ctxOf(T1, user.manager);
        const due = dueIn(2 * DAY);
        const { task } = await createCrmTask(manager, {
            accountId: account,
            title: 'Renew the service contract',
            assigneeUserId: user.seller2,
            deadline: { kind: 'TIME', at: due },
        });
        await prisma.tenantMembership.updateMany({ where: { tenantId: T1, userId: user.seller2 }, data: { status: 'DEACTIVATED' } });
        try {
            await dispatchTaskReminders({ tenantId: T1, now: new Date(due.getTime() - HOUR + 1_000) });
            expect(await noticesOf(T1, task.id)).toEqual([]);
            expect((await remindersOf(task.id))[0]).toMatchObject({ status: 'SKIPPED', outcome: 'RECIPIENT_NOT_MEMBER' });
        } finally {
            await prisma.tenantMembership.updateMany({ where: { tenantId: T1, userId: user.seller2 }, data: { status: 'ACTIVE' } });
        }
        // Given to somebody who can act on it, the reminder comes back for them.
        const fresh = await ctxOf(T1, user.manager);
        const current = await prisma.task.findUniqueOrThrow({ where: { id: task.id }, select: { version: true } });
        await reassignCrmTask(fresh, task.id, { expectedVersion: current.version, assigneeUserId: user.seller });
        expect((await remindersOf(task.id))[0]).toMatchObject({ status: 'PENDING', recipientUserId: user.seller, outcome: null });
    });

    it('a moved deadline reminds only its current due version', async () => {
        const seller = await ctxOf(T1, user.seller);
        const first = dueIn(2 * DAY);
        const { task } = await createCrmTask(seller, { accountId: account, title: 'Prepare the offer', deadline: { kind: 'TIME', at: first } });
        const later = dueIn(4 * DAY);
        const moved = await rescheduleCrmTask(seller, task.id, { expectedVersion: task.version, deadline: { kind: 'TIME', at: later } });
        expect(moved.task.dueVersion).toBe(task.dueVersion + 1);
        const rows = await remindersOf(task.id);
        expect(rows.map((r) => [r.dueVersion, r.status, r.outcome])).toEqual([
            [task.dueVersion, 'CANCELLED', 'DUE_MOVED'],
            [moved.task.dueVersion, 'PENDING', null],
        ]);

        // The old time passes: nothing. The new one: one notice, of the new version.
        await dispatchTaskReminders({ tenantId: T1, now: new Date(first.getTime() - HOUR + 1_000) });
        expect(await noticesOf(T1, task.id)).toEqual([]);
        await dispatchTaskReminders({ tenantId: T1, now: new Date(later.getTime() - HOUR + 1_000) });
        const notices = await noticesOf(T1, task.id);
        expect(notices.map((n) => n.dedupeKey)).toEqual([taskReminderDedupeKey(T1, task.id, moved.task.dueVersion)]);
    });

    it('a cancelled task and a deadline taken away withdraw the reminder', async () => {
        const seller = await ctxOf(T1, user.seller);
        const a = (await createCrmTask(seller, { accountId: account, title: 'Drop by', deadline: { kind: 'TIME', at: dueIn(DAY) } })).task;
        await cancelCrmTask(seller, a.id, a.version);
        expect((await remindersOf(a.id))[0]).toMatchObject({ status: 'CANCELLED', outcome: 'TASK_CLOSED' });
        const b = (await createCrmTask(seller, { accountId: account, title: 'Ring back', deadline: { kind: 'TIME', at: dueIn(DAY) } })).task;
        await rescheduleCrmTask(seller, b.id, { expectedVersion: b.version, deadline: null });
        expect((await remindersOf(b.id)).every((r) => r.status === 'CANCELLED')).toBe(true);
    });
});

describe('a private task', () => {
    it('reminds its owner alone, and the notice carries no private note', async () => {
        const seller = await ctxOf(T1, user.seller);
        const privateAccount = (await createCrmAccount(seller, { name: 'Quiet Harbour Ltd', visibility: 'PRIVATE' })).id;
        await addCrmPrivateNote(seller, { accountId: privateAccount, text: 'They are about to switch supplier' });
        const due = dueIn(2 * DAY);
        const { task } = await createCrmTask(seller, { accountId: privateAccount, title: 'Private follow-up', deadline: { kind: 'TIME', at: due } });
        expect((await remindersOf(task.id))[0]).toMatchObject({ recipientUserId: user.seller, status: 'PENDING' });

        await dispatchTaskReminders({ tenantId: T1, now: new Date(due.getTime() - HOUR + 1_000) });
        const notices = await noticesOf(T1, task.id);
        expect(notices.map((n) => n.userId)).toEqual([user.seller]);
        expect(JSON.stringify(notices)).not.toContain('switch supplier');
        // Nobody else, the OWNER included, has a notice of it.
        const others = await prisma.notification.count({
            where: { tenantId: T1, userId: { not: user.seller }, dedupeKey: { contains: task.id } },
        });
        expect(others).toBe(0);
    });

    it('a row naming somebody who cannot see the task is never sent to them: it goes back to the task’s own person (P05.H)', async () => {
        const seller = await ctxOf(T1, user.seller);
        const privateAccount = (await createCrmAccount(seller, { name: 'Hidden Cove plc', visibility: 'PRIVATE' })).id;
        const due = dueIn(2 * DAY);
        const { task } = await createCrmTask(seller, { accountId: privateAccount, title: 'Only mine', deadline: { kind: 'TIME', at: due } });
        await prisma.taskReminder.updateMany({ where: { taskId: task.id }, data: { recipientUserId: user.seller2 } });

        const fire = new Date(due.getTime() - HOUR + 1_000);
        const first = await dispatchTaskReminders({ tenantId: T1, now: fire });
        expect(first.left).toBeGreaterThanOrEqual(1);
        expect(await noticesOf(T1, task.id)).toEqual([]);
        expect((await remindersOf(task.id))[0]).toMatchObject({ status: 'PENDING', recipientUserId: user.seller });
        await dispatchTaskReminders({ tenantId: T1, now: new Date(fire.getTime() + 60_000) });
        expect((await noticesOf(T1, task.id)).map((n) => n.userId)).toEqual([user.seller]);
    });

    it('a row naming somebody who cannot see the task, on a task nobody holds, is declined, never sent', async () => {
        const seller = await ctxOf(T1, user.seller);
        const privateAccount = (await createCrmAccount(seller, { name: 'Hidden Bay plc', visibility: 'PRIVATE' })).id;
        const due = dueIn(2 * DAY);
        const { task } = await createCrmTask(seller, { accountId: privateAccount, title: 'Nobody’s now', deadline: { kind: 'TIME', at: due } });
        // A state no command writes (a private task is always its owner's),
        // made by hand so the decline is the only answer left.
        await prisma.task.update({ where: { id: task.id }, data: { assigneeUserId: null } });
        await prisma.taskReminder.updateMany({ where: { taskId: task.id }, data: { recipientUserId: user.seller2 } });

        await dispatchTaskReminders({ tenantId: T1, now: new Date(due.getTime() - HOUR + 1_000) });
        expect(await noticesOf(T1, task.id)).toEqual([]);
        expect((await remindersOf(task.id))[0]).toMatchObject({ status: 'SKIPPED', outcome: 'RECIPIENT_CANNOT_SEE' });
    });
});

describe('a person’s zone and quiet hours', () => {
    it('start at Europe/Sofia with none, and are the person’s own to set', async () => {
        const seller2 = await ctxOf(T1, user.seller2);
        expect(await getTaskReminderPreferences(seller2)).toEqual({
            available: true,
            remindersApply: true,
            timeZone: 'Europe/Sofia',
            defaultTimeZone: 'Europe/Sofia',
            quietHours: null,
        });
        expect(await reasonOf(setTaskReminderPreferences(seller2, { timeZone: 'Mars/Olympus', quietHours: null }))).toBe('INVALID_TIME_ZONE');
        expect(
            await reasonOf(setTaskReminderPreferences(seller2, { timeZone: 'Europe/Sofia', quietHours: { startMinute: 600, endMinute: 600 } })),
        ).toBe('INVALID_QUIET_HOURS');
        expect(
            await reasonOf(setTaskReminderPreferences({ ...seller2, apiKeyId: 'key_1' }, { timeZone: 'Europe/Sofia', quietHours: null })),
        ).toBe('TASK_REMINDER_PREFERENCES_PERSON_ONLY');
        // An auditor reads no module's tasks here: the setting does not apply to them.
        expect((await getTaskReminderPreferences(await ctxOf(T1, user.auditor))).available).toBe(false);
    });

    it('move a waiting reminder out of quiet hours the moment they are set', async () => {
        const seller2 = await ctxOf(T1, user.seller2);
        const manager = await ctxOf(T1, user.manager);
        const due = dueIn(3 * DAY);
        const { task } = await createCrmTask(manager, {
            accountId: account,
            title: 'Quiet hours check',
            assigneeUserId: user.seller2,
            deadline: { kind: 'TIME', at: due },
        });
        const fire = new Date(due.getTime() - HOUR);
        // Quiet from the reminder's own minute (in UTC) for two hours, wrapping as needed.
        const minute = fire.getUTCHours() * 60 + fire.getUTCMinutes();
        const quiet = { startMinute: minute, endMinute: (minute + 120) % 1440 };
        await setTaskReminderPreferences(seller2, { timeZone: 'UTC', quietHours: quiet });
        const [row] = await remindersOf(task.id);
        // Their end is after the deadline, so it comes a quarter of an hour before they begin.
        expect(row.fireAt.getTime()).toBe(fire.getTime() - 15 * 60_000);
        expect(await prisma.userNotificationPreference.findUniqueOrThrow({ where: { userId_tenantId: { userId: user.seller2, tenantId: T1 } } })).toMatchObject({
            timeZone: 'UTC',
            quietHoursStartMinute: quiet.startMinute,
            quietHoursEndMinute: quiet.endMinute,
        });
        // My day reads "today" in the person's own zone when the request names none.
        await expect(listCrmTasks(seller2, { view: 'today' })).resolves.toBeDefined();
        await setTaskReminderPreferences(seller2, { timeZone: 'Europe/Sofia', quietHours: null });
        expect((await remindersOf(task.id))[0].fireAt.getTime()).toBe(fire.getTime());
    });
});

describe('a workspace that stops holding CRM', () => {
    it('sends nothing more, and declines what was waiting', async () => {
        const owner2 = await ctxOf(T2, user.owner2);
        const acc = (await createCrmAccount(owner2, { name: 'Northwind Traders' })).id;
        const due = dueIn(2 * DAY);
        const { task } = await createCrmTask(owner2, { accountId: acc, title: 'Visit the warehouse', deadline: { kind: 'TIME', at: due } });
        await prisma.organizationModuleGrant.deleteMany({ where: { organizationId: orgId[ORG_B], module: 'CRM' } });
        try {
            await dispatchTaskReminders({ tenantId: T2, now: new Date(due.getTime() - HOUR + 1_000) });
            expect(await noticesOf(T2, task.id)).toEqual([]);
            expect((await remindersOf(task.id))[0]).toMatchObject({ status: 'SKIPPED', outcome: 'MODULE_NOT_HELD' });
        } finally {
            await prisma.organizationModuleGrant.create({ data: { organizationId: orgId[ORG_B], module: 'CRM' } });
        }
    });
});

describe('the rebuild', () => {
    it('puts back the waiting reminders from the tasks as they now are', async () => {
        const seller = await ctxOf(T1, user.seller);
        const due = dueIn(5 * DAY);
        const { task } = await createCrmTask(seller, { accountId: account, title: 'Rebuild me', deadline: { kind: 'TIME', at: due } });
        // Repair after an outage: the waiting row is lost, another is stale.
        await prisma.taskReminder.deleteMany({ where: { taskId: task.id } });
        const run = await rebuildTaskReminders({ tenantId: T1 });
        expect(run.workspaces).toBe(1);
        const rows = await remindersOf(task.id);
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({ dueVersion: task.dueVersion, recipientUserId: user.seller, status: 'PENDING' });
        expect(rows[0].fireAt.getTime()).toBe(due.getTime() - HOUR);
        // Run again: nothing changes, nothing doubles.
        await rebuildTaskReminders({ tenantId: T1 });
        expect(await remindersOf(task.id)).toHaveLength(1);
    });
});
