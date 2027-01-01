/**
 * What the stock is worth, in ERP's owner export (#6956): every record of the valuing, the exports
 * made for an auditor, and the files of the approved ones, over the real database and real stored
 * files. The rest of the export is in `erp-owner-export.test.ts`.
 */
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const mockRoot = mkdtempSync(join(tmpdir(), 'erp-owner-export-'));
process.env.STORAGE_PROVIDER = 'local';
process.env.FILE_STORAGE_ROOT = mockRoot;

import type { PrismaClient } from '@prisma/client';

import { prismaTestClient } from '../helpers/db';
import { costingWorld, sofiaToday, type CostingWorld } from '../helpers/erp-costing-fixture';
import { ledgerWorld } from '../helpers/erp-ledger-fixture';
import { stockCommand, type StockWarehouse } from '../helpers/erp-stock-fixture';
import { approveErpStockExport, prepareErpStockExport, withdrawErpStockExport } from '@/app-layer/usecases/erp/costing/exports';
import { buildErpStockExport } from '@/app-layer/usecases/erp/costing/exports-build';
import { assignErpItemCostClass, createErpCostClass } from '@/app-layer/usecases/erp/costing/setup';
import { exportModuleFile, exportModuleRecordsPage } from '@/app-layer/usecases/module-owner-export';
import type { ErpExportKind } from '@/lib/modules/erp/exports';

jest.mock('@/lib/erp/stock-brake', () => ({ ERP_STOCK_WRITES_ACTIVE: true }));
jest.mock('@/lib/erp/posting-brake', () => ({ ERP_POSTING_ACTIVE: true }));
jest.mock('@/lib/erp/costing-brake', () => ({ ERP_STOCK_COSTING_ACTIVE: true, ERP_STOCK_EXPORT_ACTIVE: true }));
jest.mock('@/lib/storage/av-scan', () => ({
    ...jest.requireActual('@/lib/storage/av-scan'),
    scanBuffer: async () => ({ status: 'CLEAN', engine: 'test', durationMs: 1 }),
}));
jest.setTimeout(180_000);

const prisma: PrismaClient = prismaTestClient();
const world = ledgerWorld(prisma, 'erpstockout', { explicitT1: true });
type Row = Record<string, unknown> & { record: string; id: string };
const sha256 = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');
let c: CostingWorld;
let w: StockWarehouse;

beforeAll(async () => {
    await world.setUp();
    c = await costingWorld(prisma, world);
    await c.policy();
    w = await c.warehouse();
});
afterAll(async () => {
    await c?.tearDown();
    await prisma.$disconnect();
    rmSync(mockRoot, { recursive: true, force: true });
});

/** Every row of a kind, as an Owner without any restricted access takes it. */
async function taken(kind: ErpExportKind): Promise<Row[]> {
    const rows: Row[] = [];
    let cursor: string | null = null;
    do {
        const page = await exportModuleRecordsPage(c.owner, 'ERP', kind, cursor);
        rows.push(...(page.rows as Row[]));
        cursor = page.nextCursor;
    } while (cursor !== null);
    return rows;
}
const of = (rows: readonly Row[], record: string) => rows.filter((r) => r.record === record);

/** An audit export of today, its files built and approved by another person. */
async function auditExport() {
    const day = sofiaToday();
    const opened = await prepareErpStockExport(c.owner, c.bookId, {
        commandId: stockCommand(), startsOn: day, endsOn: day, warehouseIds: [w.id], auditRef: 'AUDIT-1', clientRef: 'CLIENT-1', requestRef: 'REQ-1',
    });
    const built = await buildErpStockExport(c.owner, opened.id);
    return approveErpStockExport(c.controller, built.id, { expectedVersion: built.version, manifestSha256: built.manifestSha256 as string });
}

describe('what the stock is worth', () => {
    it('goes out with every record it was worked out from', async () => {
        const item = await c.stock.item();
        const cls = await createErpCostClass(c.owner, { code: 'FIFO', label: 'Oldest first' });
        await c.policy({ costClassId: cls.id, costMethod: 'FIFO' });
        await assignErpItemCostClass(c.owner, cls.id, { itemIds: [item.id] });
        const first = await c.received(w, item.id, '2', '10');
        await c.received(w, item.id, '2', '20');
        await c.run();
        await c.adjust({ kind: 'LANDED_COST', causeCode: 'FREIGHT', amount: '4.00', shareBasis: 'VALUE', lines: [{ targetId: first.lineId }], otherAccount: '6021' });
        await c.sold(w, item.id, '3');
        await c.run();

        const rows = await taken('stock-value');
        const mine = { where: { tenantId: c.owner.tenantId } };
        const counted = {
            'cost-class': await prisma.erpCostClass.count(mine),
            'item-cost-class': await prisma.erpItemCostClass.count(mine),
            'warehouse-book': await prisma.erpWarehouseBook.count(mine),
            'cost-policy': await prisma.erpCostPolicy.count(mine),
            'value-pool': await prisma.erpValuePool.count(mine),
            'value-entry': await prisma.erpValueEntry.count(mine),
            'cost-layer': await prisma.erpCostLayer.count(mine),
            'cost-hold': await prisma.erpCostHold.count(mine),
            'cost-adjustment': await prisma.erpCostAdjustment.count(mine),
            'value-batch': await prisma.erpValueBatch.count(mine),
        };
        expect(Object.fromEntries(Object.keys(counted).map((record) => [record, of(rows, record).length]))).toEqual(counted);
        for (const record of ['cost-class', 'item-cost-class', 'warehouse-book', 'value-pool', 'cost-layer', 'cost-adjustment', 'value-batch']) expect([record, of(rows, record).length > 0]).toEqual([record, true]);

        // The file alone explains the figure: the entries of an item add up to what its stock is worth.
        const pool = of(rows, 'value-pool').find((p) => p.itemId === item.id)!;
        const entries = of(rows, 'value-entry').filter((e) => e.poolId === pool.id);
        expect(entries.map((e) => e.effect).sort()).toEqual(['ISSUE', 'LANDED_COST', 'RECEIPT', 'RECEIPT']);
        expect(pool).toMatchObject({ quantity: '1', valueMinor: 2000, lastEntryDay: sofiaToday() });
        expect(entries.reduce((sum, e) => sum + (e.valueDeltaMinor as number), 0)).toBe(2000);
        const lines = entries.flatMap((e) => e.lines as { amountMinor: number }[]);
        expect([lines.length, lines.reduce((sum, l) => sum + l.amountMinor, 0)]).toEqual([await prisma.erpValueEntryLine.count({ where: { entry: { poolId: pool.id } } }), 0]);
        // Oldest first: the sale took all of the first layer and one piece of the second.
        const sale = entries.find((e) => e.effect === 'ISSUE')!;
        expect((sale.moves as { quantityDelta: string }[]).map((m) => m.quantityDelta).sort()).toEqual(['-1', '-2']);
        expect(of(rows, 'cost-adjustment')[0]).toMatchObject({ adjustmentKind: 'LANDED_COST', adjustmentDay: sofiaToday(), amountMinor: 400, lines: [{ targetKind: 'RECEIPT', amountMinor: 400 }] });
    });
});

describe('an audit export', () => {
    it('goes out with its manifest as it was hashed and each file as it is stored, until it is withdrawn', async () => {
        const approved = await auditExport();
        const rows = await taken('documents');
        const [record] = of(rows, 'stock-export').filter((r) => r.id === approved.id);
        expect(record).toMatchObject({ exportStatus: 'APPROVED', startsOn: sofiaToday(), warehouseIds: [w.id], manifestSha256: approved.manifestSha256 });
        expect(sha256(record!.manifestText as string)).toBe(approved.manifestSha256);
        expect(record).not.toHaveProperty('progressJson');

        const files = of(rows, 'stock-export-file').filter((r) => r.exportId === approved.id);
        expect(files.map((f) => f.fileKind).sort()).toEqual(approved.files.map((f) => f.kind).sort());
        for (const file of files) {
            const handed = await exportModuleFile(c.owner, 'ERP', file.id);
            if (handed.kind !== 'stream') throw new Error('no bytes');
            const chunks: Uint8Array[] = [];
            for await (const chunk of handed.body) chunks.push(Buffer.from(chunk as Uint8Array));
            const bytes = Buffer.concat(chunks);
            expect([sha256(bytes), bytes.length, handed.byteCount]).toEqual([file.contentSha256, file.byteLength, file.byteLength]);
            expect(handed.fileName).toBe(`${approved.exportCode}-${file.exportFileName as string}`);
            expect(file.storedFile).toEqual({ fileName: handed.fileName, byteCount: file.byteLength, check: 'CLEAN' });
        }

        // On its page a withdrawn export gives out no file any more, and neither does this.
        await withdrawErpStockExport(c.controller, approved.id, { expectedVersion: approved.version, closedCode: 'WRONG_AMOUNT' });
        const after = of(await taken('documents'), 'stock-export-file').filter((r) => r.exportId === approved.id);
        expect(after.map((f) => [f.contentSha256, f.storedFile])).toEqual(files.map((f) => [f.contentSha256, null]));
        await expect(exportModuleFile(c.owner, 'ERP', files[0]!.id)).rejects.toMatchObject({ status: 404 });
    });
});
