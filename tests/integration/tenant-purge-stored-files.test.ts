/**
 * A purged workspace takes its stored files with it, against a real database
 * and the local storage provider.
 *
 *   - every object under the workspace's own prefix goes, whether or not a
 *     `FileRecord` names it, and an object of a workspace whose id merely
 *     begins with the same characters stays;
 *   - a dry run, and a purge whose transaction rolls back, delete nothing;
 *   - an object that could not be deleted is deleted by the next daily run,
 *     which reads the tombstone again although no row is left to name it;
 *   - a workspace purged before this existed, with no row left, loses the files
 *     it left behind on the first run.
 */
import type { PrismaClient } from '@prisma/client';

import { prismaTestClient } from '../helpers/db';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { purgeSoftDeletedTenants } from '@/app-layer/usecases/tenant-purge';
import { buildTenantObjectKey, getProviderByName, type StorageDomain } from '@/lib/storage';

const prisma: PrismaClient = prismaTestClient();
const GONE = 'tpsf-1';
const NEIGHBOUR = 'tpsf-10';
const TENANTS = [GONE, NEIGHBOUR];
const EMAIL = 'uploader@tpsf.test';
const storage = getProviderByName('local');
const DAY = 86_400_000;
const NOW = new Date('2027-01-05T00:00:00Z');
/** Ten days past its 90 days of grace. */
const DELETED_AT = new Date(NOW.getTime() - 100 * DAY);
let uploaderId = '';

async function stored(tenantId: string, domain: StorageDomain, name: string): Promise<string> {
    const key = buildTenantObjectKey(tenantId, domain, name);
    await storage.write(key, Buffer.from(name));
    return key;
}

async function storedWithRecord(tenantId: string, name: string): Promise<string> {
    const pathKey = await stored(tenantId, 'evidence', name);
    await prisma.fileRecord.create({
        data: {
            tenantId, pathKey, originalName: name, mimeType: 'text/plain', sizeBytes: name.length,
            sha256: `${tenantId}-${name}`, status: 'STORED', storageProvider: 'local', domain: 'evidence',
            uploadedByUserId: uploaderId,
        },
    });
    return pathKey;
}

const exists = (key: string) => storage.head(key).then(() => true, () => false);
const recordCount = (tenantId: string) => prisma.fileRecord.count({ where: { tenantId } });

async function dropRollbackTrigger() {
    await prisma.$executeRawUnsafe('DROP TRIGGER IF EXISTS tpsf_refuse ON "FileRecord"');
    await prisma.$executeRawUnsafe('DROP FUNCTION IF EXISTS tpsf_refuse()');
}

async function clear() {
    await dropRollbackTrigger();
    for (const tenantId of TENANTS) {
        await prisma.$executeRawUnsafe('DELETE FROM "FileRecord" WHERE "tenantId" = $1', tenantId);
    }
    await deleteAuditRowsForTenants(prisma, TENANTS);
    await prisma.$executeRawUnsafe('DELETE FROM "Tenant" WHERE "id" = ANY($1::text[])', TENANTS);
    for (const id of TENANTS) await storage.deletePrefix(`tenants/${id}/`);
}

beforeAll(async () => {
    await prisma.user.deleteMany({ where: { emailHash: hashForLookup(EMAIL) } });
    uploaderId = (await prisma.user.create({ data: { email: EMAIL, emailHash: hashForLookup(EMAIL) } })).id;
});

beforeEach(async () => {
    await clear();
    for (const id of TENANTS) await prisma.tenant.create({ data: { id, name: id, slug: id } });
});

afterEach(() => jest.restoreAllMocks());

afterAll(async () => {
    await clear();
    await prisma.user.deleteMany({ where: { id: uploaderId } });
    await prisma.$disconnect();
});

describe('a purged workspace takes its stored files with it', () => {
    it('deletes every object under its prefix and none of a neighbouring workspace', async () => {
        const upload = await storedWithRecord(GONE, 'upload.txt');
        const generated = await stored(GONE, 'exports', 'pack.json');
        const report = await stored(GONE, 'reports', 'report.pdf');
        const neighbour = await storedWithRecord(NEIGHBOUR, 'kept.txt');

        await purgeSoftDeletedTenants({ tenantId: GONE });

        expect(await recordCount(GONE)).toBe(0);
        expect([await exists(upload), await exists(generated), await exists(report)]).toEqual([false, false, false]);
        expect(await exists(neighbour)).toBe(true);
        expect(await recordCount(NEIGHBOUR)).toBe(1);
    });

    it('deletes nothing on a dry run', async () => {
        const upload = await storedWithRecord(GONE, 'upload.txt');
        await purgeSoftDeletedTenants({ tenantId: GONE, dryRun: true });
        expect(await exists(upload)).toBe(true);
        expect(await recordCount(GONE)).toBe(1);
    });

    it('deletes nothing when the transaction rolls back', async () => {
        const upload = await storedWithRecord(GONE, 'upload.txt');
        await prisma.$executeRawUnsafe(
            `CREATE FUNCTION tpsf_refuse() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'refused for the test'; END $$`,
        );
        await prisma.$executeRawUnsafe(
            `CREATE TRIGGER tpsf_refuse BEFORE DELETE ON "FileRecord" FOR EACH ROW WHEN (OLD."tenantId" = '${GONE}') EXECUTE FUNCTION tpsf_refuse()`,
        );

        await expect(purgeSoftDeletedTenants({ tenantId: GONE })).rejects.toThrow('refused for the test');

        expect(await exists(upload)).toBe(true);
        expect(await recordCount(GONE)).toBe(1);
        await dropRollbackTrigger();
    });

    it('deletes on the next daily run what a failed run left behind', async () => {
        const upload = await storedWithRecord(GONE, 'upload.txt');
        await prisma.tenant.update({ where: { id: GONE }, data: { deletedAt: DELETED_AT } });
        const down = jest.spyOn(storage, 'deletePrefix').mockRejectedValue(new Error('storage unavailable'));

        const first = (await purgeSoftDeletedTenants({ now: NOW })).find((r) => r.tenantId === GONE);
        expect(first?.storage?.failed).toBeGreaterThan(0);
        expect(await recordCount(GONE)).toBe(0);
        expect(await exists(upload)).toBe(true);

        down.mockRestore();
        const second = (await purgeSoftDeletedTenants({ now: NOW })).find((r) => r.tenantId === GONE);
        expect(second?.storage).toEqual({ deleted: 1, failed: 0 });
        expect(await exists(upload)).toBe(false);
    });

    it('deletes what a workspace purged long ago left behind, although it has no row to purge', async () => {
        const leftBehind = await stored(GONE, 'evidence', 'left-behind.txt');
        await prisma.tenant.update({ where: { id: GONE }, data: { deletedAt: new Date('2026-01-01T00:00:00Z') } });

        const result = (await purgeSoftDeletedTenants({ now: NOW })).find((r) => r.tenantId === GONE);

        expect(result).toMatchObject({ totalRows: 0, storage: { deleted: 1, failed: 0 } });
        expect(await exists(leftBehind)).toBe(false);
    });

    it('leaves a workspace restored while an earlier one was being purged', async () => {
        const uploads = new Map([
            [GONE, await storedWithRecord(GONE, 'upload.txt')],
            [NEIGHBOUR, await storedWithRecord(NEIGHBOUR, 'upload.txt')],
        ]);
        await prisma.tenant.updateMany({
            where: { id: { in: TENANTS } },
            data: { deletedAt: DELETED_AT },
        });
        // Whichever goes first, the other is restored while its files go.
        const real = storage.deletePrefix.bind(storage);
        let restored = '';
        jest.spyOn(storage, 'deletePrefix').mockImplementation(async (prefix) => {
            const first = TENANTS.find((id) => prefix === `tenants/${id}/`);
            if (first && !restored) {
                restored = first === GONE ? NEIGHBOUR : GONE;
                await prisma.tenant.update({ where: { id: restored }, data: { deletedAt: null } });
            }
            return real(prefix);
        });

        const purged = (await purgeSoftDeletedTenants({ now: NOW })).map((r) => r.tenantId);

        expect(TENANTS).toContain(restored);
        expect(purged).not.toContain(restored);
        expect(await recordCount(restored)).toBe(1);
        expect(await exists(uploads.get(restored)!)).toBe(true);
    });
});
