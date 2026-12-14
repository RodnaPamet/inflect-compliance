/**
 * P05.1b — CRM'S FOLLOW-UPS ON THE ONE TASK ENGINE (Inflect Business, U23),
 * against the real database with row-level security live.
 *
 * The release gate this part carries: a reader holding CRM and GRC sees both
 * in one task list; a completed task disappears from overdue and leaves ONE
 * completion fact, even when two people complete it at once. Around it, what
 * the hardening review challenges (P05.H): both Sofia daylight-saving days as
 * date-only deadlines, a retried create, a stale command, a reassignment by
 * somebody who may not, a task on a private account (its owner's alone, the
 * workspace OWNER included), an account made private with somebody else's
 * task on it, private notes (their author's alone, never on the timeline),
 * the generic task paths refused on a CRM task, and a workspace without CRM.
 */
import { randomUUID } from 'crypto';
import { PrismaClient, Role } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { resolveTenantContext } from '@/lib/tenant-context';
import { runInTenantContext } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';
import { createCrmAccount, updateCrmAccount } from '@/app-layer/usecases/crm/accounts';
import { createCrmDeal } from '@/app-layer/usecases/crm/deals';
import {
    cancelCrmTask,
    completeCrmTask,
    createCrmTask,
    editCrmTask,
    getCrmTask,
    listCrmTasks,
    nextCrmAccountTask,
    reassignCrmTask,
    reopenCrmTask,
    rescheduleCrmTask,
    startCrmTask,
} from '@/app-layer/usecases/crm/tasks';
import {
    addCrmPrivateNote,
    deleteCrmPrivateNote,
    listCrmPrivateNotes,
    updateCrmPrivateNote,
} from '@/app-layer/usecases/crm/private-notes';
import { addTaskComment, assignTask, getTask, listTasks, setTaskStatus, updateTask } from '@/app-layer/usecases/task';
import { setTaskChecklistItem } from '@/app-layer/usecases/task-checklist';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(240_000);

const SUITE = randomUUID().slice(0, 8);
const ORG_A = `ctk-a-${SUITE}`;
const ORG_B = `ctk-b-${SUITE}`;
const ORG_C = `ctk-c-${SUITE}`;
/** Holds CRM beside the legacy product. */
const T1 = `ctk-t1-${SUITE}`;
/** Another organization's workspace holding CRM. */
const T2 = `ctk-t2-${SUITE}`;
/** Flagged, but its organization holds no grant: CRM is off. */
const T3 = `ctk-t3-${SUITE}`;
const TENANTS = [T1, T2, T3];

const saved = process.env.MODULE_PREVIEW_CRM_TENANTS;
const orgId: Record<string, string> = {};
const user: Record<'owner' | 'manager' | 'seller' | 'seller2' | 'auditor' | 'owner2' | 'owner3', string> = {
    owner: '',
    manager: '',
    seller: '',
    seller2: '',
    auditor: '',
    owner2: '',
    owner3: '',
};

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

async function refusal(p: Promise<unknown>): Promise<{ status?: number; reason?: string; message: string } | 'RESOLVED'> {
    try {
        await p;
        return 'RESOLVED';
    } catch (e) {
        const err = e as { status?: number; statusCode?: number; details?: { reason?: string }; message: string };
        return { status: err.status ?? err.statusCode, reason: err.details?.reason, message: err.message };
    }
}

const reasonOf = async (p: Promise<unknown>) => {
    const r = await refusal(p);
    return r === 'RESOLVED' ? r : r.reason ?? r.message;
};

const facts = (taskId: string, kind?: string) =>
    prisma.crmTimelineEvent.findMany({
        where: { tenantId: T1, ...(kind ? { kind: kind as never } : {}), dataJson: { path: ['taskId'], equals: taskId } },
        orderBy: { createdAt: 'asc' },
    });

let account = '';
let otherAccount = '';
let legacyTask = '';

beforeAll(async () => {
    process.env.MODULE_PREVIEW_CRM_TENANTS = TENANTS.join(',');
    orgId[ORG_A] = (await prisma.organization.create({ data: { name: ORG_A, slug: ORG_A } })).id;
    orgId[ORG_B] = (await prisma.organization.create({ data: { name: ORG_B, slug: ORG_B } })).id;
    orgId[ORG_C] = (await prisma.organization.create({ data: { name: ORG_C, slug: ORG_C } })).id;
    await prisma.organizationModuleGrant.createMany({
        data: [
            { organizationId: orgId[ORG_A], module: 'CRM' },
            { organizationId: orgId[ORG_B], module: 'CRM' },
        ],
    });
    const orgOf: Record<string, string> = { [T1]: ORG_A, [T2]: ORG_B, [T3]: ORG_C };
    for (const t of TENANTS) {
        await prisma.tenant.create({ data: { id: t, name: t, slug: t, organizationId: orgId[orgOf[t]] } });
    }
    for (const k of Object.keys(user) as (keyof typeof user)[]) {
        const email = `ctk-${k}-${SUITE}@example.test`;
        user[k] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: `CTK ${k}` } })).id;
    }
    await prisma.tenantMembership.createMany({
        data: [
            { tenantId: T1, userId: user.owner, role: Role.OWNER },
            { tenantId: T1, userId: user.manager, role: Role.ADMIN },
            { tenantId: T1, userId: user.seller, role: Role.EDITOR },
            { tenantId: T1, userId: user.seller2, role: Role.EDITOR },
            { tenantId: T1, userId: user.auditor, role: Role.AUDITOR },
            { tenantId: T2, userId: user.owner2, role: Role.OWNER },
            { tenantId: T3, userId: user.owner3, role: Role.OWNER },
        ],
    });
    const seller = await ctxOf(T1, user.seller);
    account = (await createCrmAccount(seller, { name: 'Albatross Holdings' })).id;
    otherAccount = (await createCrmAccount(seller, { name: 'Brightwater Supply' })).id;
    legacyTask = (await prisma.task.create({ data: { tenantId: T1, title: 'Review the access policy', createdByUserId: user.owner } })).id;
});

afterAll(async () => {
    if (saved === undefined) delete process.env.MODULE_PREVIEW_CRM_TENANTS;
    else process.env.MODULE_PREVIEW_CRM_TENANTS = saved;
    const inTenants = { where: { tenantId: { in: TENANTS } } };
    await deleteAuditRowsForTenants(prisma, TENANTS);
    await prisma.crmPrivateNote.deleteMany(inTenants);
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

describe('the gate', () => {
    it('a reader holding CRM and GRC sees both in one task list', async () => {
        const seller = await ctxOf(T1, user.seller);
        const { task } = await createCrmTask(seller, { accountId: account, title: 'Call about the renewal' });
        for (const reader of [seller, await ctxOf(T1, user.manager), await ctxOf(T1, user.owner)]) {
            const ids = (await listTasks(reader)).map((t) => t.id);
            expect(ids).toEqual(expect.arrayContaining([legacyTask, task.id]));
        }
        // An auditor holds no CRM key (P05.1a): the same list, without the CRM task.
        const auditorIds = (await listTasks(await ctxOf(T1, user.auditor))).map((t) => t.id);
        expect(auditorIds).toContain(legacyTask);
        expect(auditorIds).not.toContain(task.id);
    });

    it('a completed task leaves overdue everywhere, with one completion fact after two concurrent attempts', async () => {
        const seller = await ctxOf(T1, user.seller);
        const seller2 = await ctxOf(T1, user.seller2);
        const { task } = await createCrmTask(seller, {
            accountId: account,
            title: 'Send the signed quote',
            assigneeUserId: null,
            deadline: { kind: 'DATE', on: '2026-01-05', timeZone: 'Europe/Sofia' },
        });
        expect(task.overdue).toBe(true);
        expect((await listCrmTasks(seller, { view: 'overdue' })).items.map((t) => t.id)).toContain(task.id);

        const results = await Promise.all([
            completeCrmTask(seller, task.id, { expectedVersion: task.version }),
            completeCrmTask(seller2, task.id, { expectedVersion: task.version }),
        ]);
        expect(results.map((r) => r.replayed).sort()).toEqual([false, true]);
        expect(results.every((r) => r.task.status === 'DONE')).toBe(true);
        expect(await facts(task.id, 'TASK_COMPLETED')).toHaveLength(1);

        for (const reader of [seller, seller2, await ctxOf(T1, user.manager)]) {
            expect((await listCrmTasks(reader, { view: 'overdue' })).items.map((t) => t.id)).not.toContain(task.id);
            expect((await listCrmTasks(reader, { view: 'open' })).items.map((t) => t.id)).not.toContain(task.id);
            // My day keeps what was done today (P05.2), in Done and never overdue.
            const today = (await listCrmTasks(reader, { view: 'today', assignee: undefined })).items.find((t) => t.id === task.id);
            expect(today).toMatchObject({ status: 'DONE', overdue: false, accountName: 'Albatross Holdings', canWork: true });
        }
        // A late retry with the version it read changes nothing and records nothing.
        const retry = await completeCrmTask(seller, task.id, { expectedVersion: task.version });
        expect(retry.replayed).toBe(true);
        expect(await facts(task.id, 'TASK_COMPLETED')).toHaveLength(1);
        // The generic list reads it as done too.
        expect((await getTask(seller, task.id)).status).toBe('CLOSED');
    });
});

describe('My day (P05.2)', () => {
    it('holds what is due by the end of today and what was done since it began, and nothing else', async () => {
        const seller = await ctxOf(T1, user.seller);
        const zone = 'Europe/Sofia';
        const todayOn = new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
        const at = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
        const make = async (title: string, on: string | null) =>
            (await createCrmTask(seller, { accountId: account, title, ...(on ? { deadline: { kind: 'DATE' as const, on, timeZone: zone } } : {}) })).task;
        const dueToday = await make('Due today', todayOn);
        const lateOne = await make('Late one', '2026-01-02');
        const tomorrow = await make('Due in three days', at(3));
        const undated = await make('No deadline', null);
        const doneToday = await make('Done today', at(5));
        await completeCrmTask(seller, doneToday.id, { expectedVersion: doneToday.version });
        const doneEarlier = await make('Done long ago', at(6));
        await completeCrmTask(seller, doneEarlier.id, { expectedVersion: doneEarlier.version, completedAt: '2026-01-03T10:00:00Z' });

        const ids = (await listCrmTasks(seller, { view: 'today', assignee: 'me', timeZone: zone, limit: 100 })).items.map((t) => t.id);
        expect(ids).toEqual(expect.arrayContaining([dueToday.id, lateOne.id, doneToday.id]));
        for (const out of [tomorrow.id, undated.id, doneEarlier.id]) expect(ids).not.toContain(out);
    });
});

describe('deadlines', () => {
    it('a date-only deadline is a date in its zone, across both Sofia daylight-saving days', async () => {
        const seller = await ctxOf(T1, user.seller);
        const spring = (
            await createCrmTask(seller, {
                accountId: account,
                title: 'Spring forward',
                deadline: { kind: 'DATE', on: '2027-03-28', timeZone: 'Europe/Sofia' },
            })
        ).task;
        expect(spring.deadline).toEqual({ kind: 'DATE', on: '2027-03-28', timeZone: 'Europe/Sofia' });
        expect(spring.dueAt?.toISOString()).toBe('2027-03-28T20:59:59.999Z');
        const autumn = (
            await createCrmTask(seller, {
                accountId: account,
                title: 'Fall back',
                deadline: { kind: 'DATE', on: '2026-10-25' },
            })
        ).task;
        expect(autumn.deadline).toEqual({ kind: 'DATE', on: '2026-10-25', timeZone: 'Europe/Sofia' });
        expect(autumn.dueAt?.toISOString()).toBe('2026-10-25T21:59:59.999Z');
        const row = await prisma.task.findUniqueOrThrow({ where: { id: autumn.id } });
        expect(row.dueOn?.toISOString().slice(0, 10)).toBe('2026-10-25');
        expect(row.dueTimeZone).toBe('Europe/Sofia');
    });

    it('a timed deadline keeps its instant and the zone it was set in', async () => {
        const seller = await ctxOf(T1, user.seller);
        const { task } = await createCrmTask(seller, {
            accountId: account,
            title: 'Call at half past three',
            deadline: { kind: 'TIME', at: '2026-10-25T00:30:00.000Z', timeZone: 'Europe/Sofia' },
        });
        expect(task.deadline).toEqual({ kind: 'TIME', at: '2026-10-25T00:30:00.000Z', timeZone: 'Europe/Sofia' });
        expect(await reasonOf(createCrmTask(seller, { accountId: account, title: 'x', deadline: { kind: 'DATE', on: '2026-02-30' } }))).toBe(
            'CRM_TASK_DUE_DATE',
        );
        expect(
            await reasonOf(createCrmTask(seller, { accountId: account, title: 'x', deadline: { kind: 'DATE', on: '2026-02-03', timeZone: 'UTC+2' } })),
        ).toBe('CRM_TASK_TIME_ZONE');
    });

    it('moving the deadline raises the due version; any other change does not', async () => {
        const seller = await ctxOf(T1, user.seller);
        const { task } = await createCrmTask(seller, { accountId: account, title: 'Chase the deposit', deadline: { kind: 'DATE', on: '2027-01-10' } });
        expect([task.version, task.dueVersion]).toEqual([1, 1]);
        const edited = (await editCrmTask(seller, task.id, { expectedVersion: 1, title: 'Chase the deposit, again' })).task;
        expect([edited.version, edited.dueVersion]).toEqual([2, 1]);
        const moved = (await rescheduleCrmTask(seller, task.id, { expectedVersion: 2, deadline: { kind: 'DATE', on: '2027-01-12' } })).task;
        expect([moved.version, moved.dueVersion]).toEqual([3, 2]);
        const same = await rescheduleCrmTask(seller, task.id, { expectedVersion: 3, deadline: { kind: 'DATE', on: '2027-01-12' } });
        expect(same.replayed).toBe(true);
        const [fact] = await facts(task.id, 'TASK_RESCHEDULED');
        expect(fact.dataJson).toMatchObject({ taskVersion: 3, dueVersion: 2, deadline: { kind: 'DATE', on: '2027-01-12' } });
        expect(await facts(task.id, 'TASK_RESCHEDULED')).toHaveLength(1);
    });
});

describe('commands', () => {
    it('a retried create returns the first task; a changed one under the key is refused', async () => {
        const seller = await ctxOf(T1, user.seller);
        const key = `create-${SUITE}`;
        const input = { accountId: account, title: 'Book the site visit', createKey: key };
        const first = await createCrmTask(seller, input);
        const again = await createCrmTask(seller, input);
        expect(again).toMatchObject({ replayed: true, task: { id: first.task.id } });
        expect(await facts(first.task.id, 'TASK_CREATED')).toHaveLength(1);
        expect(await reasonOf(createCrmTask(seller, { ...input, title: 'Something else' }))).toBe('CRM_TASK_KEY_REUSED');
        expect(await reasonOf(createCrmTask(await ctxOf(T1, user.seller2), input))).toBe('CRM_TASK_KEY_REUSED');
    });

    it('a command from an old version is refused with the task as it is now', async () => {
        const seller = await ctxOf(T1, user.seller);
        const { task } = await createCrmTask(seller, { accountId: account, title: 'Prepare the demo' });
        await startCrmTask(seller, task.id, task.version);
        const stale = await refusal(cancelCrmTask(seller, task.id, task.version));
        expect(stale).toMatchObject({ status: 409, reason: 'CRM_STALE_VERSION' });
    });

    it('reopening and cancelling each record one fact; a cancelled task is reopened before it is done', async () => {
        const seller = await ctxOf(T1, user.seller);
        const { task } = await createCrmTask(seller, { accountId: account, dealId: undefined, title: 'Send the brochure' });
        const cancelled = (await cancelCrmTask(seller, task.id, task.version)).task;
        expect(cancelled.status).toBe('CANCELLED');
        expect(await reasonOf(completeCrmTask(seller, task.id, { expectedVersion: cancelled.version }))).toBe('CRM_TASK_NOT_OPEN');
        const reopened = (await reopenCrmTask(seller, task.id, cancelled.version)).task;
        expect(reopened.status).toBe('TO_DO');
        const done = (await completeCrmTask(seller, task.id, { expectedVersion: reopened.version })).task;
        expect(done.completedAt).not.toBeNull();
        expect((await facts(task.id)).map((f) => f.kind)).toEqual(['TASK_CREATED', 'TASK_CANCELLED', 'TASK_REOPENED', 'TASK_COMPLETED']);
        expect(
            await reasonOf(completeCrmTask(seller, (await createCrmTask(seller, { accountId: account, title: 'Later' })).task.id, {
                expectedVersion: 1,
                completedAt: new Date(Date.now() + 60 * 60 * 1000),
            })),
        ).toBe('CRM_TASK_COMPLETED_IN_FUTURE');
    });

    it('only a sales manager gives a task to someone else; the assignee and the creator work it', async () => {
        const seller = await ctxOf(T1, user.seller);
        const seller2 = await ctxOf(T1, user.seller2);
        const manager = await ctxOf(T1, user.manager);
        const { task } = await createCrmTask(seller, { accountId: account, title: 'Visit the warehouse' });
        expect(task.assigneeUserId).toBe(user.seller);
        expect(await reasonOf(reassignCrmTask(seller, task.id, { expectedVersion: 1, assigneeUserId: user.seller2 }))).toBe(
            'CRM_TEAM_MANAGE_REQUIRED',
        );
        expect(await reasonOf(cancelCrmTask(seller2, task.id, 1))).toBe('CRM_TASK_NOT_YOURS');
        const given = (await reassignCrmTask(manager, task.id, { expectedVersion: 1, assigneeUserId: user.seller2 })).task;
        expect(given.assigneeUserId).toBe(user.seller2);
        const [fact] = await facts(task.id, 'TASK_REASSIGNED');
        expect(fact.dataJson).toMatchObject({ fromAssigneeUserId: user.seller, assigneeUserId: user.seller2, taskVersion: 2 });
        expect((await startCrmTask(seller2, task.id, 2)).task.status).toBe('IN_PROGRESS');
        expect((await completeCrmTask(seller, task.id, { expectedVersion: 3 })).task.status).toBe('DONE');
        // An auditor holds no CRM key and changes nothing.
        expect(await reasonOf(reopenCrmTask(await ctxOf(T1, user.auditor), task.id, 4))).toBe('CRM_ACCOUNTS_MANAGE_REQUIRED');
    });

    it('a deal task is about the deal and its account; a deal at another account is refused', async () => {
        const seller = await ctxOf(T1, user.seller);
        const deal = (await createCrmDeal(seller, { accountId: account, title: 'Albatross renewal', amount: '1250' })).deal;
        const { task } = await createCrmTask(seller, { accountId: account, dealId: deal.id, title: 'Price the renewal' });
        expect([task.accountId, task.dealId]).toEqual([account, deal.id]);
        expect((await listCrmTasks(seller, { dealId: deal.id })).items.map((t) => t.id)).toEqual([task.id]);
        expect(await reasonOf(createCrmTask(seller, { accountId: otherAccount, dealId: deal.id, title: 'x' }))).toBe(
            'CRM_TASK_DEAL_NOT_AT_ACCOUNT',
        );
    });

    it('the account shows its earliest open task', async () => {
        const seller = await ctxOf(T1, user.seller);
        const fresh = (await createCrmAccount(seller, { name: `Cedar Partners ${SUITE}` })).id;
        expect(await nextCrmAccountTask(seller, fresh)).toBeNull();
        await createCrmTask(seller, { accountId: fresh, title: 'No deadline' });
        const later = (await createCrmTask(seller, { accountId: fresh, title: 'Later', deadline: { kind: 'DATE', on: '2027-06-01' } })).task;
        const sooner = (await createCrmTask(seller, { accountId: fresh, title: 'Sooner', deadline: { kind: 'DATE', on: '2027-05-01' } })).task;
        expect((await nextCrmAccountTask(seller, fresh))?.id).toBe(sooner.id);
        await completeCrmTask(seller, sooner.id, { expectedVersion: sooner.version });
        expect((await nextCrmAccountTask(seller, fresh))?.id).toBe(later.id);
    });
});

describe('a task on a private account is its owner’s alone', () => {
    it('hidden from everybody else, the workspace OWNER included, and never given to another', async () => {
        const seller = await ctxOf(T1, user.seller);
        const mine = (await createCrmAccount(seller, { name: `Private prospect ${SUITE}`, visibility: 'PRIVATE' })).id;
        const { task } = await createCrmTask(seller, { accountId: mine, title: 'Private follow-up' });
        expect(task.private).toBe(true);
        for (const other of [await ctxOf(T1, user.owner), await ctxOf(T1, user.seller2), await ctxOf(T1, user.manager)]) {
            expect(await reasonOf(getCrmTask(other, task.id))).toBe('MODULE_TASK_NOT_FOUND');
            expect((await listTasks(other)).map((t) => t.id)).not.toContain(task.id);
            expect((await listCrmTasks(other, { view: 'all' })).items.map((t) => t.id)).not.toContain(task.id);
        }
        expect(await reasonOf(createCrmTask(seller, { accountId: mine, title: 'x', assigneeUserId: user.seller2 }))).toBe(
            'CRM_PRIVATE_TASK_ASSIGNEE',
        );
        expect(await reasonOf(createCrmTask(seller, { accountId: mine, title: 'x', assigneeUserId: null }))).toBe('CRM_PRIVATE_TASK_ASSIGNEE');
    });

    it('an account made private hands its open tasks to its owner, and back to the team they are read by all', async () => {
        const seller = await ctxOf(T1, user.seller);
        const seller2 = await ctxOf(T1, user.seller2);
        const manager = await ctxOf(T1, user.manager);
        const acc = await createCrmAccount(seller, { name: `Going private ${SUITE}` });
        const { task } = await createCrmTask(manager, { accountId: acc.id, title: 'Call the buyer', assigneeUserId: user.seller2 });
        expect((await getCrmTask(seller2, task.id)).assigneeUserId).toBe(user.seller2);

        const priv = await updateCrmAccount(seller, acc.id, { version: acc.version, visibility: 'PRIVATE' });
        const now = await getCrmTask(seller, task.id);
        expect(now).toMatchObject({ private: true, assigneeUserId: user.seller });
        expect(await reasonOf(getCrmTask(seller2, task.id))).toBe('MODULE_TASK_NOT_FOUND');
        const [fact] = await facts(task.id, 'TASK_REASSIGNED');
        expect(fact.dataJson).toMatchObject({ fromAssigneeUserId: user.seller2, assigneeUserId: user.seller, cause: 'ACCOUNT_MADE_PRIVATE' });

        await updateCrmAccount(seller, acc.id, { version: priv.version, visibility: 'TEAM' });
        expect((await getCrmTask(seller2, task.id)).private).toBe(false);
    });
});

describe('private notes', () => {
    it('only their author reads, changes or removes them, and they never reach the timeline', async () => {
        const seller = await ctxOf(T1, user.seller);
        const timelineBefore = await prisma.crmTimelineEvent.count({ where: { tenantId: T1, accountId: account } });
        const note = await addCrmPrivateNote(seller, { accountId: account, text: 'Their budget is tighter than they say.' });
        expect((await listCrmPrivateNotes(seller, { accountId: account })).items.map((n) => n.id)).toEqual([note.id]);
        for (const k of ['owner', 'manager', 'seller2'] as const) {
            const other = await ctxOf(T1, user[k]);
            expect((await listCrmPrivateNotes(other, { accountId: account })).items).toEqual([]);
            expect(await reasonOf(updateCrmPrivateNote(other, note.id, 'mine now'))).toBe('CRM_PRIVATE_NOTE_NOT_FOUND');
            expect(await reasonOf(deleteCrmPrivateNote(other, note.id))).toBe('CRM_PRIVATE_NOTE_NOT_FOUND');
            const seen = await runInTenantContext(other, (db) => db.crmPrivateNote.count({ where: { id: note.id } }));
            expect(seen).toBe(0);
        }
        expect(await prisma.crmTimelineEvent.count({ where: { tenantId: T1, accountId: account } })).toBe(timelineBefore);
        // Stored encrypted.
        const raw = await prisma.$queryRaw<Array<{ body: string }>>`SELECT body FROM "CrmPrivateNote" WHERE id = ${note.id}`;
        expect(raw[0].body).not.toContain('budget');

        const changed = await updateCrmPrivateNote(seller, note.id, 'Budget confirmed.');
        expect(changed.body).toBe('Budget confirmed.');
        await deleteCrmPrivateNote(seller, note.id);
        expect((await listCrmPrivateNotes(seller, { accountId: account })).items).toEqual([]);
    });

    it('nobody can write one in another person’s name, and another workspace sees none', async () => {
        const seller = await ctxOf(T1, user.seller);
        const note = await addCrmPrivateNote(seller, { accountId: account, text: 'Kept for later.' });
        const forged = await refusal(
            runInTenantContext(await ctxOf(T1, user.owner), (db) =>
                db.crmPrivateNote.create({ data: { tenantId: T1, authorUserId: user.seller, accountId: account, body: 'planted' } }),
            ),
        );
        expect(forged).not.toBe('RESOLVED');
        const elsewhere = await runInTenantContext(await ctxOf(T2, user.owner2), (db) => db.crmPrivateNote.count({ where: { id: note.id } }));
        expect(elsewhere).toBe(0);
    });

    it('the import reversal learns an account carries somebody’s note, and nothing more', async () => {
        const seller2 = await ctxOf(T1, user.seller2);
        const rows = await runInTenantContext(seller2, (db) =>
            db.$queryRaw<Array<{ accountId: string }>>`
                SELECT n AS "accountId" FROM crm_accounts_with_private_notes(${T1}, ${[account, otherAccount]}::text[]) AS n`,
        );
        expect(rows.map((r) => r.accountId)).toEqual([account]);
        const fromElsewhere = await runInTenantContext(await ctxOf(T2, user.owner2), (db) =>
            db.$queryRaw<Array<{ accountId: string }>>`
                SELECT n AS "accountId" FROM crm_accounts_with_private_notes(${T1}, ${[account]}::text[]) AS n`,
        );
        expect(fromElsewhere).toEqual([]);
    });
});

describe('a CRM task is changed only through CRM', () => {
    it('the generic task paths refuse it by name', async () => {
        const seller = await ctxOf(T1, user.seller);
        const manager = await ctxOf(T1, user.manager);
        const { task } = await createCrmTask(seller, { accountId: account, title: 'Only through CRM' });
        expect(await reasonOf(updateTask(manager, task.id, { title: 'renamed' }))).toBe('MODULE_TASK_OWN_ROUTES');
        expect(await reasonOf(setTaskStatus(manager, task.id, 'CLOSED'))).toBe('MODULE_TASK_OWN_ROUTES');
        expect(await reasonOf(assignTask(manager, task.id, user.seller2))).toBe('MODULE_TASK_OWN_ROUTES');
        expect(await reasonOf(addTaskComment(manager, task.id, 'a comment'))).toBe('MODULE_TASK_OWN_ROUTES');
        expect(await reasonOf(setTaskChecklistItem(manager, task.id, 'step-1', true))).toBe('MODULE_TASK_OWN_ROUTES');
        expect((await prisma.task.findUniqueOrThrow({ where: { id: task.id } })).version).toBe(1);
    });

    it('the database refuses a write that does not name CRM as its writer, the OWNER included', async () => {
        const seller = await ctxOf(T1, user.seller);
        const { task } = await createCrmTask(seller, { accountId: account, title: 'Guarded by the database' });
        const owner = await ctxOf(T1, user.owner);
        const moved = await runInTenantContext(owner, (db) => db.task.updateMany({ where: { id: task.id }, data: { status: 'CLOSED' } }));
        expect(moved.count).toBe(0);
        const planted = await refusal(
            runInTenantContext(owner, (db) =>
                db.task.create({ data: { tenantId: T1, title: 'Planted', createdByUserId: user.owner, sourceModule: 'CRM' } }),
            ),
        );
        expect(planted).not.toBe('RESOLVED');
        const linked = await refusal(
            runInTenantContext(owner, (db) =>
                db.taskLink.create({ data: { tenantId: T1, taskId: task.id, entityType: 'CONTROL', entityId: 'control-x' } }),
            ),
        );
        expect(linked).not.toBe('RESOLVED');
        expect((await prisma.task.findUniqueOrThrow({ where: { id: task.id } })).status).toBe('OPEN');
    });

    it('a task fact is recorded once per version', async () => {
        const seller = await ctxOf(T1, user.seller);
        const { task } = await createCrmTask(seller, { accountId: account, title: 'One fact' });
        const dup = await refusal(
            prisma.crmTimelineEvent.create({
                data: { tenantId: T1, kind: 'TASK_CREATED', accountId: account, dataJson: { taskId: task.id, taskVersion: 1 } },
            }),
        );
        expect(dup).not.toBe('RESOLVED');
    });
});

describe('a workspace without CRM', () => {
    it('has no CRM tasks to make or list', async () => {
        const owner3 = await ctxOf(T3, user.owner3);
        expect((await refusal(listCrmTasks(owner3))) as { status?: number }).toMatchObject({ status: 404 });
        expect((await refusal(createCrmTask(owner3, { accountId: account, title: 'x' }))) as { status?: number }).toMatchObject({
            status: 404,
        });
    });
});
