/**
 * The connected sources and the imported history of the PM module's imports
 * (Islestone module A39d; Islestone's `tests/integration/import-tables-isolation.test.ts`,
 * sub-phases 5.5a and 5.5b, same licensor), on a real database:
 *
 *   - between two workspaces, as `app_user`: one reads, changes and adds nothing of
 *     the other's, and a session that does not hold PM reads nothing;
 *   - what Prisma cannot declare: the CHECKs, one live source of a site, no
 *     DELETE of a source, an imported change written once, in its own workspace;
 *   - a source's credential is destroyed when it is removed, when the member who
 *     connected it leaves and after 30 days unused, never while an import uses it;
 *   - both go with a deleted workspace.
 */
import type { PrismaClient } from '@prisma/client';

const mockQueued: string[] = [];
jest.mock('@/app-layer/jobs/queue', () => ({
    enqueue: async (name: string) => {
        mockQueued.push(name);
        return { id: `job-${mockQueued.length}` };
    },
}));

import { removeImportSource, removeUnusedImportSources } from '@/app-layer/usecases/pm/import-source';
import { removeTenantMember } from '@/app-layer/usecases/tenant-admin';
import { purgeSoftDeletedTenants } from '@/app-layer/usecases/tenant-purge';
import type { RequestContext } from '@/app-layer/types';
import { runPmImportSourceExpiry } from '@/lib/modules/pm/jobs';
import { runInPmContext } from '@/lib/pm/db-context';

import { prismaTestClient } from '../helpers/db';
import { PmAnalyticsWorld } from '../helpers/pm-analytics-world';
import { DB_AVAILABLE } from './db-helper';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(120_000);

const CIPHER = 'v2:planted';
const HASH = 'a'.repeat(64);
const DAY_MS = 86_400_000;

type Delegate = {
    count: (args: { where: Record<string, unknown> }) => Promise<number>;
    findMany: (args: { select: Record<string, boolean> }) => Promise<Array<{ tenantId: string }>>;
    updateMany: (args: { where: Record<string, unknown>; data: Record<string, unknown> }) => Promise<{ count: number }>;
    deleteMany: (args: { where: Record<string, unknown> }) => Promise<{ count: number }>;
    create: (args: { data: Record<string, unknown> }) => Promise<{ id: string }>;
};
const delegateOf = (db: unknown, name: string) => (db as Record<string, Delegate>)[name]!;

interface Side {
    tenantId: string;
    userId: string;
    importId: string;
    itemId: string;
}
let site = 0;
const sourceRow = (s: Pick<Side, 'tenantId' | 'userId'>, extra: Record<string, unknown> = {}) => ({
    tenantId: s.tenantId,
    kind: 'JIRA',
    sourceHost: 'alpine-test.atlassian.net',
    sourceWorkspaceId: `cloud-${++site}`,
    label: 'Alpine',
    credentialEncrypted: CIPHER,
    credentialHint: '1234',
    connectedByUserId: s.userId,
    ...extra,
});
let ordinal = 0;
const changeRow = (s: Side, extra: Record<string, unknown> = {}) => ({ tenantId: s.tenantId, workItemId: s.itemId, workImportId: s.importId, occurredAt: new Date('2025-01-02T00:00:00Z'), ordinal: ++ordinal, changeEncrypted: CIPHER, ...extra });

describeFn("the PM imports' sources and history", () => {
    const prisma: PrismaClient = prismaTestClient();
    const worlds = { a: new PmAnalyticsWorld(prisma, 'pm-imps-a'), b: new PmAnalyticsWorld(prisma, 'pm-imps-b') };
    const sides = {} as Record<'a' | 'b', Side>;
    let ctxB: RequestContext;

    beforeAll(async () => {
        for (const key of ['a', 'b'] as const) {
            const w = worlds[key];
            await w.open();
            const s: Side = { tenantId: w.tenantId, userId: w.users.owner!, importId: '', itemId: await w.item('Has a history', 'UNSTARTED') };
            s.importId = (await delegateOf(prisma, 'workImport').create({ data: { tenantId: s.tenantId, sourceKind: 'CSV', sourceWorkspaceId: HASH, scopeEncrypted: CIPHER, startedByUserId: s.userId, actingUserId: s.userId } })).id;
            sides[key] = s;
        }
        process.env.MODULE_PREVIEW_PM_TENANTS = `${sides.a.tenantId},${sides.b.tenantId}`;
        ctxB = worlds.b.as('owner');
    });
    afterAll(async () => {
        await worlds.b.close();
        await worlds.a.close();
    });

    const refusal = (p: Promise<unknown>) => p.then(() => 'written', (err: Error) => (/violates check constraint|23514/.test(err.message) ? 'refused' : err.message));

    describe.each([
        { delegate: 'importSource', insert: (s: Side) => sourceRow(s), change: { label: 'Mine' } },
        { delegate: 'importedChange', insert: (s: Side) => changeRow(s), change: { changeEncrypted: 'v2:other' } },
    ])('$delegate', (t) => {
        it('shows, changes and adds nothing of another workspace, and nothing at all without the module', async () => {
            const planted = [await delegateOf(prisma, t.delegate).create({ data: t.insert(sides.a) }), await delegateOf(prisma, t.delegate).create({ data: t.insert(sides.b) })];
            const read = (ctx: RequestContext) => runInPmContext(ctx, async (db) => (await delegateOf(db, t.delegate).findMany({ select: { tenantId: true } })).map((r) => r.tenantId));
            expect([...new Set(await read(ctxB))]).toEqual([sides.b.tenantId]);
            expect(await read({ ...ctxB, heldModules: [] })).toEqual([]);
            expect(await runInPmContext(ctxB, (db) => delegateOf(db, t.delegate).updateMany({ where: { id: planted[0]!.id }, data: t.change }))).toEqual({ count: 0 });
            await expect(runInPmContext(ctxB, (db) => delegateOf(db, t.delegate).create({ data: t.insert(sides.a) }))).rejects.toThrow();
            // Neither is ever deleted by the application, a workspace's own included.
            await expect(runInPmContext(ctxB, (db) => delegateOf(db, t.delegate).deleteMany({ where: { id: planted[1]!.id } }))).rejects.toThrow(/permission denied/i);
        });
    });

    it('the CHECKs refuse a token in clear, a live source without one, a removed one that keeps it, and an import whose source does not match its kind', async () => {
        const { b } = sides;
        const answers = await Promise.all([
            refusal(delegateOf(prisma, 'importSource').create({ data: sourceRow(b, { credentialEncrypted: 'plain' }) })),
            refusal(delegateOf(prisma, 'importSource').create({ data: sourceRow(b, { credentialEncrypted: null }) })),
            refusal(delegateOf(prisma, 'importSource').create({ data: sourceRow(b, { removedAt: new Date() }) })),
            refusal(delegateOf(prisma, 'importSource').create({ data: sourceRow(b, { label: '' }) })),
            refusal(delegateOf(prisma, 'importSource').create({ data: sourceRow(b, { label: 'x'.repeat(101) }) })),
            refusal(delegateOf(prisma, 'importedChange').create({ data: changeRow(b, { changeEncrypted: 'plain' }) })),
            refusal(delegateOf(prisma, 'workImport').create({ data: { tenantId: b.tenantId, sourceKind: 'JIRA', sourceWorkspaceId: 'cloud', scopeEncrypted: CIPHER, startedByUserId: b.userId, actingUserId: b.userId } })),
        ]);
        expect(answers).toEqual(answers.map(() => 'refused'));
    });

    it('holds one live source of a site, and a new one once the first is removed', async () => {
        const { b } = sides;
        const first = sourceRow(b);
        const { id } = await delegateOf(prisma, 'importSource').create({ data: first });
        await expect(delegateOf(prisma, 'importSource').create({ data: first })).rejects.toMatchObject({ code: 'P2002' });
        await removeImportSource(ctxB, id);
        const row = await prisma.importSource.findUniqueOrThrow({ where: { id } });
        expect([row.credentialEncrypted, row.removedAt === null]).toEqual([null, false]);
        await expect(removeImportSource(ctxB, id)).rejects.toMatchObject({ status: 404 });
        await expect(delegateOf(prisma, 'importSource').create({ data: first })).resolves.toMatchObject({ removedAt: null });
    });

    it("an imported change is written once, on its own workspace's item, and only its envelope is ever rewritten", async () => {
        const { a, b } = sides;
        await expect(delegateOf(prisma, 'importedChange').create({ data: changeRow(b, { workItemId: a.itemId }) })).rejects.toThrow();
        const { id } = await delegateOf(prisma, 'importedChange').create({ data: changeRow(b) });
        await expect(prisma.importedChange.update({ where: { id }, data: { occurredAt: new Date() } })).rejects.toThrow();
        await expect(runInPmContext(ctxB, (db) => db.importedChange.updateMany({ where: { id }, data: { ordinal: 5_000 } }))).rejects.toThrow();
        // The key rotation re-wraps it.
        expect(await runInPmContext(ctxB, (db) => db.$executeRaw`UPDATE "pm"."ImportedChange" SET "changeEncrypted" = 'v2:rewrapped' WHERE "id" = ${id}`)).toBe(1);
    });

    it('removes a source unused for 30 days, whatever the switch says, and keeps one used since or in use by an import', async () => {
        const { b } = sides;
        await prisma.importSource.updateMany({ where: { tenantId: b.tenantId, removedAt: null }, data: { removedAt: new Date(), credentialEncrypted: null, credentialHint: null, connectedByUserId: null } });
        const longAgo = new Date(Date.now() - 31 * DAY_MS);
        const make = async (extra: Record<string, unknown>) => (await delegateOf(prisma, 'importSource').create({ data: sourceRow(b, extra) })).id;
        const unused = await make({ createdAt: longAgo });
        const usedLongAgo = await make({ createdAt: longAgo, lastUsedAt: longAgo });
        const usedSince = await make({ createdAt: longAgo, lastUsedAt: new Date() });
        const inUse = await make({ createdAt: longAgo });
        const running = await delegateOf(prisma, 'workImport').create({
            data: { tenantId: b.tenantId, sourceKind: 'JIRA', importSourceId: inUse, sourceWorkspaceId: 'cloud', scopeEncrypted: CIPHER, startedByUserId: b.userId, actingUserId: b.userId, status: 'CHECKING' },
        });
        expect(process.env.PM_IMPORTS).not.toBe('1');
        expect(await runPmImportSourceExpiry({ tenantId: b.tenantId })).toEqual({ removed: 2 });
        const live = async () => (await prisma.importSource.findMany({ where: { tenantId: b.tenantId, removedAt: null }, select: { id: true } })).map((r) => r.id).sort();
        expect(await live()).toEqual([usedSince, inUse].sort());
        expect((await prisma.importSource.findMany({ where: { id: { in: [unused, usedLongAgo] } }, select: { credentialEncrypted: true } })).map((r) => r.credentialEncrypted)).toEqual([null, null]);
        await prisma.workImport.delete({ where: { id: running.id } });
        expect(await removeUnusedImportSources(ctxB)).toEqual({ removed: 1 });
        const audits = await prisma.auditLog.findMany({ where: { tenantId: b.tenantId, action: 'IMPORT_SOURCE_REMOVED', entityId: { in: [unused, usedLongAgo, inUse] } } });
        expect(audits).toHaveLength(3);
    });

    it('a member who leaves takes the token they gave with them', async () => {
        const { b } = sides;
        const world = worlds.b;
        const leaver = world.users.member!;
        const theirs = (await delegateOf(prisma, 'importSource').create({ data: sourceRow({ tenantId: b.tenantId, userId: leaver }) })).id;
        const others = (await delegateOf(prisma, 'importSource').create({ data: sourceRow(b) })).id;
        const membership = await prisma.tenantMembership.findFirstOrThrow({ where: { tenantId: b.tenantId, userId: leaver } });
        await removeTenantMember(ctxB, { membershipId: membership.id });
        const rows = await prisma.importSource.findMany({ where: { id: { in: [theirs, others] } }, select: { id: true, removedAt: true, credentialEncrypted: true } });
        expect(Object.fromEntries(rows.map((r) => [r.id, [r.removedAt !== null, r.credentialEncrypted === null]]))).toEqual({ [theirs]: [true, true], [others]: [false, false] });
        const [audit] = await prisma.auditLog.findMany({ where: { tenantId: b.tenantId, action: 'IMPORT_SOURCES_REMOVED_ON_MEMBER_REMOVAL' } });
        expect(audit).toMatchObject({ entityId: theirs, metadataJson: { targetUserId: leaver, sources: [theirs] } });
    });

    // Last: it empties the workspace.
    it('the purge of a deleted workspace takes both', async () => {
        const { a } = sides;
        await delegateOf(prisma, 'importedChange').create({ data: changeRow(a) });
        const counts = () => Promise.all(['importSource', 'importedChange'].map((d) => delegateOf(prisma, d).count({ where: { tenantId: a.tenantId } })));
        expect((await counts()).every((n) => n > 0)).toBe(true);
        await prisma.tenant.update({ where: { id: a.tenantId }, data: { deletedAt: new Date() } });
        await purgeSoftDeletedTenants({ tenantId: a.tenantId });
        expect(await counts()).toEqual([0, 0]);
    });
});
