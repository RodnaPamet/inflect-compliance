/**
 * The PM Inbox (Islestone module A12f), against a real database, as
 * `app_user`: a row is the caller's own, of this module and this workspace,
 * and shown and counted only while they may still see its record; the three
 * views, one kind alone and the pages; read, unread, Done and back; and "mark
 * all read" leaving the other products' bells alone.
 *
 * Islestone's `tests/integration/inbox.test.ts`, same licensor; its owner
 * decision 134.
 */
import { PrismaClient, type Prisma, type Role } from '@prisma/client';
import { randomUUID } from 'crypto';

import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { DB_AVAILABLE } from './db-helper';
import { bellKeys } from '@/app-layer/domain/pm/bell-key';
import { countPmInboxUnread, listPmInbox, markPmInboxRead, updatePmInboxRow } from '@/app-layer/usecases/pm/inbox';
import { createProject, setProjectArchived } from '@/app-layer/usecases/pm/project';
import { createTeam } from '@/app-layer/usecases/pm/team';
import { createWorkItem, deleteWorkItem } from '@/app-layer/usecases/pm/work-item';
import { listWorkItemTypes } from '@/app-layer/usecases/pm/work-item-type';
import { INBOX_COUNT_CAP, type InboxPageData } from '@/lib/modules/pm/inbox';
import type { RequestContext } from '@/app-layer/types';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { hashForLookup } from '@/lib/security/encryption';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const SUITE = randomUUID().slice(0, 8);
const A = `pm-inbox-a-${SUITE}`;
const B = `pm-inbox-b-${SUITE}`;
const ORG = `pm-inbox-org-${SUITE}`;
const users: Record<string, string> = {};
let orgId = '';
const savedFlag = process.env.MODULE_PREVIEW_PM_TENANTS;

function as(key: string, pmRole = 'MEMBER', inflectRole: Role = 'EDITOR', tenantId = A) {
    const moduleRoles = { PM: pmRole };
    return makeRequestContext(inflectRole, {
        tenantId,
        tenantSlug: tenantId,
        userId: users[key],
        heldModules: ['PM'],
        moduleRoles,
        appPermissions: withModuleRoles(getPermissionsForRole(inflectRole), moduleRoles as never),
    });
}
const owner = () => as('owner', 'OWNER', 'OWNER');
const titles = (p: InboxPageData) => p.items.map((i) => i.title);

describeFn('the PM Inbox', () => {
    let projectId = '';
    let typeId = '';
    let teamId = '';
    let itemId = '';
    let minute = 0;

    beforeAll(async () => {
        process.env.MODULE_PREVIEW_PM_TENANTS = `${A},${B}`;
        orgId = (await prisma.organization.create({ data: { name: ORG, slug: ORG } })).id;
        for (const id of [A, B]) await prisma.tenant.create({ data: { id, name: id, slug: id, organizationId: orgId } });
        await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'PM' } });
        for (const [key, role, tenants] of [['owner', 'OWNER', [A]], ['ana', 'EDITOR', [A, B]], ['boris', 'EDITOR', [A]]] as const) {
            const email = `pm-inbox-${key}-${SUITE}@example.com`;
            users[key] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: key } })).id;
            for (const tenantId of tenants) await prisma.tenantMembership.create({ data: { tenantId, userId: users[key]!, role } });
        }
        teamId = (await createTeam(owner(), { name: 'Core' })).id;
        projectId = (await createProject(owner(), { teamId, name: 'Inbox', keyPrefix: 'INB' })).id;
        typeId = (await listWorkItemTypes(owner()))[0]!.id;
        itemId = (await createWorkItem(owner(), { projectId, typeId, title: 'Seen' })).id;
    });

    const clean = async () => {
        await prisma.notification.deleteMany({ where: { tenantId: { in: [A, B] } } });
        await prisma.notificationOutbox.deleteMany({ where: { tenantId: { in: [A, B] } } });
    };
    beforeEach(clean);

    afterAll(async () => {
        if (savedFlag === undefined) delete process.env.MODULE_PREVIEW_PM_TENANTS;
        else process.env.MODULE_PREVIEW_PM_TENANTS = savedFlag;
        const both = { in: [A, B] };
        await deleteAuditRowsForTenants(prisma, [A, B]);
        await prisma.tenant.updateMany({ where: { id: both }, data: { deletedAt: new Date() } });
        await clean();
        await prisma.tenantMembership.deleteMany({ where: { tenantId: both } });
        await prisma.tenant.deleteMany({ where: { id: both } });
        await deleteOrgAuditRowsForOrganizations(prisma, [orgId]);
        await prisma.organization.deleteMany({ where: { id: orgId } });
        await deleteAuditRowsForUsers(prisma, Object.values(users));
        await prisma.user.deleteMany({ where: { id: { in: Object.values(users) } } });
        await prisma.$disconnect();
    });

    /** One bell as the module's writer leaves it, each a minute after the last. */
    const ring = (title: string, over: Partial<Prisma.NotificationUncheckedCreateInput> = {}, about = itemId) =>
        prisma.notification.create({
            data: {
                tenantId: A,
                userId: users.ana!,
                type: 'PM_WORK_ITEM_ASSIGNED',
                title,
                message: 'm',
                linkUrl: null,
                sourceModule: 'PM',
                dedupeKey: bellKeys.named(A, 'PM_WORK_ITEM_ASSIGNED', about, users.ana!, `${title}-${randomUUID()}`),
                createdAt: new Date(Date.UTC(2027, 0, 4, 9, minute++)),
                ...over,
            },
        });

    it("lists the caller's own rows of this module and workspace, newest first, with the count", async () => {
        await ring('first');
        await ring('second');
        await ring("boris's", { userId: users.boris! });
        await ring("another product's", { sourceModule: null, type: 'TASK_ASSIGNED', dedupeKey: null });
        await ring("another workspace's", { tenantId: B });
        const page = await listPmInbox(as('ana'), { view: 'unread' });
        expect(titles(page)).toEqual(['second', 'first']);
        expect(page.unreadCount).toBe(2);
        expect(page.pageInfo).toEqual({ hasNextPage: false });
        expect(page.items[0]).not.toHaveProperty('dedupeKey');
        expect(await countPmInboxUnread(as('ana'))).toEqual({ count: 2 });
        expect(await countPmInboxUnread(as('boris'))).toEqual({ count: 1 });
    });

    it('leaves out, and does not count, a row whose record the caller may no longer see', async () => {
        const gone = (await createWorkItem(owner(), { projectId, typeId, title: 'Deleted' })).id;
        const shelved = (await createProject(owner(), { teamId, name: 'Shelved', keyPrefix: 'SHE' })).id;
        const old = (await createWorkItem(owner(), { projectId: shelved, typeId, title: 'Old' })).id;
        await clean();
        await ring('of a deleted item', {}, gone);
        await ring('of an archived project', {}, old);
        await ring('names no record', { dedupeKey: null });
        const requestKey = bellKeys.intakeReceived(A, 'request-1', users.ana!);
        await ring('a request', { type: 'PM_INTAKE_REQUEST_RECEIVED', dedupeKey: requestKey });
        expect((await listPmInbox(as('ana'), { view: 'unread' })).unreadCount).toBe(3);
        await deleteWorkItem(owner(), gone);
        await setProjectArchived(owner(), shelved, true);
        const page = await listPmInbox(as('ana'), { view: 'unread' });
        // An archived project's items stay readable, so their bells do.
        expect(titles(page)).toEqual(['a request', 'of an archived project']);
        expect(page.unreadCount).toBe(2);

        const ctx = as('ana');
        const without = (domain: 'pm_intake' | 'pm_work_items') => ({ ...ctx, appPermissions: { ...ctx.appPermissions, [domain]: { ...(ctx.appPermissions as never as Record<string, object>)[domain], view: false } } }) as typeof ctx;
        expect(titles(await listPmInbox(without('pm_intake'), { view: 'unread' }))).toEqual(['of an archived project']);
        expect(titles(await listPmInbox(without('pm_work_items'), { view: 'unread' }))).toEqual(['a request']);
        expect(await countPmInboxUnread(without('pm_work_items'))).toEqual({ count: 1 });
    });

    it('pages by cursor, one kind alone, and goes on past a page with nothing to show', async () => {
        const mention = await ring('a mention', { type: 'PM_WORK_ITEM_MENTIONED', dedupeKey: bellKeys.mentioned(A, itemId, 'description', users.ana!, 'd') });
        for (const n of [1, 2, 3]) await ring(`row ${n}`);
        const one = await listPmInbox(as('ana'), { view: 'all', limit: 3 });
        expect(titles(one)).toEqual(['row 3', 'row 2', 'row 1']);
        expect(one.pageInfo.hasNextPage).toBe(true);
        const two = await listPmInbox(as('ana'), { view: 'all', limit: 3, cursor: one.pageInfo.nextCursor });
        expect(two.items.map((i) => i.id)).toEqual([mention.id]);
        expect(two.pageInfo).toEqual({ hasNextPage: false });
        expect(titles(await listPmInbox(as('ana'), { view: 'all', type: 'PM_WORK_ITEM_MENTIONED' }))).toEqual(['a mention']);

        for (const n of [1, 2, 3, 4]) await ring(`hidden ${n}`, {}, 'no-such-item');
        const past = await listPmInbox(as('ana'), { view: 'all', limit: 2 });
        expect(titles(past)).toEqual(['row 3', 'row 2']);
        expect(past.pageInfo.hasNextPage).toBe(true);
        await expect(listPmInbox(as('ana'), { view: 'all', cursor: 'not a cursor' })).rejects.toMatchObject({ status: 400 });
    });

    it('marks read and unread, Done and back; Done reads the row and keeps when it was first read', async () => {
        const row = await ring('to do');
        const stored = () => prisma.notification.findUniqueOrThrow({ where: { id: row.id } });
        const inView = async (view: 'unread' | 'all' | 'done') => titles(await listPmInbox(as('ana'), { view }));

        expect(await updatePmInboxRow(as('ana'), row.id, { read: true })).toEqual({ updated: 1 });
        const readAt = (await stored()).readAt;
        expect(readAt).not.toBeNull();
        expect([await inView('unread'), await inView('all'), await inView('done')]).toEqual([[], ['to do'], []]);

        await updatePmInboxRow(as('ana'), row.id, { done: true });
        expect(await stored()).toMatchObject({ read: true, readAt, archivedAt: expect.any(Date) });
        expect([await inView('unread'), await inView('all'), await inView('done')]).toEqual([[], [], ['to do']]);

        await updatePmInboxRow(as('ana'), row.id, { done: false });
        expect(await inView('all')).toEqual(['to do']);
        await updatePmInboxRow(as('ana'), row.id, { read: false });
        expect(await stored()).toMatchObject({ read: false, readAt: null, archivedAt: null });

        const fresh = await ring('straight to Done');
        await updatePmInboxRow(as('ana'), fresh.id, { done: true });
        expect(await prisma.notification.findUniqueOrThrow({ where: { id: fresh.id } })).toMatchObject({ read: true, readAt: expect.any(Date) });
    });

    it("changes nothing of another person's, another product's or another workspace's", async () => {
        const boriss = await ring("boris's", { userId: users.boris! });
        const platforms = await ring("another product's", { sourceModule: null, type: 'TASK_ASSIGNED', dedupeKey: null });
        const elsewhere = await ring("another workspace's", { tenantId: B });
        const mine = await ring('mine');
        for (const r of [boriss, platforms, elsewhere]) expect(await updatePmInboxRow(as('ana'), r.id, { done: true })).toEqual({ updated: 0 });
        expect(await markPmInboxRead(as('ana'))).toEqual({ updated: 1 });
        const read = await prisma.notification.findMany({ where: { tenantId: { in: [A, B] }, read: true }, select: { id: true } });
        expect(read).toEqual([{ id: mine.id }]);
        expect(await prisma.notification.count({ where: { archivedAt: { not: null }, tenantId: { in: [A, B] } } })).toBe(0);
    });

    it('counts at most the cap', async () => {
        await prisma.notification.createMany({
            data: Array.from({ length: INBOX_COUNT_CAP + 5 }, (_, n) => ({
                tenantId: A, userId: users.ana!, type: 'PM_WORK_ITEM_ASSIGNED' as const, title: `n${n}`, message: 'm', sourceModule: 'PM' as const, dedupeKey: bellKeys.named(A, 'PM_WORK_ITEM_ASSIGNED', itemId, users.ana!, `cap-${n}`),
            })),
        });
        expect(await countPmInboxUnread(as('ana'))).toEqual({ count: INBOX_COUNT_CAP });
    });

    it("is the signed-in person's: an API key and an agent neither read nor mark it", async () => {
        for (const caller of [{ ...as('ana'), apiKeyId: 'key-1' }, { ...as('ana'), agentId: 'agent-1' }] as RequestContext[]) {
            const refused = { status: 403, details: expect.objectContaining({ reason: 'NOT_A_PERSON' }) };
            await expect(listPmInbox(caller, { view: 'all' })).rejects.toMatchObject(refused);
            await expect(countPmInboxUnread(caller)).rejects.toMatchObject(refused);
            await expect(updatePmInboxRow(caller, 'any', { read: true })).rejects.toMatchObject(refused);
            await expect(markPmInboxRead(caller)).rejects.toMatchObject(refused);
        }
    });

    it('is a 404 where the workspace does not hold the module, and refuses a person with no role in it', async () => {
        await prisma.tenantModuleOptOut.create({ data: { tenantId: A, module: 'PM' } });
        await expect(listPmInbox(as('ana'), { view: 'all' })).rejects.toMatchObject({ status: 404 });
        await prisma.tenantModuleOptOut.deleteMany({ where: { tenantId: A } });
        for (const call of [() => listPmInbox(as('ana', 'GUEST'), { view: 'all' }), () => countPmInboxUnread(as('ana', 'GUEST')), () => updatePmInboxRow(as('ana', 'GUEST'), 'x', { read: true }), () => markPmInboxRead(as('ana', 'GUEST'))]) {
            await expect(call()).rejects.toMatchObject({ status: 403 });
        }
    });
});
