/**
 * The importer's four tables between two workspaces, as `app_user` (Islestone
 * module A39a; Islestone's `tests/integration/import-tables-isolation.test.ts`,
 * sub-phase 5.5a, same licensor), and what Prisma cannot declare of them:
 *
 *   - workspace B reads, counts, changes and removes none of A's rows and
 *     creates none in A; it reads its own, so the policy is not deny-all; a
 *     session that does not hold PM reads nothing;
 *   - an import and an imported entity are never deleted by `app_user`;
 *   - a row never points at another workspace's import;
 *   - the CHECKs, the one import in progress and the source's unique key.
 *
 * The encrypted columns are planted as ciphertext-shaped text: the CHECKs ask
 * for the shape alone.
 */
import type { PrismaClient } from '@prisma/client';

import type { RequestContext } from '@/app-layer/types';
import { runInPmContext } from '@/lib/pm/db-context';

import { prismaTestClient } from '../helpers/db';
import { PmAnalyticsWorld } from '../helpers/pm-analytics-world';
import { DB_AVAILABLE } from './db-helper';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
jest.setTimeout(120_000);

const CIPHER = 'v2:planted';
const HASH = 'a'.repeat(64);

interface Side {
    tenantId: string;
    userId: string;
    importId: string;
}

type Delegate = {
    count: (args: { where: Record<string, unknown> }) => Promise<number>;
    findMany: (args: { where?: Record<string, unknown>; select: Record<string, boolean> }) => Promise<Array<{ tenantId: string }>>;
    updateMany: (args: { where: Record<string, unknown>; data: Record<string, unknown> }) => Promise<{ count: number }>;
    deleteMany: (args: { where: Record<string, unknown> }) => Promise<{ count: number }>;
    create: (args: { data: Record<string, unknown> }) => Promise<unknown>;
};
const delegateOf = (db: unknown, name: string) => (db as Record<string, Delegate>)[name]!;

const importRow = (s: Side) => ({ tenantId: s.tenantId, sourceKind: 'CSV', sourceWorkspaceId: HASH, scopeEncrypted: CIPHER, startedByUserId: s.userId, actingUserId: s.userId });
const stagedRow = (s: Side, ordinal = 7) => ({ tenantId: s.tenantId, workImportId: s.importId, ordinal, entityKind: 'WORK_ITEM', sourceEntityId: `line:${ordinal}`, payloadEncrypted: CIPHER, contentHash: HASH });
const entityRow = (s: Side, sourceEntityId = 'line:7') => ({ tenantId: s.tenantId, sourceKind: 'CSV', sourceWorkspaceId: HASH, entityKind: 'WORK_ITEM', sourceEntityId, recordId: 'item-1', firstImportId: s.importId, lastImportId: s.importId, contentHash: HASH });
const personRow = (s: Side, sourceUserId = 'planted') => ({ tenantId: s.tenantId, workImportId: s.importId, sourceUserId, displayNameEncrypted: CIPHER, basis: 'NOBODY' });

const TABLES: ReadonlyArray<{ delegate: string; update: Record<string, unknown>; deletable: boolean; insert: (s: Side) => Record<string, unknown> }> = [
    { delegate: 'workImport', update: { stagedCount: 3 }, deletable: false, insert: importRow },
    { delegate: 'importStagedEntity', update: { outcomeCode: 'TITLE_MISSING' }, deletable: true, insert: (s) => stagedRow(s) },
    { delegate: 'importedEntity', update: { importedVersion: 9 }, deletable: false, insert: (s) => entityRow(s) },
    { delegate: 'importPersonMatch', update: { decidedByUserId: 'someone' }, deletable: true, insert: (s) => personRow(s) },
];

describeFn('the PM import tables', () => {
    const prisma: PrismaClient = prismaTestClient();
    const worlds = { a: new PmAnalyticsWorld(prisma, 'pm-impt-a'), b: new PmAnalyticsWorld(prisma, 'pm-impt-b') };
    const sides = {} as Record<'a' | 'b', Side>;
    let ctxB: RequestContext;

    beforeAll(async () => {
        for (const key of ['a', 'b'] as const) {
            const w = worlds[key];
            await w.open();
            const side: Side = { tenantId: w.tenantId, userId: w.users.owner!, importId: '' };
            side.importId = ((await delegateOf(prisma, 'workImport').create({ data: importRow(side) })) as { id: string }).id;
            await delegateOf(prisma, 'importStagedEntity').create({ data: stagedRow(side, 0) });
            await delegateOf(prisma, 'importedEntity').create({ data: entityRow(side, 'line:0') });
            await delegateOf(prisma, 'importPersonMatch').create({ data: personRow(side, 'ana') });
            sides[key] = side;
        }
        process.env.MODULE_PREVIEW_PM_TENANTS = `${sides.a.tenantId},${sides.b.tenantId}`;
        ctxB = worlds.b.as('owner');
    });
    afterAll(async () => {
        await worlds.b.close();
        await worlds.a.close();
    });

    const countsOfA = () => Promise.all(TABLES.map((t) => delegateOf(prisma, t.delegate).count({ where: { tenantId: sides.a.tenantId } })));
    beforeEach(async () => {
        expect(await countsOfA()).toEqual([1, 1, 1, 1]);
    });
    afterEach(async () => {
        expect(await countsOfA()).toEqual([1, 1, 1, 1]);
    });

    describe.each(TABLES)('$delegate', (t) => {
        it('shows another workspace nothing, and a session without the module nothing at all', async () => {
            const read = (ctx: RequestContext) =>
                runInPmContext(ctx, async (db) => ({
                    ofA: await delegateOf(db, t.delegate).count({ where: { tenantId: sides.a.tenantId } }),
                    all: (await delegateOf(db, t.delegate).findMany({ select: { tenantId: true } })).map((r) => r.tenantId),
                }));
            expect(await read(ctxB)).toEqual({ ofA: 0, all: [sides.b.tenantId] });
            expect(await read({ ...ctxB, heldModules: [] })).toEqual({ ofA: 0, all: [] });
        });

        it('takes no change, removal or row from another workspace', async () => {
            const where = { tenantId: sides.a.tenantId };
            expect(await runInPmContext(ctxB, (db) => delegateOf(db, t.delegate).updateMany({ where, data: t.update }))).toEqual({ count: 0 });
            await expect(runInPmContext(ctxB, (db) => delegateOf(db, t.delegate).create({ data: t.insert(sides.a) }))).rejects.toThrow();
            const remove = runInPmContext(ctxB, (db) => delegateOf(db, t.delegate).deleteMany({ where: t.deletable ? where : { tenantId: sides.b.tenantId } }));
            // The record of what an import did is never deleted, by its own workspace either.
            if (t.deletable) expect(await remove).toEqual({ count: 0 });
            else await expect(remove).rejects.toThrow(/permission denied/i);
        });
    });

    it("a row never points at another workspace's import (raw client, no policy)", async () => {
        const mixed = { ...sides.b, importId: sides.a.importId };
        await expect(delegateOf(prisma, 'importStagedEntity').create({ data: stagedRow(mixed) })).rejects.toThrow();
        await expect(delegateOf(prisma, 'importPersonMatch').create({ data: personRow(mixed) })).rejects.toThrow();
    });

    it('the CHECKs refuse plain text, a failure without its code, an end without its time and a person half matched', async () => {
        const b = sides.b;
        const refusals: Array<[string, Record<string, unknown>]> = [
            ['workImport', { ...importRow(b), scopeEncrypted: 'plain' }],
            ['workImport', { ...importRow(b), status: 'FAILED' }],
            ['workImport', { ...importRow(b), failureCode: 'IMPORTER_GONE' }],
            ['workImport', { ...importRow(b), status: 'COMPLETED' }],
            ['workImport', { ...importRow(b), csvFileId: '../../etc/passwd' }],
            ['importStagedEntity', { ...stagedRow(b), payloadEncrypted: 'plain' }],
            ['importStagedEntity', { ...stagedRow(b), outcomeCode: 'a sentence' }],
            ['importedEntity', { ...entityRow(b), sourceEntityId: '' }],
            ['importPersonMatch', { ...personRow(b), basis: 'CHOSEN' }],
            ['importPersonMatch', { ...personRow(b), matchedUserId: b.userId }],
            ['importPersonMatch', { ...personRow(b), displayNameEncrypted: 'Ana' }],
        ];
        const answers = await Promise.all(refusals.map(([delegate, data]) => delegateOf(prisma, delegate).create({ data }).then(() => 'written', (err: Error) => (/violates check constraint|23514/.test(err.message) ? 'refused' : err.message))));
        expect(answers).toEqual(refusals.map(() => 'refused'));
    });

    it('holds one import in progress a workspace, and one record of a source thing', async () => {
        const b = sides.b;
        const running = (await delegateOf(prisma, 'workImport').create({ data: { ...importRow(b), status: 'CHECKING' } })) as { id: string };
        const [other] = await Promise.all(['IMPORTING'].map((status) => delegateOf(prisma, 'workImport').create({ data: { ...importRow(b), status } }).then(() => 'written', () => 'refused')));
        expect(other).toBe('refused');
        await prisma.workImport.delete({ where: { id: running.id } });
        await expect(delegateOf(prisma, 'importedEntity').create({ data: entityRow(b, 'line:0') })).rejects.toThrow();
    });

    it('both import bells are offered in the bell alone', async () => {
        const row = (type: string, emailDelivery: string) => ({ tenantId: sides.b.tenantId, userId: sides.b.userId, type, inApp: true, emailDelivery });
        await expect(delegateOf(prisma, 'pmNotificationPreference').create({ data: row('PM_IMPORT_COMPLETED', 'DAILY') })).rejects.toThrow();
        await expect(delegateOf(prisma, 'pmNotificationPreference').create({ data: row('PM_IMPORT_FAILED', 'OFF') })).resolves.toMatchObject({ emailDelivery: 'OFF' });
    });
});
