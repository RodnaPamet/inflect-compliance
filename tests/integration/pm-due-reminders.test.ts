/**
 * The PM module's due reminders (Islestone module A12c), against a real
 * database, as `app_user`: the morning's run over one workspace
 * (`pm-work-item-due`) and the reminder a change rings at once (`ringDue`).
 *
 *   - seven days, tomorrow and today before the due date, no day between;
 *     "today" is the date in `NOTIFICATIONS_TZ`, not in UTC;
 *   - the assignee, and the person the item waits on in their own words, one
 *     reminder when they are the same person, an unassigned item's too;
 *   - open items of live, unarchived projects only; a deactivated member and
 *     one with no role in the module are never reminded;
 *   - pages: every item once, whatever the page size; a second run, and a
 *     change on the same day, write nothing new;
 *   - a create, a new due date (single, bulk and on the timeline), an
 *     assignment and a new waited-on person ring at once, the person who did it included;
 *   - one switch mutes all six sentences.
 *
 * Islestone's `tests/integration/work-item-notifications.test.ts` (its due
 * reminders) and its job's cases, same licensor.
 */
import { PrismaClient, type Role } from '@prisma/client';
import { randomUUID } from 'crypto';

// Skipped validation leaves the zone unset, so the suite names one: Sofia is ahead of UTC all year.
jest.mock('@/env', () => {
    const actual = jest.requireActual('@/env');
    return { ...actual, env: new Proxy(actual.env, { get: (target, key) => (key === 'NOTIFICATIONS_TZ' ? 'Europe/Sofia' : Reflect.get(target, key)) }) };
});

import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers, deleteOrgAuditRowsForOrganizations } from '../helpers/audit-cleanup';
import { DB_AVAILABLE } from './db-helper';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { hashForLookup } from '@/lib/security/encryption';
import { runPmWorkItemDue } from '@/lib/modules/pm/jobs';
import { buildTenantSystemJobContext } from '@/app-layer/context-system';
import { addDays, dayKey } from '@/app-layer/domain/pm/cycle';
import { dueToday } from '@/app-layer/usecases/pm/bells';
import { createProject, setProjectArchived } from '@/app-layer/usecases/pm/project';
import { createTeam } from '@/app-layer/usecases/pm/team';
import { assignWorkItem, createWorkItem, deleteWorkItem, setWorkItemState, setWorkItemWaitingOn, updateWorkItem } from '@/app-layer/usecases/pm/work-item';
import { bulkSetWorkItemDueDate } from '@/app-layer/usecases/pm/work-item-bulk';
import { rescheduleWorkItems } from '@/app-layer/usecases/pm/work-item-reschedule';
import { remindWorkspaceDueItems } from '@/app-layer/usecases/pm/work-item-due';
import { addWorkItemRelation } from '@/app-layer/usecases/pm/work-item-relations';
import { listWorkItemTypes } from '@/app-layer/usecases/pm/work-item-type';
import { listWorkflowStates } from '@/app-layer/usecases/pm/workflow-state';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(120_000);

const SUITE = randomUUID().slice(0, 8);
const A = `pm-due-a-${SUITE}`;
const ORG = `pm-due-org-${SUITE}`;
const users: Record<string, string> = {};
const memberships: Record<string, string> = {};
let orgId = '';
const savedFlag = process.env.MODULE_PREVIEW_PM_TENANTS;

/** A morning far from the real day, so making an item rings nothing at once. */
const MORNING = new Date('2031-03-10T08:00:00Z');
const on = (days: number) => dayKey(addDays(new Date('2031-03-10T00:00:00Z'), days));

function as(key: string, pmRole = 'MEMBER', inflectRole: Role = 'EDITOR') {
    const moduleRoles = { PM: pmRole };
    return makeRequestContext(inflectRole, {
        tenantId: A,
        tenantSlug: A,
        userId: users[key],
        heldModules: ['PM'],
        moduleRoles,
        appPermissions: withModuleRoles(getPermissionsForRole(inflectRole), moduleRoles as never),
    });
}
const owner = () => as('owner', 'OWNER', 'OWNER');
const system = () => buildTenantSystemJobContext({ tenantId: A, job: 'pm-work-item-due' });

describeFn('the PM due reminders', () => {
    let teamId = '';
    let projectId = '';
    let typeId = '';

    beforeAll(async () => {
        process.env.MODULE_PREVIEW_PM_TENANTS = A;
        orgId = (await prisma.organization.create({ data: { name: ORG, slug: ORG } })).id;
        await prisma.tenant.create({ data: { id: A, name: A, slug: A, organizationId: orgId } });
        await prisma.organizationModuleGrant.create({ data: { organizationId: orgId, module: 'PM' } });
        for (const [key, role] of [['owner', 'OWNER'], ['ana', 'EDITOR'], ['boris', 'EDITOR'], ['paused', 'EDITOR']] as Array<[string, Role]>) {
            const email = `pm-due-${key}-${SUITE}@example.com`;
            users[key] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email) } })).id;
            memberships[key] = (await prisma.tenantMembership.create({ data: { tenantId: A, userId: users[key]!, role } })).id;
        }
        teamId = (await createTeam(owner(), { name: 'Core' })).id;
        projectId = (await createProject(owner(), { teamId, name: 'Due', keyPrefix: 'DUE' })).id;
        typeId = (await listWorkItemTypes(owner()))[0]!.id;
    });

    afterEach(async () => {
        await prisma.workItem.updateMany({ where: { tenantId: A }, data: { dueDate: null } });
        await prisma.notification.deleteMany({ where: { tenantId: A } });
        await prisma.tenantNotificationSettings.deleteMany({ where: { tenantId: A } });
    });

    afterAll(async () => {
        if (savedFlag === undefined) delete process.env.MODULE_PREVIEW_PM_TENANTS;
        else process.env.MODULE_PREVIEW_PM_TENANTS = savedFlag;
        await deleteAuditRowsForTenants(prisma, [A]);
        await prisma.tenant.updateMany({ where: { id: A }, data: { deletedAt: new Date() } });
        await prisma.workItem.updateMany({ where: { tenantId: A }, data: { assigneeId: null, waitingOnUserId: null } });
        await prisma.notification.deleteMany({ where: { tenantId: A } });
        await prisma.notificationOutbox.deleteMany({ where: { tenantId: A } });
        await prisma.tenantMembership.deleteMany({ where: { tenantId: A } });
        await prisma.tenant.deleteMany({ where: { id: A } });
        await deleteOrgAuditRowsForOrganizations(prisma, [orgId]);
        await prisma.organization.deleteMany({ where: { id: orgId } });
        await deleteAuditRowsForUsers(prisma, Object.values(users));
        await prisma.user.deleteMany({ where: { id: { in: Object.values(users) } } });
        await prisma.$disconnect();
    });

    const newItem = (title: string, extra: Record<string, unknown> = {}, ctx = owner()) => createWorkItem(ctx, { projectId, typeId, title, ...extra });
    /** Every due reminder, as `who: title | message`, in a stable order. */
    const reminded = async () => {
        const name = new Map(Object.entries(users).map(([k, id]) => [id, k]));
        const rows = await prisma.notification.findMany({ where: { tenantId: A, type: 'PM_WORK_ITEM_DUE' }, select: { userId: true, title: true, message: true } });
        return rows.map((r) => `${name.get(r.userId)}: ${r.title} | ${r.message}`).sort();
    };
    const clear = () => prisma.notification.deleteMany({ where: { tenantId: A } });

    describe('the morning’s run', () => {
        it('reminds seven days, one day and no day before, and on no day between', async () => {
            const keys: Record<number, string> = {};
            for (const days of [-1, 0, 1, 2, 6, 7, 8]) keys[days] = (await newItem(`In ${days}`, { assigneeId: users.ana, dueDate: on(days) })).key;
            await clear();
            expect(await remindWorkspaceDueItems(await system(), MORNING)).toEqual({ items: 3, reminders: 3 });
            expect(await reminded()).toEqual([
                `ana: Work item due in one week | ${keys[7]} "In 7" is due in one week.`,
                `ana: Work item due today | ${keys[0]} "In 0" is due today.`,
                `ana: Work item due tomorrow | ${keys[1]} "In 1" is due tomorrow.`,
            ]);
            const row = await prisma.notification.findFirst({ where: { tenantId: A, title: 'Work item due today' } });
            expect(row).toMatchObject({ sourceModule: 'PM', linkUrl: `/t/${A}/pm/work-items/${keys[0]}`, read: false });
            // The same morning again writes nothing; the next one is another window.
            expect((await remindWorkspaceDueItems(await system(), MORNING)).reminders).toBe(0);
            expect(await remindWorkspaceDueItems(await system(), new Date(MORNING.getTime() + 86_400_000))).toEqual({ items: 3, reminders: 3 });
        });

        it('reminds the person it waits on in their own words, once when they are the assignee too, on an unassigned item too', async () => {
            const both = await newItem('Two people', { assigneeId: users.ana, waitingOnUserId: users.boris, dueDate: on(1) });
            const same = await newItem('One person', { assigneeId: users.ana, waitingOnUserId: users.ana, dueDate: on(0) });
            const nobody = await newItem('Unassigned', { waitingOnUserId: users.boris, dueDate: on(7) });
            await newItem('No one at all', { dueDate: on(7) });
            await clear();
            expect(await remindWorkspaceDueItems(await system(), MORNING)).toEqual({ items: 3, reminders: 4 });
            expect(await reminded()).toEqual([
                `ana: Work item due today | ${same.key} "One person" is due today.`,
                `ana: Work item due tomorrow | ${both.key} "Two people" is due tomorrow.`,
                `boris: Waiting on you: due in one week | ${nobody.key} "Unassigned" is waiting on you and is due in one week.`,
                `boris: Waiting on you: due tomorrow | ${both.key} "Two people" is waiting on you and is due tomorrow.`,
            ]);
        });

        it('skips closed and deleted items, archived projects and people who are gone', async () => {
            const states = await listWorkflowStates(owner(), teamId);
            const done = await newItem('Done', { assigneeId: users.ana, dueDate: on(0) });
            await setWorkItemState(owner(), done.id, { stateId: states.find((s) => s.category === 'DONE')!.id });
            await deleteWorkItem(owner(), (await newItem('Deleted', { assigneeId: users.ana, dueDate: on(0) })).id);
            const shelved = (await createProject(owner(), { teamId, name: 'Shelved', keyPrefix: 'SHE' })).id;
            await newItem('Shelved', { projectId: shelved, assigneeId: users.ana, dueDate: on(0) });
            await setProjectArchived(owner(), shelved, true);
            const gone = await newItem('Paused', { assigneeId: users.paused, waitingOnUserId: users.boris, dueDate: on(0) });
            await prisma.tenantMembership.update({ where: { id: memberships.paused }, data: { status: 'DEACTIVATED' } });
            await clear();
            try {
                expect(await remindWorkspaceDueItems(await system(), MORNING)).toEqual({ items: 1, reminders: 1 });
                expect(await reminded()).toEqual([`boris: Waiting on you: due today | ${gone.key} "Paused" is waiting on you and is due today.`]);
            } finally {
                await prisma.tenantMembership.update({ where: { id: memberships.paused }, data: { status: 'ACTIVE' } });
            }
        });

        it('reads every item once across its pages, dates and ids in order', async () => {
            for (let i = 0; i < 5; i++) await newItem(`Page ${i}`, { assigneeId: users.ana, dueDate: on([7, 0, 1, 0, 7][i]!) });
            await clear();
            expect(await remindWorkspaceDueItems(await system(), MORNING, 2)).toEqual({ items: 5, reminders: 5 });
            expect(await reminded()).toHaveLength(5);
        });

        it('counts the days in the notifications zone: past midnight in Sofia is the next day, whatever UTC says', async () => {
            const item = await newItem('Early', { assigneeId: users.ana, dueDate: on(1) });
            await clear();
            // 23:30 in UTC on the 10th, 01:30 in Sofia on the 11th.
            expect(await remindWorkspaceDueItems(await system(), new Date('2031-03-10T23:30:00Z'))).toEqual({ items: 1, reminders: 1 });
            expect(await reminded()).toEqual([`ana: Work item due today | ${item.key} "Early" is due today.`]);
        });

        it('one switch mutes every sentence of it', async () => {
            await newItem('Quiet', { assigneeId: users.ana, waitingOnUserId: users.boris, dueDate: on(0) });
            await clear();
            await prisma.tenantNotificationSettings.create({ data: { tenantId: A, defaultFromName: 'x', defaultFromEmail: 'x@example.com', mutedInAppTypes: ['PM_WORK_ITEM_DUE'] } });
            expect(await remindWorkspaceDueItems(await system(), MORNING)).toEqual({ items: 1, reminders: 0 });
            expect(await reminded()).toEqual([]);
        });

        it('runs as the module’s job, for the real day', async () => {
            await newItem('Real', { assigneeId: users.ana, dueDate: dayKey(dueToday()) });
            await clear();
            expect(await runPmWorkItemDue({ tenantId: A })).toEqual({ items: 1, reminders: 1, reviewers: 0, reviewReminders: 0 });
        });
    });

    describe('a change that lands on a window', () => {
        const inDays = (days: number) => dayKey(addDays(dueToday(), days));

        it('a create reminds both people at once, the one who made it included, and the run adds nothing', async () => {
            const item = await newItem('Made today', { assigneeId: users.ana, waitingOnUserId: users.boris, dueDate: inDays(1) }, as('ana'));
            const both = [
                `ana: Work item due tomorrow | ${item.key} "Made today" is due tomorrow.`,
                `boris: Waiting on you: due tomorrow | ${item.key} "Made today" is waiting on you and is due tomorrow.`,
            ];
            expect(await reminded()).toEqual(both);
            expect((await runPmWorkItemDue({ tenantId: A })).reminders).toBe(0);
            expect(await reminded()).toEqual(both);
            // Off every window: nothing.
            await clear();
            await newItem('Later', { assigneeId: users.ana, dueDate: inDays(3) });
            expect(await reminded()).toEqual([]);
        });

        it('a new due date rings, single and bulk; the same date saved again and another edit do not', async () => {
            const item = await newItem('Dated', { assigneeId: users.ana, dueDate: inDays(3) });
            const other = await newItem('Dated too', { assigneeId: users.boris });
            await clear();
            await updateWorkItem(owner(), item.id, { dueDate: inDays(7) });
            await bulkSetWorkItemDueDate(owner(), { workItemIds: [other.id], dueDate: inDays(0) });
            const rang = [`ana: Work item due in one week | ${item.key} "Dated" is due in one week.`, `boris: Work item due today | ${other.key} "Dated too" is due today.`];
            expect(await reminded()).toEqual(rang);
            await clear();
            await updateWorkItem(owner(), item.id, { priority: 'HIGH', dueDate: inDays(7) });
            await bulkSetWorkItemDueDate(owner(), { workItemIds: [other.id], dueDate: inDays(0) });
            expect(await reminded()).toEqual([]);
        });

        it('the timeline’s change of dates rings for each item whose due date moves, the pushed ones included', async () => {
            const dragged = await newItem('Dragged', { assigneeId: users.ana, dueDate: inDays(3) });
            const pushed = await newItem('Pushed', { assigneeId: users.boris, startDate: inDays(4), dueDate: inDays(5) });
            const starts = await newItem('Starts later', { assigneeId: users.boris, startDate: inDays(3), dueDate: inDays(7) });
            for (const item of [pushed, starts]) await addWorkItemRelation(owner(), dragged.id, { type: 'BLOCKS', toId: item.id });
            await clear();
            const at = async (id: string) => (await prisma.workItem.findUniqueOrThrow({ where: { id }, select: { version: true } })).version;
            await rescheduleWorkItems(owner(), {
                dragged: { id: dragged.id, version: await at(dragged.id), startDate: null, dueDate: inDays(7) },
                pushed: [
                    { id: pushed.id, version: await at(pushed.id), startDate: inDays(6), dueDate: inDays(7) },
                    { id: starts.id, version: await at(starts.id), startDate: inDays(5), dueDate: inDays(7) },
                ],
            });
            expect(await reminded()).toEqual([
                `ana: Work item due in one week | ${dragged.key} "Dragged" is due in one week.`,
                `boris: Work item due in one week | ${pushed.key} "Pushed" is due in one week.`,
            ]);
        });

        it('an assignment and a new waited-on person ring; clearing either does not', async () => {
            const item = await newItem('Handed over', { dueDate: inDays(1) });
            expect(await reminded()).toEqual([]);
            await assignWorkItem(as('ana'), item.id, { assigneeId: users.ana! });
            expect(await reminded()).toEqual([`ana: Work item due tomorrow | ${item.key} "Handed over" is due tomorrow.`]);
            await setWorkItemWaitingOn(owner(), item.id, { userId: users.boris! });
            expect(await reminded()).toHaveLength(2);
            await clear();
            await setWorkItemWaitingOn(owner(), item.id, { userId: null });
            await assignWorkItem(owner(), item.id, { assigneeId: null });
            expect(await reminded()).toEqual([]);
        });
    });
});
