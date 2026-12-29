/**
 * The tables of firms between two workspaces, as `app_user` (Islestone module 8.4h), and
 * what Prisma cannot declare of them and of an item's wait on one (migration
 * `20270306130000_pm_firms`):
 *
 *   - workspace B reads, changes and removes none of A's rows and makes none in A; it reads
 *     its own, so the policy is not deny-all; a session that does not hold PM reads nothing;
 *   - a firm is never deleted by `app_user`, and one name stands once in a workspace,
 *     whatever its case and spaces;
 *   - a person is from one firm, of their own workspace, for as long as they are a member;
 *   - an item waits on a person, on a firm of its own workspace or on nobody; a wait on a
 *     firm ends as the item closes and as a person is named, by the database itself, so a
 *     release that has never heard of the column does the same; each change of it is in the
 *     item's record.
 */
import type { PrismaClient } from '@prisma/client';

import type { RequestContext } from '@/app-layer/types';
import { runInPmContext } from '@/lib/pm/db-context';
import { firmNameHash } from '@/lib/pm/firms/name-hash';

import { prismaTestClient } from '../helpers/db';
import { PmAnalyticsWorld } from '../helpers/pm-analytics-world';
import { DB_AVAILABLE } from './db-helper';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(120_000);

describeFn('the tables of firms', () => {
    const prisma: PrismaClient = prismaTestClient();
    const a = new PmAnalyticsWorld(prisma, 'pm-frm-a');
    const b = new PmAnalyticsWorld(prisma, 'pm-frm-b');
    const firms = { a: '', b: '' };
    let ctxB: RequestContext;

    const firm = (w: PmAnalyticsWorld, firmName: string) => ({ tenantId: w.tenantId, firmName, nameHash: firmNameHash(w.tenantId, firmName), createdByUserId: w.users.owner! });
    const from = (w: PmAnalyticsWorld, key: string, firmId: string) => ({ tenantId: w.tenantId, userId: w.users[key]!, firmId, addedById: w.users.owner! });

    beforeAll(async () => {
        for (const [key, w] of [['a', a], ['b', b]] as const) {
            await w.open();
            firms[key] = (await prisma.firm.create({ data: firm(w, 'Acme') })).id;
            await prisma.firmMember.create({ data: from(w, 'member', firms[key]) });
        }
        process.env.MODULE_PREVIEW_PM_TENANTS = `${a.tenantId},${b.tenantId}`;
        ctxB = b.as('owner');
    });
    afterAll(async () => {
        await b.close();
        await a.close();
    });

    const ofA = () => Promise.all([prisma.firm.count({ where: { tenantId: a.tenantId, retiredAt: null } }), prisma.firmMember.count({ where: { tenantId: a.tenantId, firmId: firms.a } })]);
    beforeEach(async () => expect(await ofA()).toEqual([1, 1]));
    afterEach(async () => expect(await ofA()).toEqual([1, 1]));

    it('show another workspace nothing, and a session without the module nothing at all', async () => {
        const read = (ctx: RequestContext) =>
            runInPmContext(ctx, async (db) => ({
                firms: (await db.firm.findMany({ select: { tenantId: true } })).map((r) => r.tenantId),
                people: (await db.firmMember.findMany({ select: { tenantId: true } })).map((r) => r.tenantId),
            }));
        expect(await read(ctxB)).toEqual({ firms: [b.tenantId], people: [b.tenantId] });
        expect(await read({ ...ctxB, heldModules: [] })).toEqual({ firms: [], people: [] });
    });

    it('take no change, removal or row from another workspace, and no delete of a firm from anybody', async () => {
        const where = { tenantId: a.tenantId };
        expect(await runInPmContext(ctxB, (db) => db.firm.updateMany({ where, data: { retiredAt: new Date() } }))).toEqual({ count: 0 });
        expect(await runInPmContext(ctxB, (db) => db.firmMember.deleteMany({ where }))).toEqual({ count: 0 });
        await expect(runInPmContext(ctxB, (db) => db.firm.create({ data: firm(a, 'Theirs') }))).rejects.toThrow(/row-level security/);
        await expect(runInPmContext(ctxB, (db) => db.firmMember.create({ data: from(a, 'viewer', firms.a) }))).rejects.toThrow(/row-level security/);
        await expect(runInPmContext(ctxB, (db) => db.firm.deleteMany({ where: { tenantId: b.tenantId } }))).rejects.toThrow(/permission denied/i);
    });

    it('keep a name once in a workspace, whatever its case and spaces; another workspace may have it too', async () => {
        await expect(prisma.firm.create({ data: firm(b, '  aCME ') })).rejects.toMatchObject({ code: 'P2002' });
        // The hash of one name differs between workspaces, so nobody compares two of them.
        expect(firmNameHash(a.tenantId, 'Acme')).not.toBe(firmNameHash(b.tenantId, 'Acme'));
    });

    it('tie a person to one firm of their own workspace, while they are a member', async () => {
        const second = (await prisma.firm.create({ data: firm(b, 'Globex') })).id;
        await expect(prisma.firmMember.create({ data: from(b, 'member', second) })).rejects.toMatchObject({ code: 'P2002' });
        await expect(prisma.firmMember.create({ data: from(b, 'viewer', firms.a) })).rejects.toMatchObject({ code: 'P2003' });
        await expect(prisma.firmMember.create({ data: { ...from(b, 'viewer', second), userId: a.users.viewer! } })).rejects.toMatchObject({ code: 'P2003' });
        await b.addMember('leaver', 'EDITOR');
        await prisma.firmMember.create({ data: from(b, 'leaver', second) });
        await expect(prisma.firm.delete({ where: { id: second } })).rejects.toThrow();
        await prisma.tenantMembership.deleteMany({ where: { tenantId: b.tenantId, userId: b.users.leaver! } });
        expect(await prisma.firmMember.count({ where: { firmId: second } })).toBe(0);
    });

    describe('an item that waits on one', () => {
        const columns = (id: string) => prisma.workItem.findUniqueOrThrow({ where: { id }, select: { waitingOnUserId: true, waitingOnFirmId: true } });
        const record = async (id: string) =>
            (await prisma.workItemTransition.findMany({ where: { tenantId: b.tenantId, workItemId: id }, orderBy: { id: 'asc' }, select: { stateCategory: true, waitingOnUserId: true, waitingOnFirmId: true, datesOnly: true } })).map((t) => [t.stateCategory, t.waitingOnUserId ?? t.waitingOnFirmId, t.datesOnly]);
        async function waiting(title: string): Promise<string> {
            const id = await b.item(title, 'STARTED');
            await prisma.workItemTransition.deleteMany({ where: { tenantId: b.tenantId, workItemId: id } });
            await prisma.workItem.update({ where: { id }, data: { waitingOnFirmId: firms.b } });
            return id;
        }

        it('waits on one of the two, never on a firm of another workspace, and never while closed', async () => {
            const id = await waiting('both');
            const answer = (data: Record<string, unknown>) => prisma.workItem.update({ where: { id }, data }).then(() => 'written', (err: Error) => /WorkItem_waiting_on_one|WorkItem_waiting_on_firm_open_only|WorkItem_waitingOnFirmId_tenantId_fkey/.exec(err.message)?.[0] ?? err.message);
            expect(await answer({ waitingOnFirmId: firms.a })).toBe('WorkItem_waitingOnFirmId_tenantId_fkey');
            await prisma.workItem.update({ where: { id }, data: { waitingOnUserId: b.users.member!, waitingOnFirmId: null } });
            expect(await answer({ waitingOnFirmId: firms.b })).toBe('WorkItem_waiting_on_one');
            await prisma.workItem.update({ where: { id }, data: { waitingOnUserId: null, stateId: b.states.DONE, stateCategory: 'DONE' } });
            expect(await answer({ waitingOnFirmId: firms.b })).toBe('WorkItem_waiting_on_firm_open_only');
        });

        it('stops waiting as the item closes and as a person is named, whoever writes it', async () => {
            // Exactly what a release before 8.4h writes: columns it knows, and nothing of a firm.
            const closed = await waiting('closed by an older release');
            await prisma.workItem.update({ where: { id: closed }, data: { stateId: b.states.DONE, stateCategory: 'DONE', waitingOnUserId: null } });
            expect(await columns(closed)).toEqual({ waitingOnUserId: null, waitingOnFirmId: null });
            const named = await waiting('given to a person by an older release');
            await prisma.workItem.update({ where: { id: named }, data: { waitingOnUserId: b.users.member! } });
            expect(await columns(named)).toEqual({ waitingOnUserId: b.users.member!, waitingOnFirmId: null });
            // Saying "nobody" without knowing of the firm says nothing about it.
            const left = await waiting('saved by an older release');
            await prisma.workItem.update({ where: { id: left }, data: { waitingOnUserId: null, title: 'Saved' } });
            expect((await columns(left)).waitingOnFirmId).toBe(firms.b);
        });

        it('leaves each change in the record, and a change of dates alone is still only that', async () => {
            const id = await waiting('recorded');
            await prisma.workItem.update({ where: { id }, data: { dueDate: new Date('2027-01-11') } });
            await prisma.workItem.update({ where: { id }, data: { stateId: b.states.DONE, stateCategory: 'DONE' } });
            expect(await record(id)).toEqual([
                ['STARTED', firms.b, false],
                ['STARTED', firms.b, true],
                ['DONE', null, false],
            ]);
        });
    });
});
