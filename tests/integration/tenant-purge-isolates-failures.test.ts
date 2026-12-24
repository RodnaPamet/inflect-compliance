/**
 * One workspace that cannot be purged does not hold the others, against a real
 * database.
 *
 *   - the workspaces after it are purged in the same run, the run then ends as
 *     failed, and the log names the workspace and a code, never the error's own
 *     text (a database message can quote a row's values);
 *   - a workspace that takes longer than an ordinary request's transaction is
 *     purged, not refused every day;
 *   - one that outruns the purge's own limit keeps every row and every file,
 *     and the next run purges it.
 */
import type { PrismaClient } from '@prisma/client';

import { prismaTestClient } from '../helpers/db';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { logger } from '@/lib/observability/logger';
import { executorRegistry } from '@/app-layer/jobs/executor-registry';
import { purgeSoftDeletedTenants, TENANT_PURGE_TX_TIMEOUT_MS } from '@/app-layer/usecases/tenant-purge';
import { buildTenantObjectKey, getProviderByName } from '@/lib/storage';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);

const STUCK = 'tpif-1-stuck';
const LATER = 'tpif-2-later';
const TENANTS = [STUCK, LATER];
const EMAIL = 'uploader@tpif.test';
const SECRET_TEXT = 'person@tpif.test';
const storage = getProviderByName('local');
const DAY = 86_400_000;
let uploaderId = '';

/** Every delete of one workspace's rows in these tables runs this first. */
async function beforeDelete(tenantId: string, body: string, tables: string[] = ['FileRecord']) {
    await prisma.$executeRawUnsafe(
        `CREATE FUNCTION tpif_hold() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN ${body}; RETURN OLD; END $$`,
    );
    for (const table of tables) {
        await prisma.$executeRawUnsafe(
            `CREATE TRIGGER tpif_hold BEFORE DELETE ON "${table}" FOR EACH ROW WHEN (OLD."tenantId" = '${tenantId}') EXECUTE FUNCTION tpif_hold()`,
        );
    }
}
async function release() {
    await prisma.$executeRawUnsafe('DROP FUNCTION IF EXISTS tpif_hold() CASCADE');
}

async function clear() {
    await release();
    for (const tenantId of TENANTS) {
        await prisma.$executeRawUnsafe('DELETE FROM "FileRecord" WHERE "tenantId" = $1', tenantId);
        await prisma.$executeRawUnsafe('DELETE FROM "Risk" WHERE "tenantId" = $1', tenantId);
    }
    await deleteAuditRowsForTenants(prisma, TENANTS);
    await prisma.$executeRawUnsafe('DELETE FROM "Tenant" WHERE "id" = ANY($1::text[])', TENANTS);
    for (const id of TENANTS) await storage.deletePrefix(`tenants/${id}/`);
}

/** What the workspace still holds: a register row, a file row and its bytes. */
async function left(tenantId: string) {
    const files = await prisma.fileRecord.findMany({ where: { tenantId }, select: { pathKey: true } });
    return { risks: await prisma.risk.count({ where: { tenantId } }), files: files.length };
}
const exists = (key: string) => storage.head(key).then(() => true, () => false);
const keys = new Map<string, string>();

beforeAll(async () => {
    await prisma.user.deleteMany({ where: { emailHash: hashForLookup(EMAIL) } });
    uploaderId = (await prisma.user.create({ data: { email: EMAIL, emailHash: hashForLookup(EMAIL) } })).id;
});

beforeEach(async () => {
    await clear();
    // In this order: the run reads them oldest deletion first.
    for (const [i, id] of TENANTS.entries()) {
        await prisma.tenant.create({
            data: { id, name: id, slug: id, deletedAt: new Date(Date.now() - (200 - i) * DAY) },
        });
        await prisma.risk.create({ data: { tenantId: id, title: 'A risk' } });
        const pathKey = buildTenantObjectKey(id, 'evidence', 'upload.txt');
        await storage.write(pathKey, Buffer.from('bytes'));
        await prisma.fileRecord.create({
            data: {
                tenantId: id, pathKey, originalName: 'upload.txt', mimeType: 'text/plain', sizeBytes: 5,
                sha256: `sha-${id}`, status: 'STORED', storageProvider: 'local', domain: 'evidence',
                uploadedByUserId: uploaderId,
            },
        });
        keys.set(id, pathKey);
    }
});

afterEach(async () => {
    jest.restoreAllMocks();
    await release();
});

afterAll(async () => {
    await clear();
    await prisma.user.deleteMany({ where: { id: uploaderId } });
    await prisma.$disconnect();
});

describe('one workspace that cannot be purged', () => {
    it('keeps its data, and the ones after it are purged; the run fails and says how many', async () => {
        await beforeDelete(STUCK, `RAISE EXCEPTION 'held by ${SECRET_TEXT}'`);
        const logged = jest.spyOn(logger, 'error');

        await expect(purgeSoftDeletedTenants()).rejects.toThrow(/^1 of \d+ deleted workspaces could not be purged/);

        expect(await left(STUCK)).toEqual({ risks: 1, files: 1 });
        expect(await exists(keys.get(STUCK)!)).toBe(true);
        expect(await left(LATER)).toEqual({ risks: 0, files: 0 });

        const entry = logged.mock.calls.find(([message]) => message.startsWith('tenant purge failed'));
        expect(entry?.[1]).toMatchObject({ component: 'tenant-purge', tenantId: STUCK, table: 'FileRecord', code: 'P0001' });
        expect(JSON.stringify(logged.mock.calls)).not.toContain(SECRET_TEXT);
    });

    it('makes the daily job end as failed once the others are done', async () => {
        await beforeDelete(STUCK, `RAISE EXCEPTION 'held by ${SECRET_TEXT}'`);

        const result = await executorRegistry.execute('data-lifecycle', {});

        expect(result.success).toBe(false);
        expect(result.errorMessage).toMatch(/could not be purged/);
        expect(result.errorMessage).not.toContain(SECRET_TEXT);
        expect(await left(STUCK)).toEqual({ risks: 1, files: 1 });
        expect(await left(LATER)).toEqual({ risks: 0, files: 0 });

        await release();
        expect((await executorRegistry.execute('data-lifecycle', {})).success).toBe(true);
        expect(await left(STUCK)).toEqual({ risks: 0, files: 0 });
    });

    it('asked for by id, says why', async () => {
        await beforeDelete(STUCK, `RAISE EXCEPTION 'refused for the test'`);
        await expect(purgeSoftDeletedTenants({ tenantId: STUCK })).rejects.toThrow('refused for the test');
        expect(await left(STUCK)).toEqual({ risks: 1, files: 1 });
    });
});

describe('a workspace that takes long to purge', () => {
    it('is purged although it outlasts an ordinary transaction', async () => {
        expect(TENANT_PURGE_TX_TIMEOUT_MS).toBeGreaterThan(60_000);
        await beforeDelete(STUCK, 'PERFORM pg_sleep(6)');
        const purged = (await purgeSoftDeletedTenants()).map((r) => r.tenantId);
        expect(purged).toEqual(expect.arrayContaining(TENANTS));
        expect(await left(STUCK)).toEqual({ risks: 0, files: 0 });
    });

    it.each([
        ['in many statements', 'PERFORM pg_sleep(2.5)', ['Risk', 'FileRecord']],
        ['in one statement that does not return', 'PERFORM pg_sleep(120)', ['FileRecord']],
    ])('keeps every row and file when it outruns the limit %s, and the next run purges it', async (_how, body, tables) => {
        await beforeDelete(STUCK, body, tables);

        const started = Date.now();
        await expect(purgeSoftDeletedTenants({ txTimeoutMs: 4_000 })).rejects.toThrow(/could not be purged/);
        expect(Date.now() - started).toBeLessThan(60_000);
        expect(await left(STUCK)).toEqual({ risks: 1, files: 1 });
        expect(await exists(keys.get(STUCK)!)).toBe(true);
        expect(await left(LATER)).toEqual({ risks: 0, files: 0 });

        await release();
        await purgeSoftDeletedTenants();
        expect(await left(STUCK)).toEqual({ risks: 0, files: 0 });
    });
});
