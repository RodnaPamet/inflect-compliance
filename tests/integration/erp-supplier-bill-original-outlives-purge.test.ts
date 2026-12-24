/**
 * A departed company's supplier invoices stay with its books.
 *
 * The books are kept ten years after a workspace is purged, and the documents
 * behind them with it (owner decision, 2026-12-22). Against the real database,
 * the real purge and the local storage provider: the original of a supplier
 * bill is still stored, intact and findable from the retained bill alone, while
 * every other file of the workspace is gone, on the first run and on the next.
 */
import { createHash, randomUUID } from 'crypto';
import type { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld } from '../helpers/erp-ledger-fixture';
import { createErpBook } from '@/app-layer/usecases/erp/books';
import { createErpSupplier } from '@/app-layer/usecases/erp/master-records';
import { captureErpSupplierBill } from '@/app-layer/usecases/erp/supplier-bills';
import { purgeSoftDeletedTenants } from '@/app-layer/usecases/tenant-purge';
import { buildTenantObjectKey, getStorageProvider } from '@/lib/storage';

jest.mock('@/lib/storage/av-scan', () => ({
    ...jest.requireActual('@/lib/storage/av-scan'),
    scanBuffer: async () => ({ status: 'CLEAN', engine: 'test', durationMs: 1 }),
}));

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);
const w = ledgerWorld(prisma, 'erpk');
const storage = getStorageProvider();
const exists = (key: string) => storage.head(key).then(() => true, () => false);

async function stored(key: string): Promise<Buffer> {
    const chunks: Buffer[] = [];
    for await (const chunk of storage.readStream(key)) chunks.push(Buffer.from(chunk as Buffer));
    return Buffer.concat(chunks);
}

let originalKey = '';

beforeAll(() => w.setUp());

afterAll(async () => {
    if (originalKey) await storage.delete(originalKey);
    await w.tearDown([(q) => prisma.erpSupplierBill.deleteMany(q), (q) => prisma.fileRecord.deleteMany(q)]);
    await prisma.$disconnect();
});

test('the purge removes every other file and leaves the original with its bill', async () => {
    const clerk = await w.ctxOf(w.T1, 'clerk');
    const book = await createErpBook(clerk, { code: 'KEEP', entityLabel: 'Synthetic Ltd', taxpayerId: '123456780', openingPeriod: '2026-01' });
    const supplier = await createErpSupplier(clerk, { legalName: 'Seller EOOD', countryCode: 'BG' });
    const bytes = Buffer.from('NUMBER: KEEP-1 @9900\nTOTAL: 120.00 @9600\n', 'utf8');
    const { bill } = await captureErpSupplierBill(clerk, {
        bookId: book.id, supplierId: supplier.id, commandId: `keep-${randomUUID()}`, mimeType: 'text/plain', bytes,
    });
    const other = buildTenantObjectKey(w.T1, 'exports', 'pack.json');
    await storage.write(other, Buffer.from('{}'));
    const { fileRecordId, fileStorageKey } = await prisma.erpSupplierBill.findUniqueOrThrow({ where: { id: bill.id } });
    originalKey = fileStorageKey;

    await prisma.tenant.update({ where: { id: w.T1 }, data: { deletedAt: new Date() } });
    // The second run is the daily one, which selects the tombstone again.
    for (const run of [1, 2]) {
        await purgeSoftDeletedTenants({ tenantId: w.T1 });
        expect([run, await exists(other)]).toEqual([run, false]);
        expect(await prisma.fileRecord.findUnique({ where: { id: fileRecordId } })).toBeNull();
        const kept = await prisma.erpSupplierBill.findUniqueOrThrow({ where: { id: bill.id } });
        const original = await stored(kept.fileStorageKey);
        expect(createHash('sha256').update(original).digest('hex')).toBe(kept.fileSha256);
        expect(original.equals(bytes)).toBe(true);
    }
});
