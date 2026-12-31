/**
 * The two tables of the PM module's public links between two workspaces, as `app_user`
 * (Islestone module 8.4e), and what Prisma cannot declare of them
 * (migration `20270304110000_pm_public_links`):
 *
 *   - workspace B reads, counts, changes and removes none of A's rows and makes none in
 *     A; it reads its own, so the policy is not deny-all; a session that does not hold PM
 *     reads nothing;
 *   - of a link only the day it was last opened is ever written again, and the switch is
 *     never deleted, by `app_user`;
 *   - a link shows one thing, of its own workspace, keeps a hash and never an address, and
 *     ends within a year;
 *   - it goes with its project, its page and its workspace.
 */
import { createHash, randomBytes } from 'node:crypto';

import type { PrismaClient } from '@prisma/client';

import type { RequestContext } from '@/app-layer/types';
import { createPage } from '@/app-layer/usecases/pm/page';
import { withPmRowsVisible } from '@/app-layer/usecases/pm/pm-rows-visible';
import { runInPmContext } from '@/lib/pm/db-context';

import { prismaTestClient } from '../helpers/db';
import { PmAnalyticsWorld } from '../helpers/pm-analytics-world';
import { DB_AVAILABLE } from './db-helper';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(120_000);

const DAY = 86_400_000;
const dayFromNow = (days: number) => new Date(new Date(Date.now() + days * DAY).toISOString().slice(0, 10));
const aHash = () => createHash('sha256').update(randomBytes(32)).digest('hex');

describeFn('the tables of public links', () => {
    const prisma: PrismaClient = prismaTestClient();
    const a = new PmAnalyticsWorld(prisma, 'pm-plt-a');
    const b = new PmAnalyticsWorld(prisma, 'pm-plt-b');
    let ctxB: RequestContext;
    const pages = { a: '', b: '' };

    const row = (w: PmAnalyticsWorld, over: Record<string, unknown> = {}) => ({ tenantId: w.tenantId, projectId: w.projectId, tokenHash: aHash(), lastDay: dayFromNow(30), createdByUserId: w.users.owner!, ...over });

    beforeAll(async () => {
        for (const [key, w] of [['a', a], ['b', b]] as const) {
            await w.open();
            pages[key] = (await createPage(w.as('owner'), { projectId: w.projectId, title: 'Handbook' })).id;
            await prisma.tenantPublicLinkSettings.create({ data: { tenantId: w.tenantId, linksOn: true } });
            await prisma.publicLink.create({ data: row(w) });
        }
        process.env.MODULE_PREVIEW_PM_TENANTS = `${a.tenantId},${b.tenantId}`;
        ctxB = b.as('owner');
    });
    afterAll(async () => {
        await b.close();
        await a.close();
    });

    const ofA = () => Promise.all([prisma.publicLink.count({ where: { tenantId: a.tenantId } }), prisma.tenantPublicLinkSettings.count({ where: { tenantId: a.tenantId, linksOn: true } })]);
    beforeEach(async () => expect(await ofA()).toEqual([1, 1]));
    afterEach(async () => expect(await ofA()).toEqual([1, 1]));

    it('show another workspace nothing, and a session without the module nothing at all', async () => {
        const read = (ctx: RequestContext) =>
            runInPmContext(ctx, async (db) => ({
                links: (await db.publicLink.findMany({ select: { tenantId: true } })).map((r) => r.tenantId),
                switches: (await db.tenantPublicLinkSettings.findMany({ select: { tenantId: true } })).map((r) => r.tenantId),
            }));
        expect(await read(ctxB)).toEqual({ links: [b.tenantId], switches: [b.tenantId] });
        expect(await read({ ...ctxB, heldModules: [] })).toEqual({ links: [], switches: [] });
    });

    it('are reached to clean up after the module is gone, for that alone, and only in the same workspace', async () => {
        const without = { ...ctxB, heldModules: [] };
        const seen = await runInPmContext(without, async (db) => {
            const links = async () => (await db.publicLink.findMany({ select: { tenantId: true } })).map((r) => r.tenantId);
            const inside = await withPmRowsVisible(db, links);
            // Put back also when what was done inside failed.
            await expect(withPmRowsVisible(db, async () => Promise.reject(new Error('stopped')))).rejects.toThrow('stopped');
            return { inside, after: await links() };
        });
        expect(seen).toEqual({ inside: [b.tenantId], after: [] });
    });

    it('take no change, removal or row from another workspace', async () => {
        const where = { tenantId: a.tenantId };
        expect(await runInPmContext(ctxB, (db) => db.publicLink.updateMany({ where, data: { lastOpenedOn: dayFromNow(0) } }))).toEqual({ count: 0 });
        expect(await runInPmContext(ctxB, (db) => db.publicLink.deleteMany({ where }))).toEqual({ count: 0 });
        expect(await runInPmContext(ctxB, (db) => db.tenantPublicLinkSettings.updateMany({ where, data: { linksOn: false } }))).toEqual({ count: 0 });
        await expect(runInPmContext(ctxB, (db) => db.publicLink.create({ data: row(a, { projectId: a.otherProjectId }) }))).rejects.toThrow(/row-level security/);
        await expect(runInPmContext(ctxB, (db) => db.tenantPublicLinkSettings.create({ data: { tenantId: a.tenantId, linksOn: true } }))).rejects.toThrow();
    });

    it('let a request note the day a link was opened, and nothing else of it; the switch is never deleted', async () => {
        const where = { tenantId: b.tenantId };
        expect(await runInPmContext(ctxB, (db) => db.publicLink.updateMany({ where, data: { lastOpenedOn: dayFromNow(0) } }))).toEqual({ count: 1 });
        const changes = [{ lastDay: dayFromNow(300) }, { tokenHash: aHash() }, { projectId: b.otherProjectId }, { createdByUserId: 'somebody-else' }];
        for (const data of changes) await expect(runInPmContext(ctxB, (db) => db.publicLink.updateMany({ where, data }))).rejects.toThrow(/permission denied/i);
        await expect(runInPmContext(ctxB, (db) => db.tenantPublicLinkSettings.deleteMany({ where }))).rejects.toThrow(/permission denied/i);
    });

    it('refuse a link that shows two things or none, one that holds an address, and one without a near end (raw client, no policy)', async () => {
        const page = { projectId: null, pageId: pages.b };
        const refused: Array<Record<string, unknown>> = [
            row(b, { projectId: b.otherProjectId, pageId: pages.b }),
            row(b, { projectId: null }),
            row(b, { ...page, tokenHash: randomBytes(32).toString('base64url') }),
            row(b, { ...page, tokenHash: 'A'.repeat(64) }),
            row(b, { ...page, lastDay: dayFromNow(368) }),
            row(b, { ...page, lastDay: dayFromNow(-3) }),
        ];
        const answers = await Promise.all(refused.map((data) => prisma.publicLink.create({ data: data as never }).then(() => 'written', (err: Error) => (/violates check constraint|23514/.test(err.message) ? 'refused' : err.message))));
        expect(answers).toEqual(refused.map(() => 'refused'));
        await expect(prisma.publicLink.create({ data: { ...row(b, page), lastDay: undefined } as never })).rejects.toThrow();
        const kept = await prisma.publicLink.create({ data: row(b, { ...page, lastDay: dayFromNow(365) }) as never });
        await prisma.publicLink.delete({ where: { id: kept.id } });
    });

    it("never point at another workspace's project or page, and hold one link for each", async () => {
        await expect(prisma.publicLink.create({ data: row(b, { projectId: a.projectId }) as never })).rejects.toThrow();
        await expect(prisma.publicLink.create({ data: row(b, { projectId: null, pageId: pages.a }) as never })).rejects.toThrow();
        await expect(prisma.publicLink.create({ data: row(b) as never })).rejects.toThrow(/Unique constraint/);
    });

    it('go with the page or the project they show', async () => {
        await prisma.publicLink.create({ data: row(b, { projectId: null, pageId: pages.b }) as never });
        await prisma.page.delete({ where: { id: pages.b } });
        expect(await prisma.publicLink.count({ where: { tenantId: b.tenantId } })).toBe(1);
        await prisma.publicLink.create({ data: row(b, { projectId: b.otherProjectId }) as never });
        await prisma.project.delete({ where: { id: b.otherProjectId } });
        expect(await prisma.publicLink.findMany({ where: { tenantId: b.tenantId }, select: { projectId: true } })).toEqual([{ projectId: b.projectId }]);
    });
});
