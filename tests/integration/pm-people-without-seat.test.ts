/**
 * Somebody without a seat, where Islestone is bought by the seat (Islestone module 8.1d),
 * on real rows with row-level security live, the module put on sale for the test:
 *
 *   - they are offered nowhere and refused as a new name; a guest, who needs no seat, and
 *     whoever holds one are named as before;
 *   - they are told nothing: no bell, no reminder, no digest;
 *   - what names them already keeps them: their open work shows on the Workload page with
 *     no capacity, a private project says they have no seat, a guest still reads their name;
 *   - a seat given, taken back, or pushed out by a lower number answers at once, and as the
 *     module gate answers: the same people, in the same order;
 *   - nobody is singled out while Islestone is not sold by the seat, where the plan counts
 *     no seats, and where the plan has lapsed;
 *   - the database's own answer: one workspace is told of itself alone, a seat whose holder
 *     left takes no place, and the workspace's role reads it without the memberships of the
 *     organization's other workspaces.
 */
import type { PrismaClient } from '@prisma/client';

import { PmMemberRepository } from '@/app-layer/repositories/pm/PmMemberRepository';
import { saveGuestSettings } from '@/app-layer/usecases/pm/guest-settings';
import { mailWorkspaceDigests } from '@/app-layer/usecases/pm/notification-digest';
import { getProjectAccess, makeProjectPrivate } from '@/app-layer/usecases/pm/project-access';
import { addComment } from '@/app-layer/usecases/pm/work-item-collab';
import { remindWorkspaceDueItems } from '@/app-layer/usecases/pm/work-item-due';
import { listPmMembers } from '@/app-layer/usecases/pm/work-item-views';
import { updateTeam } from '@/app-layer/usecases/pm/team';
import { assignWorkItem, createWorkItem, setWorkItemWaitingOn, updateWorkItem } from '@/app-layer/usecases/pm/work-item';
import { getWorkload, getWorkloadCell } from '@/app-layer/usecases/pm/workload';
import { runInTenantContext } from '@/lib/db-context';
import { runInPmReadContext } from '@/lib/pm/db-context';
import { peopleWithoutSeatInTx, readModuleAccess } from '@/lib/server/module-grants.server';

import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { prismaTestClient } from '../helpers/db';
import { withModuleOnSale } from '../helpers/module-on-sale';
import { PmAnalyticsWorld } from '../helpers/pm-analytics-world';
import { DB_AVAILABLE } from './db-helper';

jest.mock('@/lib/billing/billing-mode', () => ({ getBillingMode: () => 'SAAS' }));

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);

const DAY = 86_400_000;
const dayFromNow = (n: number) => new Date(Date.now() + n * DAY).toISOString().slice(0, 10);

describeFn('somebody without a seat', () => {
    const w = new PmAnalyticsWorld(prisma, 'pm-seat');
    const other = new PmAnalyticsWorld(prismaTestClient(), 'pm-seatb');
    const saved = process.env.PM_PROJECT_GUESTS;
    let organizationId = '';
    let planId = '';
    /** An item assigned to Late from before the module was sold. */
    let theirs = '';
    const owner = () => w.as('owner');
    const id = (key: string) => w.users[key]!;
    const onSale = <T>(act: () => Promise<T>) => withModuleOnSale('PM', act);
    const plan = (data: { seats?: number | null; status?: 'ACTIVE' | 'PAST_DUE'; graceEndsAt?: Date | null }) => prisma.organizationModuleSubscription.update({ where: { id: planId }, data: { ...data, version: { increment: 1 }, lastEventAt: new Date() } });
    let claimed = 0;
    /** Give `key` a seat, each a minute after the one before. */
    const seat = (key: string, org = organizationId, userId = id(key)) =>
        prisma.organizationModuleSeat.create({ data: { organizationId: org, module: 'PM', state: 'CLAIMED', userId, claimedAt: new Date(Date.now() - DAY + ++claimed * 60_000) } });
    const giveBack = (key: string) => prisma.organizationModuleSeat.updateMany({ where: { organizationId, userId: id(key), state: 'CLAIMED' }, data: { state: 'RELEASED', releasedAt: new Date(), releaseCode: 'RELEASED_BY_ADMIN' } });
    const offered = async (projectId = w.projectId) => (await listPmMembers(owner(), { projectId: [projectId] })).map((m) => m.id);
    /** Those of `keys` the module is closed to, as the module's own transaction and as the module gate answer it: they must agree. */
    async function closedTo(...keys: string[]): Promise<string[]> {
        const people = keys.map(id);
        const inTx = await runInPmReadContext(owner(), (db) => peopleWithoutSeatInTx(db, w.tenantId, 'PM', people));
        const atGate = new Set<string>();
        for (const key of keys) { // guardrail-allow: n+1 — the gate is asked of one person at a time.
            const { unseated } = await readModuleAccess({ id: w.tenantId, slug: w.tenantId, organizationId }, { userId: id(key) });
            if (unseated?.includes('PM')) atGate.add(id(key));
        }
        expect([...inTx].sort()).toEqual([...atGate].sort());
        return keys.filter((key) => inTx.has(id(key)));
    }

    beforeAll(async () => {
        await other.open();
        await w.open();
        process.env.MODULE_PREVIEW_PM_TENANTS = `${w.tenantId},${other.tenantId}`;
        ({ organizationId } = (await prisma.tenant.findUniqueOrThrow({ where: { id: w.tenantId }, select: { organizationId: true } })) as { organizationId: string });
        await w.addMember('late', 'EDITOR', 'Late');
        process.env.PM_PROJECT_GUESTS = '1';
        await saveGuestSettings(owner(), { guestsOn: true, levels: ['COMMENT'] }, 0);
        await prisma.projectMember.create({ data: { tenantId: w.tenantId, projectId: w.projectId, userId: id('guest'), addedById: id('owner'), guestLevel: 'COMMENT' } });
        await updateTeam(owner(), w.teamId, { estimateUnit: 'HOURS' });
        theirs = (await createWorkItem(owner(), { projectId: w.projectId, typeId: w.typeId, title: 'Assigned before', assigneeId: id('late'), dueDate: dayFromNow(1), estimateMinutes: 120 })).id;
        planId = (await prisma.organizationModuleSubscription.create({ data: { organizationId, offer: 'PM', provider: 'OPERATOR', status: 'ACTIVE', seats: 3, lastEventAt: new Date(Date.now() - DAY) } })).id;
        for (const key of ['owner', 'admin', 'member']) await seat(key);
    });

    beforeEach(async () => {
        await plan({ seats: 3, status: 'ACTIVE', graceEndsAt: null });
        await prisma.notification.deleteMany({ where: { tenantId: w.tenantId } });
        await prisma.notificationOutbox.deleteMany({ where: { tenantId: w.tenantId } });
    });

    afterAll(async () => {
        if (saved === undefined) delete process.env.PM_PROJECT_GUESTS;
        else process.env.PM_PROJECT_GUESTS = saved;
        await prisma.organizationModuleSeat.deleteMany({ where: { userId: { in: [...Object.values(w.users), ...Object.values(other.users)] } } });
        await prisma.organizationModuleSubscription.deleteMany({ where: { organizationId } });
        await w.close();
        await other.close();
    });

    it('is offered nowhere and refused as a new name; whoever has a seat, and a guest, are not', async () => {
        expect((await offered()).sort()).toEqual(['owner', 'admin', 'member', 'viewer', 'guest', 'late'].map(id).sort());
        await onSale(async () => {
            expect((await offered()).sort()).toEqual(['owner', 'admin', 'member', 'guest'].map(id).sort());
            const item = { projectId: w.projectId, typeId: w.typeId, title: 'New' };
            const refused = { status: 400, details: { reason: 'NOT_A_MEMBER' } };
            await expect(createWorkItem(owner(), { ...item, assigneeId: id('late') })).rejects.toMatchObject(refused);
            const { id: made } = await createWorkItem(owner(), { ...item, assigneeId: id('member') });
            await expect(assignWorkItem(owner(), made, { assigneeId: id('late') })).rejects.toMatchObject(refused);
            await expect(setWorkItemWaitingOn(owner(), made, { userId: id('late') })).rejects.toMatchObject(refused);
            await assignWorkItem(owner(), made, { assigneeId: id('guest') });

            // What names them already stays, and can be changed in everything else.
            await updateWorkItem(owner(), theirs, { priority: 'HIGH' });
            expect(await prisma.workItem.findUniqueOrThrow({ where: { id: theirs }, select: { assigneeId: true, priority: true } })).toEqual({ assigneeId: id('late'), priority: 'HIGH' });
        });
    });

    it('hears nothing: no bell, no reminder and no digest, until they have a seat', async () => {
        const told = async () => new Set((await prisma.notification.findMany({ where: { tenantId: w.tenantId }, select: { userId: true } })).map((n) => n.userId));
        const mailed = async () => (await prisma.notificationOutbox.findMany({ where: { tenantId: w.tenantId }, select: { toEmail: true } })).map((m) => m.toEmail);
        const { email } = await prisma.user.findUniqueOrThrow({ where: { id: id('late') }, select: { email: true } });
        const happens = async () => {
            await addComment(owner(), theirs, { body: 'Any news?' });
            await remindWorkspaceDueItems(owner());
            await mailWorkspaceDigests(owner());
        };
        await onSale(async () => {
            await happens();
            expect(await told()).not.toContain(id('late'));
            expect(await mailed()).not.toContain(email);

            await plan({ seats: 4 });
            await seat('late');
            try {
                await happens();
                expect(await told()).toContain(id('late'));
                expect(await mailed()).toContain(email);
            } finally {
                await giveBack('late');
            }
        });
    });

    it('is still named where they were named, and the page says that they have no seat', async () => {
        await onSale(async () => {
            const { people } = await getWorkload(owner(), {});
            const row = people.find((p) => p.userId === id('late'));
            expect(row).toMatchObject({ name: 'Late', active: false, withoutSeat: true });
            expect(new Set(row!.capacity)).toEqual(new Set([0]));
            // The viewer has no seat either, and holds no work: they are not shown.
            expect(people.map((p) => p.userId)).not.toContain(id('viewer'));
            expect(people.find((p) => p.userId === id('member'))).toMatchObject({ active: true });
            expect(people.find((p) => p.userId === id('member'))).not.toHaveProperty('withoutSeat');
            const { weeks } = await getWorkload(owner(), { weeks: 1 });
            expect(await getWorkloadCell(owner(), { userId: id('late'), week: weeks[0]! })).toMatchObject({ active: false, withoutSeat: true });

            const named = await runInPmReadContext(owner(), (db) => PmMemberRepository.namedIn(db, owner(), [w.projectId]));
            expect(named).toContainEqual({ id: id('late'), name: 'Late' });
        });

        await makeProjectPrivate(owner(), w.otherProjectId, { userIds: [id('late'), id('member')] });
        const lateIn = async () => (await getProjectAccess(owner(), w.otherProjectId)).people.find((p) => p.userId === id('late'));
        expect(await lateIn()).toMatchObject({ isIn: true, isAway: false });
        await onSale(async () => {
            expect(await lateIn()).toMatchObject({ isIn: true, isAway: true, withoutSeat: true });
            // Somebody deactivated is said to be that, though they have no seat either.
            await prisma.tenantMembership.updateMany({ where: { tenantId: w.tenantId, userId: id('late') }, data: { status: 'DEACTIVATED' } });
            try {
                const gone = await lateIn();
                expect(gone).toMatchObject({ isIn: true, isAway: true });
                expect(gone).not.toHaveProperty('withoutSeat');
            } finally {
                await prisma.tenantMembership.updateMany({ where: { tenantId: w.tenantId, userId: id('late') }, data: { status: 'ACTIVE' } });
            }
        });
    });

    it('is whoever the gate refuses, as seats are bought, given and taken back', async () => {
        const all = ['owner', 'admin', 'member', 'viewer', 'late'];
        await onSale(async () => {
            expect(await closedTo(...all)).toEqual(['viewer', 'late']);
            // Fewer seats: the latest given go first, and come back with the number.
            await plan({ seats: 1 });
            expect(await closedTo(...all)).toEqual(['admin', 'member', 'viewer', 'late']);
            await plan({ seats: 3 });
            // A holder who is deactivated takes no place, so the next in the row moves up.
            await seat('late');
            expect(await closedTo(...all)).toEqual(['viewer', 'late']);
            await prisma.tenantMembership.updateMany({ where: { tenantId: w.tenantId, userId: id('admin') }, data: { status: 'DEACTIVATED' } });
            try {
                expect(await closedTo('owner', 'member', 'viewer', 'late')).toEqual(['viewer']);
            } finally {
                await prisma.tenantMembership.updateMany({ where: { tenantId: w.tenantId, userId: id('admin') }, data: { status: 'ACTIVE' } });
                await giveBack('late');
            }
        });
    });

    it('is nobody where no seats are counted', async () => {
        const everybody = ['owner', 'admin', 'member', 'viewer', 'late'];
        expect(await closedTo(...everybody)).toEqual([]);
        await onSale(async () => {
            await plan({ seats: null });
            expect(await closedTo(...everybody)).toEqual([]);
            // A lapsed plan leaves the module to be read, by everybody alike.
            await plan({ seats: 3, status: 'PAST_DUE', graceEndsAt: new Date(Date.now() - DAY) });
            expect(await closedTo(...everybody)).toEqual([]);
            // An organization that holds the module and has no plan of it.
            const people = Object.values(other.users);
            expect(await runInPmReadContext(other.as('owner'), (db) => peopleWithoutSeatInTx(db, other.tenantId, 'PM', people))).toEqual(new Set());
        });
    });

    describe('the answer of the database', () => {
        type Rows = Array<{ userId: string }>;
        const ask = (of: string, as: string | null, seats: number | null = 3, people: string[] | null = Object.values(w.users)) => {
            const query = (db: Pick<PrismaClient, '$queryRaw'>) => db.$queryRaw<Rows>`SELECT organization_module_seated_people(${of}, 'PM', ${seats}::int, ${people}::text[]) AS "userId"`;
            return as === null ? query(prisma) : runInTenantContext({ ...owner(), tenantId: as }, (db) => query(db as unknown as PrismaClient));
        };

        it('is told to a workspace of itself alone, and needs every argument', async () => {
            expect((await ask(w.tenantId, w.tenantId)).map((r) => r.userId).sort()).toEqual(['owner', 'admin', 'member'].map(id).sort());
            await expect(ask(w.tenantId, other.tenantId)).rejects.toThrow('MODULE_SEATED_PEOPLE_NOT_THIS_WORKSPACE');
            await expect(ask(w.tenantId, null, null)).rejects.toThrow('MODULE_SEATED_PEOPLE_ARGUMENTS');
            await expect(ask(w.tenantId, null, 3, null)).rejects.toThrow('MODULE_SEATED_PEOPLE_ARGUMENTS');
        });

        it('counts a seat before theirs whose holder belongs to another workspace of the organization alone', async () => {
            const elsewhere = `${w.tenantId}-2`;
            await prisma.tenant.create({ data: { id: elsewhere, slug: elsewhere, name: elsewhere, organizationId } });
            const { id: far } = await prisma.user.create({ data: { email: `far-${w.tenantId}@example.com`, name: 'Far' } });
            await prisma.tenantMembership.create({ data: { tenantId: elsewhere, userId: far, role: 'EDITOR' } });
            const { id: farSeat } = await prisma.organizationModuleSeat.create({ data: { organizationId, module: 'PM', state: 'CLAIMED', userId: far, claimedAt: new Date(Date.now() - 2 * DAY) } });
            try {
                expect((await ask(w.tenantId, w.tenantId)).map((r) => r.userId).sort()).toEqual(['owner', 'admin'].map(id).sort());
                // Asked about them there, they are the first in the row.
                expect(await ask(elsewhere, null, 1, [far, id('owner')])).toEqual([{ userId: far }]);
                await prisma.tenant.update({ where: { id: elsewhere }, data: { deletedAt: new Date() } });
                expect(await ask(w.tenantId, w.tenantId)).toHaveLength(3);
                expect(await ask(elsewhere, null, 3, [far])).toEqual([]);
            } finally {
                await prisma.organizationModuleSeat.delete({ where: { id: farSeat } });
                await prisma.tenant.updateMany({ where: { id: elsewhere }, data: { deletedAt: new Date() } });
                await prisma.tenantMembership.deleteMany({ where: { tenantId: elsewhere } });
                await deleteAuditRowsForTenants(prisma, [elsewhere]);
                await prisma.tenant.deleteMany({ where: { id: elsewhere } });
                await prisma.user.delete({ where: { id: far } });
            }
        });
    });
});
