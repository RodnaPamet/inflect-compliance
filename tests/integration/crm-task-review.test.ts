/**
 * P05.H — THE TASK ENGINE'S HARDENING REVIEW (Inflect Business, U23), against
 * the real database with row-level security live and the list cache on.
 *
 * Independent of the suites that built P05.1 to P05.3: every step goes through
 * the command, route or job a person or a worker reaches, and the evidence is
 * read back from the queue (`TaskReminder`), the bell (`Notification`), the
 * account's timeline and the legacy task surfaces. Three workspaces:
 *
 *   - ALONE, under an organization in EXPLICIT module mode granted CRM and
 *     nothing else (GRC, Audit off; flagged for ERP, which it does not hold);
 *   - BOTH, a legacy workspace whose organization holds CRM: GRC and CRM;
 *   - GRC, a legacy workspace flagged for CRM whose organization holds none.
 *
 * The release gate, then its attempted disproof:
 *   - a reader holding CRM and GRC sees both in one task list;
 *   - a completed task disappears from overdue everywhere, leaves one
 *     completion fact and generates no late reminder;
 *   - a delayed duplicate job yields one visible notice for the current
 *     assignee;
 *   - a private task reassigned and its first owner revoked while delivery is
 *     delayed, and again after its local due date moves: no stale notice or
 *     note reaches the former owner, only the current due version reminds.
 * Around it: both Sofia daylight-saving days, the recovery rehearsed with the
 * brake on, a GRC-only person and an API client that reads no CRM, a stale
 * permission, and CRM switched off.
 */
import { randomUUID } from 'crypto';
import { NextRequest } from 'next/server';
import { PrismaClient, Role } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers } from '../helpers/audit-cleanup';
import { nextSofiaClockChangePair } from '../helpers/sofia-clock-change';
import { hashForLookup } from '@/lib/security/encryption';
import { resolveTenantContext } from '@/lib/tenant-context';
import { generateApiKey } from '@/lib/auth/api-key-auth';
import { MODULE_NOT_GRANTED } from '@/lib/modules/gate';
import { localDateOf } from '@/lib/tasks/deadline';
import type { RequestContext } from '@/app-layer/types';
import { createCrmAccount, getCrmAccount, updateCrmAccount } from '@/app-layer/usecases/crm/accounts';
import {
    cancelCrmTask,
    completeCrmTask,
    createCrmTask,
    getCrmTask,
    listCrmTasks,
    nextCrmAccountTask,
    reassignCrmTask,
    rescheduleCrmTask,
} from '@/app-layer/usecases/crm/tasks';
import { addCrmPrivateNote, listCrmPrivateNotes } from '@/app-layer/usecases/crm/private-notes';
import { listCrmTimeline } from '@/app-layer/usecases/crm/timeline';
import { searchCrm } from '@/app-layer/usecases/crm/search';
import { getTask, getTaskMetrics, listTasks } from '@/app-layer/usecases/task';
import { getUnifiedSearch } from '@/app-layer/usecases/search';
import { listMyNotifications } from '@/app-layer/usecases/notification';
import { listTasksTool } from '@/lib/mcp/tools/work-tools';
import { dispatchTaskReminders, taskReminderDedupeKey } from '@/app-layer/jobs/task-reminder-dispatch';
import { rebuildTaskReminders } from '@/app-layer/jobs/task-reminder-rebuild';
import * as tenantTasksRoute from '@/app/api/t/[tenantSlug]/tasks/route';
import * as tenantTaskRoute from '@/app/api/t/[tenantSlug]/tasks/[taskId]/route';
import * as taskStatusRoute from '@/app/api/t/[tenantSlug]/tasks/[taskId]/status/route';
import * as flatTasksRoute from '@/app/api/tasks/route';
import * as crmTasksRoute from '@/app/api/t/[tenantSlug]/crm/tasks/route';
import * as crmTaskRoute from '@/app/api/t/[tenantSlug]/crm/tasks/[taskId]/route';

/** The brake, rehearsed in isolation: the leaf module read through a getter. */
const mockBrake = { active: true };
jest.mock('@/lib/tasks/reminder-brake', () => ({
    get TASK_REMINDER_DISPATCH_ACTIVE() {
        return mockBrake.active;
    },
}));

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);

const SUITE = randomUUID().slice(0, 8);
const ORG_X = `ctr-x-${SUITE}`;
const ORG_L = `ctr-l-${SUITE}`;
const ORG_G = `ctr-g-${SUITE}`;
const ALONE = `ctr-1-${SUITE}`;
const BOTH = `ctr-2-${SUITE}`;
const GRC = `ctr-3-${SUITE}`;
const TENANTS = [ALONE, BOTH, GRC];
const SOFIA = 'Europe/Sofia';

const saved = { crm: process.env.MODULE_PREVIEW_CRM_TENANTS, erp: process.env.MODULE_PREVIEW_ERP_TENANTS };
const orgId: Record<string, string> = {};
const PEOPLE = {
    owner: [ALONE, Role.OWNER],
    manager: [ALONE, Role.ADMIN],
    sellerA: [ALONE, Role.EDITOR],
    sellerB: [ALONE, Role.EDITOR],
    sellerC: [ALONE, Role.EDITOR],
    sellerE: [ALONE, Role.EDITOR],
    sellerF: [ALONE, Role.EDITOR],
    ownerL: [BOTH, Role.OWNER],
    reader: [BOTH, Role.READER],
    auditor: [BOTH, Role.AUDITOR],
    sellerD: [BOTH, Role.EDITOR],
    ownerG: [GRC, Role.OWNER],
    grcEditor: [GRC, Role.EDITOR],
} as const;
type Person = keyof typeof PEOPLE;
const user = {} as Record<Person, string>;
const key: Record<'alone' | 'bothAll' | 'bothTasksOnly' | 'bothTasksAndCrm' | 'grc', string> = {
    alone: '',
    bothAll: '',
    bothTasksOnly: '',
    bothTasksAndCrm: '',
    grc: '',
};

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

async function ctxOf(person: Person): Promise<RequestContext> {
    const [tenantId] = PEOPLE[person];
    const t = await resolveTenantContext({ tenantId }, user[person]);
    return makeRequestContext(t.role, {
        requestId: randomUUID(),
        userId: user[person],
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

type Handler = (req: NextRequest, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;

/** One request to a real route handler, as an API client sends it. */
async function call(
    handler: unknown,
    method: string,
    path: string,
    params: Record<string, string>,
    opts: { key: string; body?: unknown },
): Promise<Response> {
    const headers = new Headers({ authorization: `Bearer ${opts.key}` });
    let body: string | undefined;
    if (opts.body !== undefined) {
        headers.set('content-type', 'application/json');
        body = JSON.stringify(opts.body);
    }
    const req = new NextRequest(`http://localhost${path}`, { method, headers, body });
    return (handler as Handler)(req, { params: Promise.resolve(params) });
}

/** The legacy task list's ids, as the tasks page reads them through its API. */
async function legacyListIds(tenantId: string, apiKey: string, query = ''): Promise<string[]> {
    const res = await call(tenantTasksRoute.GET, 'GET', `/api/t/${tenantId}/tasks${query}`, { tenantSlug: tenantId }, { key: apiKey });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { rows: Array<{ id: string }> };
    return body.rows.map((r) => r.id);
}

const ids = (rows: unknown) => (rows as Array<{ id: string }>).map((r) => r.id);

/** A timed deadline this far ahead, on a whole minute so the plan is exact. */
function dueIn(ms: number): Date {
    return new Date(Math.floor((Date.now() + ms) / MINUTE) * MINUTE);
}

/** The Sofia wall clock of an instant, as `YYYY-MM-DD HH:mm`. */
function sofiaClock(at: Date): string {
    const part = (type: string) =>
        new Intl.DateTimeFormat('en-CA', {
            timeZone: SOFIA,
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
            hourCycle: 'h23',
        })
            .formatToParts(at)
            .find((p) => p.type === type)!.value;
    return `${part('year')}-${part('month')}-${part('day')} ${part('hour')}:${part('minute')}`;
}

/** A calendar day `days` after another, as `YYYY-MM-DD`. */
function dayAfter(on: string, days: number): string {
    const [y, m, d] = on.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

const remindersOf = (taskId: string) =>
    prisma.taskReminder.findMany({ where: { taskId }, orderBy: [{ dueVersion: 'asc' }, { createdAt: 'asc' }] });

const noticesOf = (tenantId: string, taskId: string) =>
    prisma.notification.findMany({
        where: { tenantId, dedupeKey: { startsWith: `${tenantId}:TASK_REMINDER:${taskId}:` } },
        orderBy: { createdAt: 'asc' },
    });

/** The account's task facts, read back through the timeline a seller opens. */
async function taskFacts(reader: RequestContext, accountId: string, taskId: string) {
    const { items } = await listCrmTimeline(reader, { accountId }, { limit: 100 });
    return items
        .filter((e) => (e.data as { taskId?: string } | null)?.taskId === taskId)
        .reverse()
        .map((e) => ({ kind: e.kind, data: e.data as Record<string, unknown> }));
}

/** Close tasks a test leaves open, so a later pass of the same workspace finds none of its rows. */
async function settle(tenantPerson: Person, taskIds: string[]): Promise<void> {
    const ctx = await ctxOf(tenantPerson);
    for (const id of taskIds) {
        const row = await prisma.task.findUniqueOrThrow({ where: { id }, select: { version: true, status: true } });
        if (!['OPEN', 'TRIAGED', 'IN_PROGRESS', 'IN_REVIEW', 'BLOCKED'].includes(row.status)) continue;
        await cancelCrmTask(ctx, id, row.version);
    }
}

async function makeKey(tenantId: string, creator: string, scopes: string[]): Promise<string> {
    const { plaintext, keyHash, keyPrefix } = generateApiKey();
    await prisma.tenantApiKey.create({ data: { tenantId, name: `ctr-${SUITE}`, keyPrefix, keyHash, scopes, createdById: creator } });
    return plaintext;
}

const fixture = { bothAccount: '', crmBoth: '', legacyBoth: '', legacyGrc: '' };

beforeAll(async () => {
    process.env.MODULE_PREVIEW_CRM_TENANTS = TENANTS.join(',');
    process.env.MODULE_PREVIEW_ERP_TENANTS = TENANTS.join(',');
    orgId[ORG_X] = (await prisma.organization.create({ data: { name: ORG_X, slug: ORG_X, modulePolicy: 'EXPLICIT' } })).id;
    orgId[ORG_L] = (await prisma.organization.create({ data: { name: ORG_L, slug: ORG_L } })).id;
    orgId[ORG_G] = (await prisma.organization.create({ data: { name: ORG_G, slug: ORG_G } })).id;
    await prisma.organizationModuleGrant.createMany({
        data: [
            { organizationId: orgId[ORG_X], module: 'CRM' },
            { organizationId: orgId[ORG_L], module: 'CRM' },
        ],
    });
    const orgOf: Record<string, string> = { [ALONE]: ORG_X, [BOTH]: ORG_L, [GRC]: ORG_G };
    for (const t of TENANTS) await prisma.tenant.create({ data: { id: t, name: t, slug: t, organizationId: orgId[orgOf[t]] } });
    for (const person of Object.keys(PEOPLE) as Person[]) {
        const [tenantId, role] = PEOPLE[person];
        const email = `ctr-${person}-${SUITE}@example.test`;
        user[person] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: `CTR ${person}` } })).id;
        await prisma.tenantMembership.create({ data: { tenantId, userId: user[person], role } });
    }
    key.alone = await makeKey(ALONE, user.owner, ['*']);
    key.bothAll = await makeKey(BOTH, user.ownerL, ['*']);
    key.bothTasksOnly = await makeKey(BOTH, user.ownerL, ['tasks:read']);
    key.bothTasksAndCrm = await makeKey(BOTH, user.ownerL, ['tasks:read', 'crm:read']);
    key.grc = await makeKey(GRC, user.ownerG, ['*']);

    // The legacy product's tasks, made through its own route.
    const made = async (tenantId: string, apiKey: string, title: string) => {
        const res = await call(tenantTasksRoute.POST, 'POST', `/api/t/${tenantId}/tasks`, { tenantSlug: tenantId }, { key: apiKey, body: { title } });
        expect(res.status).toBe(201);
        return ((await res.json()) as { id: string }).id;
    };
    fixture.legacyBoth = await made(BOTH, key.bothAll, 'Review the access policy');
    fixture.legacyGrc = await made(GRC, key.grc, 'Collect the firewall evidence');
    // A CRM task in the workspace holding both, through CRM's own command.
    const sellerD = await ctxOf('sellerD');
    fixture.bothAccount = (await createCrmAccount(sellerD, { name: 'Cormorant Freight' })).id;
    fixture.crmBoth = (
        await createCrmTask(sellerD, {
            accountId: fixture.bothAccount,
            title: 'Call Cormorant about the renewal',
            deadline: { kind: 'TIME', at: dueIn(2 * DAY) },
        })
    ).task.id;
});

afterAll(async () => {
    for (const [name, value] of [
        ['MODULE_PREVIEW_CRM_TENANTS', saved.crm],
        ['MODULE_PREVIEW_ERP_TENANTS', saved.erp],
    ] as const) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
    }
    const inTenants = { where: { tenantId: { in: TENANTS } } };
    await deleteAuditRowsForTenants(prisma, TENANTS);
    await prisma.notification.deleteMany(inTenants);
    await prisma.notificationOutbox.deleteMany(inTenants);
    await prisma.taskReminder.deleteMany(inTenants);
    await prisma.userNotificationPreference.deleteMany(inTenants);
    await prisma.crmPrivateNote.deleteMany(inTenants);
    await prisma.taskComment.deleteMany(inTenants);
    await prisma.taskWatcher.deleteMany(inTenants);
    await prisma.taskLink.deleteMany(inTenants);
    await prisma.task.deleteMany(inTenants);
    await prisma.taskKeySequence.deleteMany(inTenants);
    await prisma.moduleOutboxEvent.deleteMany(inTenants);
    await prisma.crmTimelineEvent.deleteMany(inTenants);
    await prisma.crmAccount.deleteMany(inTenants);
    await prisma.tenantApiKey.deleteMany(inTenants);
    await prisma.tenantModuleOptOut.deleteMany(inTenants);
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

describe('one task list for every module (release gate)', () => {
    it('a reader holding CRM and GRC sees both: the task list, its API, the flat API, MCP list_tasks and search', async () => {
        const reader = await ctxOf('reader');
        expect(reader.heldModules).toEqual(['CRM']);
        const both = [fixture.legacyBoth, fixture.crmBoth].sort();
        expect(ids(await listTasks(reader)).sort()).toEqual(both);
        expect(ids(await listTasksTool.run(reader, {})).sort()).toEqual(both);
        expect((await legacyListIds(BOTH, key.bothTasksAndCrm)).sort()).toEqual(both);
        // The flat route takes only a full-access key (an unmapped path for a scoped one).
        const flat = await call(flatTasksRoute.GET, 'GET', '/api/tasks', {}, { key: key.bothAll });
        expect(flat.status).toBe(200);
        expect(ids(await flat.json()).sort()).toEqual(both);
        const hits = (await getUnifiedSearch(reader, 'Cormorant')).hits.filter((h) => h.type === 'task').map((h) => h.id);
        expect(hits).toEqual([fixture.crmBoth]);
        // And the CRM side reads the same task.
        expect((await listCrmTasks(reader, { view: 'open' })).items.map((t) => t.id)).toEqual([fixture.crmBoth]);
    });

    it('a GRC-only person sees no CRM task anywhere: an auditor where CRM is held, and a member where it is not', async () => {
        const auditor = await ctxOf('auditor');
        expect(auditor.heldModules).toEqual(['CRM']);
        expect(auditor.appPermissions.crm.view).toBe(false);
        expect(ids(await listTasks(auditor))).toEqual([fixture.legacyBoth]);
        expect(ids(await listTasksTool.run(auditor, {}))).toEqual([fixture.legacyBoth]);
        expect(ids(await listTasksTool.run(auditor, { due: 'next7d' }))).toEqual([]);
        expect(await reasonOf(getTask(auditor, fixture.crmBoth))).not.toBe('RESOLVED');
        expect((await getUnifiedSearch(auditor, 'Cormorant')).hits.filter((h) => h.type === 'task')).toEqual([]);
        expect(await reasonOf(listCrmTasks(auditor))).not.toBe('RESOLVED');
        expect((await getTaskMetrics(auditor)).total).toBe(1);

        const grc = await ctxOf('grcEditor');
        expect(grc.heldModules).toEqual([]);
        expect(ids(await listTasks(grc))).toEqual([fixture.legacyGrc]);
        expect(ids(await listTasksTool.run(grc, {}))).toEqual([fixture.legacyGrc]);
        expect(await reasonOf(listCrmTasks(grc))).toBe(MODULE_NOT_GRANTED);
    });

    it('an API client without the CRM read key gets no CRM task from any route: the list, the flat API, the task itself, CRM’s own list', async () => {
        expect(await legacyListIds(BOTH, key.bothTasksOnly)).toEqual([fixture.legacyBoth]);
        // The flat route is not open to a scoped key at all.
        const flat = await call(flatTasksRoute.GET, 'GET', '/api/tasks', {}, { key: key.bothTasksOnly });
        expect(flat.status).toBe(403);
        const one = await call(tenantTaskRoute.GET, 'GET', `/api/t/${BOTH}/tasks/${fixture.crmBoth}`, { tenantSlug: BOTH, taskId: fixture.crmBoth }, { key: key.bothTasksOnly });
        expect(one.status).toBe(404);
        const crmList = await call(crmTasksRoute.GET, 'GET', `/api/t/${BOTH}/crm/tasks`, { tenantSlug: BOTH }, { key: key.bothTasksOnly });
        expect(crmList.status).toBe(403);
        // Where CRM is not held at all, CRM's routes are not there.
        const absent = await call(crmTasksRoute.GET, 'GET', `/api/t/${GRC}/crm/tasks`, { tenantSlug: GRC }, { key: key.grc });
        expect(absent.status).toBe(404);
        expect(await legacyListIds(GRC, key.grc)).toEqual([fixture.legacyGrc]);
    });

    it('the legacy routes still work for the legacy task, and refuse a CRM task by name', async () => {
        const moved = await call(taskStatusRoute.POST, 'POST', `/api/t/${BOTH}/tasks/${fixture.legacyBoth}/status`, { tenantSlug: BOTH, taskId: fixture.legacyBoth }, {
            key: key.bothAll,
            body: { status: 'IN_PROGRESS' },
        });
        expect(moved.status).toBe(200);
        const refused = await call(taskStatusRoute.POST, 'POST', `/api/t/${BOTH}/tasks/${fixture.crmBoth}/status`, { tenantSlug: BOTH, taskId: fixture.crmBoth }, {
            key: key.bothAll,
            body: { status: 'IN_PROGRESS' },
        });
        expect(refused.status).toBe(409);
        const refusal = (await refused.json()) as { error?: { details?: { reason?: string } } };
        expect(refusal.error?.details?.reason).toBe('MODULE_TASK_OWN_ROUTES');
        // A key holding CRM opens it through CRM's own route.
        const own = await call(crmTaskRoute.GET, 'GET', `/api/t/${BOTH}/crm/tasks/${fixture.crmBoth}`, { tenantSlug: BOTH, taskId: fixture.crmBoth }, { key: key.bothAll });
        expect(own.status).toBe(200);
    });
});

describe('a completed task disappears from overdue everywhere (release gate)', () => {
    it('two people complete it at once: one completion, one fact, gone from every overdue read at the next request, and no late reminder', async () => {
        const sellerD = await ctxOf('sellerD');
        const reader = await ctxOf('reader');
        const overdue = (
            await createCrmTask(sellerD, {
                accountId: fixture.bothAccount,
                title: 'Send Cormorant the signed annex',
                deadline: { kind: 'TIME', at: new Date(Date.now() - 2 * HOUR) },
            })
        ).task;
        const due = dueIn(3 * HOUR);
        const soon = (await createCrmTask(sellerD, { accountId: fixture.bothAccount, title: 'Confirm the pickup slot', deadline: { kind: 'TIME', at: due } })).task;
        expect(overdue.overdue).toBe(true);

        // Every overdue surface lists it, which also fills the list caches.
        const metricsBefore = await getTaskMetrics(reader);
        expect(ids(await listTasks(reader, { due: 'overdue' }))).toContain(overdue.id);
        expect(ids(await listTasksTool.run(reader, { due: 'overdue' }))).toContain(overdue.id);
        expect(await legacyListIds(BOTH, key.bothAll, '?due=overdue')).toContain(overdue.id);
        expect((await listCrmTasks(sellerD, { view: 'overdue' })).items.map((t) => t.id)).toContain(overdue.id);
        expect((await nextCrmAccountTask(sellerD, fixture.bothAccount))?.id).toBe(overdue.id);

        const ownerL = await ctxOf('ownerL');
        const results = await Promise.all([
            completeCrmTask(sellerD, overdue.id, { expectedVersion: overdue.version }),
            completeCrmTask(ownerL, overdue.id, { expectedVersion: overdue.version }),
            completeCrmTask(sellerD, soon.id, { expectedVersion: soon.version }),
            completeCrmTask(ownerL, soon.id, { expectedVersion: soon.version }),
        ]);
        expect(results.slice(0, 2).map((r) => r.replayed).sort()).toEqual([false, true]);
        expect(results.slice(2).map((r) => r.replayed).sort()).toEqual([false, true]);
        for (const id of [overdue.id, soon.id]) {
            const facts = await taskFacts(sellerD, fixture.bothAccount, id);
            expect(facts.filter((f) => f.kind === 'TASK_COMPLETED')).toHaveLength(1);
            expect(await prisma.auditLog.count({ where: { tenantId: BOTH, entityId: id, action: 'CRM_TASK_COMPLETED' } })).toBe(1);
        }

        // Gone from overdue at the next read of every surface, cached or not.
        expect(ids(await listTasks(reader, { due: 'overdue' }))).not.toContain(overdue.id);
        expect(ids(await listTasksTool.run(reader, { due: 'overdue' }))).not.toContain(overdue.id);
        expect(await legacyListIds(BOTH, key.bothAll, '?due=overdue')).not.toContain(overdue.id);
        expect((await getTaskMetrics(reader)).overdue).toBe(metricsBefore.overdue - 1);
        expect((await listCrmTasks(sellerD, { view: 'overdue' })).items.map((t) => t.id)).not.toContain(overdue.id);
        expect((await nextCrmAccountTask(sellerD, fixture.bothAccount))?.id).not.toBe(overdue.id);
        const today = (await listCrmTasks(sellerD, { view: 'today' })).items.find((t) => t.id === overdue.id);
        expect(today).toMatchObject({ status: 'DONE', overdue: false });

        // No late reminder: its time comes and goes, twice, and nothing is sent.
        const fire = new Date(due.getTime() - HOUR + 5_000);
        await dispatchTaskReminders({ tenantId: BOTH, now: fire });
        await dispatchTaskReminders({ tenantId: BOTH, now: new Date(fire.getTime() + 10 * MINUTE) });
        expect(await noticesOf(BOTH, soon.id)).toEqual([]);
        expect((await remindersOf(soon.id)).map((r) => [r.status, r.outcome])).toEqual([['CANCELLED', 'TASK_CLOSED']]);
        expect(await remindersOf(overdue.id)).toEqual([]);
    });
});

describe('a private task reassigned and its first owner revoked while delivery is delayed (attempted disproof)', () => {
    it('the current assignee gets one notice through the first attempt and its retry; the former owner gets nothing; no note travels', async () => {
        const sellerA = await ctxOf('sellerA');
        const NOTE = `kestrel-${SUITE}: they will move to a rival in March`;
        const account = await createCrmAccount(sellerA, { name: 'Kestrel Partners', visibility: 'PRIVATE' });
        await addCrmPrivateNote(sellerA, { accountId: account.id, text: NOTE });
        expect((await listCrmPrivateNotes(sellerA, { accountId: account.id })).items.map((n) => n.body)).toEqual([NOTE]);
        const due = dueIn(3 * HOUR);
        const { task } = await createCrmTask(sellerA, { accountId: account.id, title: 'Visit Kestrel', deadline: { kind: 'TIME', at: due } });
        expect((await remindersOf(task.id)).map((r) => [r.dueVersion, r.recipientUserId, r.status])).toEqual([[task.dueVersion, user.sellerA, 'PENDING']]);

        // While private, nobody else can be given it, and a manager cannot even see it.
        const manager = await ctxOf('manager');
        expect(await reasonOf(reassignCrmTask(sellerA, task.id, { expectedVersion: task.version, assigneeUserId: user.sellerB }))).toBe(
            'CRM_PRIVATE_TASK_ASSIGNEE',
        );
        expect(await reasonOf(reassignCrmTask(manager, task.id, { expectedVersion: task.version, assigneeUserId: user.sellerB }))).toBe(
            'MODULE_TASK_NOT_FOUND',
        );

        // Delivery is delayed past the reminder's time. Meanwhile: the account
        // becomes the team's, the manager gives the task to B, A is revoked.
        await updateCrmAccount(sellerA, account.id, { version: account.version, visibility: 'TEAM' });
        const before = await getCrmTask(manager, task.id);
        await reassignCrmTask(manager, task.id, { expectedVersion: before.version, assigneeUserId: user.sellerB });
        await prisma.tenantMembership.updateMany({ where: { tenantId: ALONE, userId: user.sellerA }, data: { status: 'DEACTIVATED' } });

        const late = new Date(due.getTime() - HOUR + 30 * MINUTE);
        const firstAttempt = await dispatchTaskReminders({ tenantId: ALONE, now: late });
        // The retry: the same delayed job twice at once, then once more later.
        const retries = await Promise.all([
            dispatchTaskReminders({ tenantId: ALONE, now: late }),
            dispatchTaskReminders({ tenantId: ALONE, now: new Date(late.getTime() + 10 * MINUTE) }),
        ]);
        expect(firstAttempt.sent).toBe(1);
        expect(retries.reduce((n, p) => n + p.sent, 0)).toBe(0);

        const notices = await noticesOf(ALONE, task.id);
        expect(notices.map((n) => [n.userId, n.dedupeKey])).toEqual([[user.sellerB, taskReminderDedupeKey(ALONE, task.id, task.dueVersion)]]);
        expect(await prisma.notification.count({ where: { tenantId: ALONE, userId: user.sellerA } })).toBe(0);

        // The note is nowhere but its author's own list: not in a notice, the
        // bell B reads, the task, the account, the timeline, the audit trail or the outbox.
        const sellerB = await ctxOf('sellerB');
        const everything = JSON.stringify([
            await prisma.notification.findMany({ where: { tenantId: ALONE } }),
            await listMyNotifications(sellerB),
            await getCrmTask(sellerB, task.id),
            await getCrmAccount(sellerB, account.id),
            await listCrmTimeline(sellerB, { accountId: account.id }, { limit: 100 }),
            await prisma.auditLog.findMany({ where: { tenantId: ALONE } }),
            await prisma.moduleOutboxEvent.findMany({ where: { tenantId: ALONE } }),
            await prisma.taskReminder.findMany({ where: { tenantId: ALONE } }),
        ]);
        expect(everything).not.toContain(NOTE);
        expect(everything).not.toContain('rival in March');
        expect((await listCrmPrivateNotes(sellerB, { accountId: account.id })).items).toEqual([]);

        // The queue and the timeline tell the same story: one due version,
        // reminded once, to the person the last reassignment names.
        const facts = await taskFacts(sellerB, account.id, task.id);
        expect(facts.map((f) => f.kind)).toEqual(['TASK_CREATED', 'TASK_REASSIGNED']);
        expect(facts[1].data).toMatchObject({ fromAssigneeUserId: user.sellerA, assigneeUserId: user.sellerB });
        const queue = await remindersOf(task.id);
        expect(queue.map((r) => [r.dueVersion, r.recipientUserId, r.status])).toEqual([[task.dueVersion, user.sellerB, 'SENT']]);
        expect(queue[0].notificationId).toBe(notices[0].id);
    });

    it('again after the local due date moves: only the current due version reminds, and only the current assignee', async () => {
        const sellerC = await ctxOf('sellerC');
        const NOTE = `heron-${SUITE}: the budget is cut by a third`;
        const account = await createCrmAccount(sellerC, { name: 'Heron Works', visibility: 'PRIVATE' });
        await addCrmPrivateNote(sellerC, { accountId: account.id, text: NOTE });
        const d1 = localDateOf(new Date(Date.now() + 3 * DAY), SOFIA);
        const d2 = dayAfter(d1, 2);
        const { task } = await createCrmTask(sellerC, { accountId: account.id, title: 'Heron renewal', deadline: { kind: 'DATE', on: d1 } });
        const [v1] = await remindersOf(task.id);
        expect(sofiaClock(v1.fireAt)).toBe(`${d1} 09:00`);

        // The local due date moves, then the same story as before.
        const moved = await rescheduleCrmTask(sellerC, task.id, { expectedVersion: task.version, deadline: { kind: 'DATE', on: d2 } });
        expect(moved.task.dueVersion).toBe(task.dueVersion + 1);
        await updateCrmAccount(sellerC, account.id, { version: account.version, visibility: 'TEAM' });
        const manager = await ctxOf('manager');
        const current = await getCrmTask(manager, task.id);
        await reassignCrmTask(manager, task.id, { expectedVersion: current.version, assigneeUserId: user.sellerB });
        await prisma.tenantMembership.updateMany({ where: { tenantId: ALONE, userId: user.sellerC }, data: { status: 'DEACTIVATED' } });

        // The old version's time passes with delivery delayed: nothing.
        const oldTime = await dispatchTaskReminders({ tenantId: ALONE, now: new Date(v1.fireAt.getTime() + 30 * MINUTE) });
        expect(oldTime.sent).toBe(0);
        expect(await noticesOf(ALONE, task.id)).toEqual([]);
        // The new version's time: one notice to B, of the new version, and a retry sends nothing.
        const v2 = (await remindersOf(task.id)).find((r) => r.dueVersion === moved.task.dueVersion)!;
        expect(sofiaClock(v2.fireAt)).toBe(`${d2} 09:00`);
        const at = new Date(v2.fireAt.getTime() + MINUTE);
        expect((await dispatchTaskReminders({ tenantId: ALONE, now: at })).sent).toBe(1);
        expect((await dispatchTaskReminders({ tenantId: ALONE, now: at })).sent).toBe(0);
        const notices = await noticesOf(ALONE, task.id);
        expect(notices.map((n) => [n.userId, n.dedupeKey])).toEqual([[user.sellerB, taskReminderDedupeKey(ALONE, task.id, moved.task.dueVersion)]]);
        expect(await prisma.notification.count({ where: { tenantId: ALONE, userId: user.sellerC } })).toBe(0);
        expect(JSON.stringify(await prisma.notification.findMany({ where: { tenantId: ALONE } }))).not.toContain(NOTE);

        // Queue against timeline: every due version the timeline names has one
        // row; the superseded one never fired; the current one fired once, to B.
        const sellerB = await ctxOf('sellerB');
        const facts = await taskFacts(sellerB, account.id, task.id);
        expect(facts.map((f) => f.kind)).toEqual(['TASK_CREATED', 'TASK_RESCHEDULED', 'TASK_REASSIGNED']);
        expect(facts[1].data).toMatchObject({ dueVersion: moved.task.dueVersion });
        expect(facts[2].data).toMatchObject({ fromAssigneeUserId: user.sellerC, assigneeUserId: user.sellerB });
        expect((await remindersOf(task.id)).map((r) => [r.dueVersion, r.recipientUserId, r.status, r.outcome])).toEqual([
            [task.dueVersion, user.sellerC, 'CANCELLED', 'DUE_MOVED'],
            [moved.task.dueVersion, user.sellerB, 'SENT', null],
        ]);
        await settle('manager', [task.id]);
    });

    it('a row the sync never re-pointed, still naming the revoked owner, goes to the current assignee rather than being dropped', async () => {
        const manager = await ctxOf('manager');
        const account = (await createCrmAccount(manager, { name: 'Plover Shipping' })).id;
        const due = dueIn(3 * HOUR);
        const { task } = await createCrmTask(manager, { accountId: account, title: 'Plover handover', assigneeUserId: user.sellerB, deadline: { kind: 'TIME', at: due } });
        // As if a writer had raced the reassignment: the row names a seller who has since been revoked.
        await prisma.tenantMembership.updateMany({ where: { tenantId: ALONE, userId: user.sellerF }, data: { status: 'DEACTIVATED' } });
        await prisma.taskReminder.updateMany({ where: { taskId: task.id }, data: { recipientUserId: user.sellerF } });

        const fire = new Date(due.getTime() - HOUR + MINUTE);
        await dispatchTaskReminders({ tenantId: ALONE, now: fire });
        expect(await noticesOf(ALONE, task.id)).toEqual([]);
        expect((await remindersOf(task.id))[0]).toMatchObject({ status: 'PENDING', recipientUserId: user.sellerB });
        await dispatchTaskReminders({ tenantId: ALONE, now: new Date(fire.getTime() + MINUTE) });
        expect((await noticesOf(ALONE, task.id)).map((n) => n.userId)).toEqual([user.sellerB]);
        expect(await prisma.notification.count({ where: { tenantId: ALONE, userId: user.sellerF } })).toBe(0);
    });
});

describe('both Sofia daylight-saving days, through the real command', () => {
    it('an all-day deadline is reminded at 09:00 local on the day either side of each change, and is due at that local day’s end', async () => {
        const change = nextSofiaClockChangePair();
        const sellerB = await ctxOf('sellerB');
        const account = (await createCrmAccount(sellerB, { name: 'Avocet Mills' })).id;
        const spring = (await createCrmTask(sellerB, { accountId: account, title: 'Spring visit', deadline: { kind: 'DATE', on: change.spring(-1) } })).task;
        const autumn = (await createCrmTask(sellerB, { accountId: account, title: 'Autumn visit', deadline: { kind: 'DATE', on: change.autumn(-1) } })).task;
        // The day before each change: winter time (UTC+2) in March, summer time (UTC+3) in October.
        expect((await remindersOf(spring.id))[0].fireAt.toISOString()).toBe(`${change.spring(-1)}T07:00:00.000Z`);
        expect((await remindersOf(autumn.id))[0].fireAt.toISOString()).toBe(`${change.autumn(-1)}T06:00:00.000Z`);

        // Moved onto the change day itself, the plan follows the wall clock, not a 24-hour shift.
        const springMoved = await rescheduleCrmTask(sellerB, spring.id, { expectedVersion: spring.version, deadline: { kind: 'DATE', on: change.spring(0) } });
        const autumnMoved = await rescheduleCrmTask(sellerB, autumn.id, { expectedVersion: autumn.version, deadline: { kind: 'DATE', on: change.autumn(0) } });
        const springRow = (await remindersOf(spring.id)).find((r) => r.dueVersion === springMoved.task.dueVersion)!;
        const autumnRow = (await remindersOf(autumn.id)).find((r) => r.dueVersion === autumnMoved.task.dueVersion)!;
        expect(springRow.fireAt.toISOString()).toBe(`${change.spring(0)}T06:00:00.000Z`);
        expect(autumnRow.fireAt.toISOString()).toBe(`${change.autumn(0)}T07:00:00.000Z`);
        expect(sofiaClock(springRow.fireAt)).toBe(`${change.spring(0)} 09:00`);
        expect(sofiaClock(autumnRow.fireAt)).toBe(`${change.autumn(0)} 09:00`);
        // Due at the last instant of the local day: 23:59:59.999 summer time, then winter time.
        const stored = await prisma.task.findMany({ where: { id: { in: [spring.id, autumn.id] } }, select: { id: true, dueAt: true } });
        const dueAt = new Map(stored.map((t) => [t.id, t.dueAt?.toISOString()]));
        expect(dueAt.get(spring.id)).toBe(`${change.spring(0)}T20:59:59.999Z`);
        expect(dueAt.get(autumn.id)).toBe(`${change.autumn(0)}T21:59:59.999Z`);

        // A timed deadline inside the skipped hour and inside the repeated hour: an hour before, in absolute time.
        const gap = (await createCrmTask(sellerB, { accountId: account, title: 'In the skipped hour', deadline: { kind: 'TIME', at: `${change.spring(0)}T01:30:00.000Z`, timeZone: SOFIA } })).task;
        const twice = (await createCrmTask(sellerB, { accountId: account, title: 'In the repeated hour', deadline: { kind: 'TIME', at: `${change.autumn(0)}T00:30:00.000Z`, timeZone: SOFIA } })).task;
        expect((await remindersOf(gap.id))[0].fireAt.toISOString()).toBe(`${change.spring(0)}T00:30:00.000Z`);
        expect((await remindersOf(twice.id))[0].fireAt.toISOString()).toBe(`${change.autumn(-1)}T23:30:00.000Z`);

        // The pass sends each at its own minute and not a minute before.
        const sentFor = async (now: string) => {
            await dispatchTaskReminders({ tenantId: ALONE, now: new Date(now) });
            return (await prisma.notification.findMany({ where: { tenantId: ALONE, userId: user.sellerB, dedupeKey: { contains: ':TASK_REMINDER:' } } }))
                .map((n) => (n.dedupeKey ?? '').split(':')[2])
                .filter((id) => [spring.id, autumn.id, gap.id, twice.id].includes(id))
                .sort();
        };
        expect(await sentFor(`${change.spring(0)}T00:29:30.000Z`)).toEqual([]);
        expect(await sentFor(`${change.spring(0)}T00:30:30.000Z`)).toEqual([gap.id]);
        expect(await sentFor(`${change.spring(0)}T05:59:30.000Z`)).toEqual([gap.id]);
        expect(await sentFor(`${change.spring(0)}T06:00:30.000Z`)).toEqual([gap.id, spring.id].sort());
        expect(await sentFor(`${change.autumn(-1)}T23:29:30.000Z`)).toEqual([gap.id, spring.id].sort());
        expect(await sentFor(`${change.autumn(-1)}T23:30:30.000Z`)).toEqual([gap.id, spring.id, twice.id].sort());
        expect(await sentFor(`${change.autumn(0)}T06:59:30.000Z`)).toEqual([gap.id, spring.id, twice.id].sort());
        expect(await sentFor(`${change.autumn(0)}T07:00:30.000Z`)).toEqual([autumn.id, gap.id, spring.id, twice.id].sort());
        await settle('sellerB', [spring.id, autumn.id, gap.id, twice.id]);
    });
});

describe('recovery, rehearsed in isolation', () => {
    afterEach(() => {
        mockBrake.active = true;
    });

    it('paused: nothing is sent and manual tasks stay usable; after the repair the rebuild re-plans from the current versions and nothing stale is sent', async () => {
        const sellerB = await ctxOf('sellerB');
        const manager = await ctxOf('manager');
        const account = (await createCrmAccount(sellerB, { name: 'Dunlin Packaging' })).id;
        mockBrake.active = false;

        // Every manual command works while the brake is on, and still writes its reminder.
        const due = dueIn(3 * HOUR);
        const plain = (await createCrmTask(sellerB, { accountId: account, title: 'Dunlin call', deadline: { kind: 'TIME', at: due } })).task;
        const done = (await createCrmTask(sellerB, { accountId: account, title: 'Dunlin quote', deadline: { kind: 'TIME', at: due } })).task;
        await completeCrmTask(sellerB, done.id, { expectedVersion: done.version });
        const later = (await createCrmTask(sellerB, { accountId: account, title: 'Dunlin visit', deadline: { kind: 'TIME', at: due } })).task;
        const laterMoved = await rescheduleCrmTask(sellerB, later.id, { expectedVersion: later.version, deadline: { kind: 'TIME', at: dueIn(5 * HOUR) } });
        const handed = (await createCrmTask(sellerB, { accountId: account, title: 'Dunlin contract', deadline: { kind: 'TIME', at: due } })).task;
        await reassignCrmTask(manager, handed.id, { expectedVersion: handed.version, assigneeUserId: user.manager });
        const lapsed = (await createCrmTask(sellerB, { accountId: account, title: 'Dunlin sample', deadline: { kind: 'TIME', at: dueIn(90 * MINUTE) } })).task;
        expect((await remindersOf(plain.id))[0]).toMatchObject({ status: 'PENDING', recipientUserId: user.sellerB });

        // First attempt, at the reminders' time: paused, nothing read, nothing sent.
        const at = new Date(due.getTime() - HOUR + 5 * MINUTE);
        const paused = await dispatchTaskReminders({ tenantId: ALONE, now: at });
        expect(paused).toMatchObject({ paused: true, sent: 0 });
        const all = [plain.id, done.id, later.id, handed.id, lapsed.id];
        expect(await prisma.notification.count({ where: { tenantId: ALONE, dedupeKey: { in: all.map((id) => taskReminderDedupeKey(ALONE, id, 1)) } } })).toBe(0);

        // The outage also lost a row and left one stale, as a failed repair might.
        await prisma.taskReminder.deleteMany({ where: { taskId: plain.id } });
        await prisma.taskReminder.updateMany({ where: { taskId: handed.id }, data: { recipientUserId: user.sellerB } });

        // The repair: the brake off, then the rebuild from the tasks as they now are.
        mockBrake.active = true;
        const rebuilt = await rebuildTaskReminders({ tenantId: ALONE });
        expect(rebuilt.failedWorkspaces).toBe(0);
        expect((await remindersOf(plain.id)).map((r) => [r.dueVersion, r.recipientUserId, r.status])).toEqual([[plain.dueVersion, user.sellerB, 'PENDING']]);
        expect((await remindersOf(handed.id))[0]).toMatchObject({ recipientUserId: user.manager, status: 'PENDING' });
        expect((await remindersOf(done.id)).map((r) => r.status)).toEqual(['CANCELLED']);
        expect((await remindersOf(later.id)).map((r) => [r.dueVersion, r.status])).toEqual([
            [later.dueVersion, 'CANCELLED'],
            [laterMoved.task.dueVersion, 'PENDING'],
        ]);

        // Recovery, at the same moment: the current ones, once each, to the current people.
        const recovered = await dispatchTaskReminders({ tenantId: ALONE, now: at });
        const retry = await dispatchTaskReminders({ tenantId: ALONE, now: new Date(at.getTime() + MINUTE) });
        expect(recovered.sent).toBe(2);
        expect(retry.sent).toBe(0);
        expect((await noticesOf(ALONE, plain.id)).map((n) => n.userId)).toEqual([user.sellerB]);
        expect((await noticesOf(ALONE, handed.id)).map((n) => n.userId)).toEqual([user.manager]);
        expect(await noticesOf(ALONE, done.id)).toEqual([]);
        expect(await noticesOf(ALONE, later.id)).toEqual([]);
        // A deadline that passed during the outage is declined, never sent late.
        expect(await noticesOf(ALONE, lapsed.id)).toEqual([]);
        expect((await remindersOf(lapsed.id))[0]).toMatchObject({ status: 'SKIPPED', outcome: 'DEADLINE_PASSED' });
        // The moved one, at its own time, of its own version.
        const laterRow = (await remindersOf(later.id)).find((r) => r.dueVersion === laterMoved.task.dueVersion)!;
        await dispatchTaskReminders({ tenantId: ALONE, now: new Date(laterRow.fireAt.getTime() + MINUTE) });
        expect((await noticesOf(ALONE, later.id)).map((n) => n.dedupeKey)).toEqual([taskReminderDedupeKey(ALONE, later.id, laterMoved.task.dueVersion)]);
        await settle('manager', all);
    });
});

describe('missing grants and stale permissions', () => {
    it('a seller demoted to a reader is refused the next command, and keeps seeing the task', async () => {
        const sellerE = await ctxOf('sellerE');
        const account = (await createCrmAccount(sellerE, { name: 'Shrike Tools' })).id;
        const { task } = await createCrmTask(sellerE, { accountId: account, title: 'Shrike follow-up', deadline: { kind: 'TIME', at: dueIn(DAY) } });
        await prisma.tenantMembership.updateMany({ where: { tenantId: ALONE, userId: user.sellerE }, data: { role: Role.READER } });
        const asReader = await ctxOf('sellerE');
        expect(asReader.appPermissions.crm.accounts_manage).toBe(false);
        await expect(completeCrmTask(asReader, task.id, { expectedVersion: task.version })).rejects.toMatchObject({ status: 403 });
        expect(await getCrmTask(asReader, task.id)).toMatchObject({ status: 'TO_DO', canWork: false, version: task.version });
        await settle('manager', [task.id]);
    });

    it('a workspace without CRM refuses every CRM task command, its search and its routes, and the reminder jobs write nothing there', async () => {
        const grcOwner = await ctxOf('ownerG');
        expect(await reasonOf(createCrmAccount(grcOwner, { name: 'Nowhere Ltd' }))).toBe(MODULE_NOT_GRANTED);
        expect(await reasonOf(listCrmTasks(grcOwner))).toBe(MODULE_NOT_GRANTED);
        expect(await reasonOf(getCrmTask(grcOwner, fixture.crmBoth))).toBe(MODULE_NOT_GRANTED);
        expect(await reasonOf(searchCrm(grcOwner, 'Cormorant'))).toBe(MODULE_NOT_GRANTED);
        const create = await call(crmTasksRoute.POST, 'POST', `/api/t/${GRC}/crm/tasks`, { tenantSlug: GRC }, { key: key.grc, body: { accountId: fixture.bothAccount, title: 'x' } });
        expect(create.status).toBe(404);
        const rebuilt = await rebuildTaskReminders({ tenantId: GRC });
        expect(rebuilt).toMatchObject({ workspaces: 1, pending: 0, cancelled: 0, failedWorkspaces: 0 });
        expect((await dispatchTaskReminders({ tenantId: GRC })).sent).toBe(0);
        expect(await prisma.taskReminder.count({ where: { tenantId: GRC } })).toBe(0);
    });

    it('CRM switched off where it was held: the CRM task leaves every list, its reminder is declined, and it returns with the grant', async () => {
        const reader = await ctxOf('reader');
        expect(ids(await listTasks(reader))).toContain(fixture.crmBoth);
        await prisma.tenantModuleOptOut.create({ data: { tenantId: BOTH, module: 'CRM' } });
        try {
            const off = await ctxOf('reader');
            expect(off.heldModules).toEqual([]);
            expect(ids(await listTasks(off))).toEqual([fixture.legacyBoth]);
            expect(ids(await listTasksTool.run(off, {}))).toEqual([fixture.legacyBoth]);
            expect(await legacyListIds(BOTH, key.bothAll)).toEqual([fixture.legacyBoth]);
            const own = await call(crmTaskRoute.GET, 'GET', `/api/t/${BOTH}/crm/tasks/${fixture.crmBoth}`, { tenantSlug: BOTH, taskId: fixture.crmBoth }, { key: key.bothAll });
            expect(own.status).toBe(404);
            const [row] = await remindersOf(fixture.crmBoth);
            await dispatchTaskReminders({ tenantId: BOTH, now: new Date(row.fireAt.getTime() + MINUTE) });
            expect(await noticesOf(BOTH, fixture.crmBoth)).toEqual([]);
            expect((await remindersOf(fixture.crmBoth))[0]).toMatchObject({ status: 'SKIPPED', outcome: 'MODULE_NOT_HELD' });
        } finally {
            await prisma.tenantModuleOptOut.deleteMany({ where: { tenantId: BOTH } });
        }
        expect(ids(await listTasks(await ctxOf('reader')))).toContain(fixture.crmBoth);
    });
});
