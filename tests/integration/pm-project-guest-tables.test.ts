/**
 * The two tables of a project's guests between two workspaces, as `app_user` (Islestone
 * module 8.4g), and what Prisma cannot declare of them (migration
 * `20270306120000_pm_project_guests`):
 *
 *   - workspace B reads, changes and removes none of A's rows and makes none in A; it
 *     reads its own, so the policy is not deny-all; a session that does not hold PM reads
 *     nothing;
 *   - a place in an invitation is never changed, and the switch never deleted, by `app_user`;
 *   - a level is one of three, and a workspace that gives levels gives at least one;
 *   - a place belongs to an invitation and a project of its own workspace, once, and goes
 *     with either.
 */
import type { PrismaClient } from '@prisma/client';

import type { RequestContext } from '@/app-layer/types';
import { hashInviteToken } from '@/lib/auth/invite-token';
import { runInPmContext } from '@/lib/pm/db-context';

import { prismaTestClient } from '../helpers/db';
import { PmAnalyticsWorld } from '../helpers/pm-analytics-world';
import { DB_AVAILABLE } from './db-helper';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(120_000);

describeFn('the tables of a project’s guests', () => {
    const prisma: PrismaClient = prismaTestClient();
    const a = new PmAnalyticsWorld(prisma, 'pm-gst-a');
    const b = new PmAnalyticsWorld(prisma, 'pm-gst-b');
    const invites = { a: '', b: '' };
    let ctxB: RequestContext;

    const invite = async (w: PmAnalyticsWorld, name: string) =>
        (await prisma.tenantInvite.create({ data: { tenantId: w.tenantId, email: `${name}-${w.suite}@partner.test`, role: 'PROJECT_GUEST', tokenHash: hashInviteToken(`${name}-${w.tenantId}`), invitedById: w.users.owner!, expiresAt: new Date(Date.now() + 86_400_000) } })).id;
    const place = (w: PmAnalyticsWorld, inviteId: string, over: Record<string, unknown> = {}) => ({ tenantId: w.tenantId, inviteId, projectId: w.projectId, guestLevel: 'READ', addedById: w.users.owner!, ...over });

    beforeAll(async () => {
        for (const [key, w] of [['a', a], ['b', b]] as const) {
            await w.open();
            invites[key] = await invite(w, 'first');
            await prisma.tenantGuestSettings.create({ data: { tenantId: w.tenantId, guestsOn: true, levels: ['READ'] } });
            await prisma.projectGuestInvite.create({ data: place(w, invites[key]) });
        }
        process.env.MODULE_PREVIEW_PM_TENANTS = `${a.tenantId},${b.tenantId}`;
        ctxB = b.as('owner');
    });
    afterAll(async () => {
        await prisma.tenantInvite.deleteMany({ where: { tenantId: { in: [a.tenantId, b.tenantId] } } });
        await b.close();
        await a.close();
    });

    const ofA = () => Promise.all([prisma.projectGuestInvite.count({ where: { tenantId: a.tenantId } }), prisma.tenantGuestSettings.count({ where: { tenantId: a.tenantId, guestsOn: true } })]);
    beforeEach(async () => expect(await ofA()).toEqual([1, 1]));
    afterEach(async () => expect(await ofA()).toEqual([1, 1]));

    it('show another workspace nothing, and a session without the module nothing at all', async () => {
        const read = (ctx: RequestContext) =>
            runInPmContext(ctx, async (db) => ({
                places: (await db.projectGuestInvite.findMany({ select: { tenantId: true } })).map((r) => r.tenantId),
                switches: (await db.tenantGuestSettings.findMany({ select: { tenantId: true } })).map((r) => r.tenantId),
            }));
        expect(await read(ctxB)).toEqual({ places: [b.tenantId], switches: [b.tenantId] });
        expect(await read({ ...ctxB, heldModules: [] })).toEqual({ places: [], switches: [] });
    });

    it('take no change, removal or row from another workspace', async () => {
        const where = { tenantId: a.tenantId };
        expect(await runInPmContext(ctxB, (db) => db.projectGuestInvite.deleteMany({ where }))).toEqual({ count: 0 });
        expect(await runInPmContext(ctxB, (db) => db.tenantGuestSettings.updateMany({ where, data: { guestsOn: false } }))).toEqual({ count: 0 });
        await expect(runInPmContext(ctxB, (db) => db.projectGuestInvite.create({ data: place(a, invites.a, { projectId: a.otherProjectId }) }))).rejects.toThrow(/row-level security/);
        await expect(runInPmContext(ctxB, (db) => db.tenantGuestSettings.create({ data: { tenantId: a.tenantId, guestsOn: true } }))).rejects.toThrow();
    });

    it('let nobody change what an invitation offers, nor delete the switch', async () => {
        const where = { tenantId: b.tenantId };
        await expect(runInPmContext(ctxB, (db) => db.projectGuestInvite.updateMany({ where, data: { guestLevel: 'CONTRIBUTE' } }))).rejects.toThrow(/permission denied/i);
        await expect(runInPmContext(ctxB, (db) => db.tenantGuestSettings.deleteMany({ where }))).rejects.toThrow(/permission denied/i);
        expect(await runInPmContext(ctxB, (db) => db.tenantGuestSettings.updateMany({ where, data: { levels: ['READ', 'COMMENT'] } }))).toEqual({ count: 1 });
    });

    it('refuse a level that is none of the three, and a workspace that gives none (raw client, no policy)', async () => {
        const answer = (act: Promise<unknown>) => act.then(() => 'written', (err: Error) => (/violates check constraint|23514/.test(err.message) ? 'refused' : err.message));
        const where = { tenantId: b.tenantId };
        expect(
            await Promise.all([
                answer(prisma.projectGuestInvite.create({ data: place(b, invites.b, { projectId: b.otherProjectId, guestLevel: 'ADMIN' }) })),
                ...[[], ['OWNER'], ['READ', 'read']].map((levels) => answer(prisma.tenantGuestSettings.updateMany({ where, data: { levels } }))),
            ]),
        ).toEqual(['refused', 'refused', 'refused', 'refused']);
    });

    it('never tie an invitation of one workspace to a project of another, and offer a project once', async () => {
        await expect(prisma.projectGuestInvite.create({ data: place(b, invites.b, { projectId: a.projectId }) })).rejects.toThrow();
        await expect(prisma.projectGuestInvite.create({ data: place(b, invites.a, { projectId: b.otherProjectId }) })).rejects.toThrow();
        await expect(prisma.projectGuestInvite.create({ data: place(b, invites.b) })).rejects.toThrow(/Unique constraint/);
    });

    it('go with the invitation and with the project', async () => {
        const second = await invite(b, 'second');
        await prisma.projectGuestInvite.create({ data: place(b, second) });
        await prisma.projectGuestInvite.create({ data: place(b, second, { projectId: b.otherProjectId }) });
        await prisma.project.delete({ where: { id: b.otherProjectId } });
        expect(await prisma.projectGuestInvite.count({ where: { tenantId: b.tenantId, inviteId: second } })).toBe(1);
        await prisma.tenantInvite.delete({ where: { id: second } });
        expect(await prisma.projectGuestInvite.findMany({ where: { tenantId: b.tenantId }, select: { inviteId: true } })).toEqual([{ inviteId: invites.b }]);
    });
});
