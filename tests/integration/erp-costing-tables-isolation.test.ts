/**
 * P26 — NO WORKSPACE READS ANOTHER'S STOCK VALUE (Inflect Business), against
 * the real database with row-level security live: how stock is costed, what it
 * is worth, what somebody stated about it and what an auditor was given, all
 * seventeen tables. One row of each is written for the first workspace; the
 * second one, through its own context, sees none, changes none and writes none
 * in the first one's name, and the first one itself sees none once ERP is not
 * held.
 */
import { Prisma, type PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld } from '../helpers/erp-ledger-fixture';
import { runInTenantContext } from '@/lib/db-context';

const prisma: PrismaClient = prismaTestClient();
const w = ledgerWorld(prisma, 'erpciso', { explicitT1: true });

/** The rows, parents first. A row's id is its own table's name. */
function rows(tenantId: string, a: string, b: string): Array<[string, Record<string, unknown>]> {
    const at = new Date('2026-02-01T00:00:00Z');
    const id = (table: string) => `${table}-${tenantId}`;
    const base = (table: string) => ({ id: id(table), tenantId });
    const book = { bookId: 'book-1' };
    const place = { warehouseId: 'warehouse-1', itemId: 'item-1' };
    const command = (table: string) => ({ commandId: `cmd-${table}`, commandHash: 'h' });
    const hash = 'a'.repeat(64);
    return [
        ['ErpCostClass', { ...base('ErpCostClass'), code: 'GOODS', label: 'Goods', createdByUserId: a }],
        ['ErpItemCostClass', { ...base('ErpItemCostClass'), itemId: 'item-1', costClassId: id('ErpCostClass'), assignedByUserId: a }],
        ['ErpWarehouseBook', { ...base('ErpWarehouseBook'), ...book, warehouseId: 'warehouse-1', warehouseCode: 'W1', startAfterNumber: 0, openingDay: at, openingCount: 0, assignedByUserId: a }],
        ['ErpCostPolicy', { ...base('ErpCostPolicy'), ...book, ...command('ErpCostPolicy'), revision: 1, effectiveFrom: at, costMethod: 'FIFO', inventoryAccount: '304', costOfSalesAccount: '702', receivedAccount: '4012', gainAccount: '709', lossAccount: '609', writeDownAccount: '608', contentHash: hash, policyStatus: 'APPROVED', preparedByUserId: a, decidedByUserId: b, decidedAt: at }],
        ['ErpCostingState', { ...base('ErpCostingState'), ...book }],
        ['ErpValuePool', { ...base('ErpValuePool'), ...book, ...place, policyId: id('ErpCostPolicy'), costMethod: 'FIFO', quantity: '6', valueMinor: 36000 }],
        ['ErpValueEntry', { ...base('ErpValueEntry'), ...book, ...place, entryNo: 1, poolId: id('ErpValuePool'), policyId: id('ErpCostPolicy'), effect: 'RECEIPT', quantityDelta: '6', valueDeltaMinor: 36000, quantityAfter: '6', valueAfterMinor: 36000, entryDay: at, occurredDay: at, movementLineId: 'line-1', movementNumber: 1 }],
        ['ErpValueEntryLine', { ...base('ErpValueEntryLine'), entryId: id('ErpValueEntry'), lineNo: 1, accountRole: 'INVENTORY', accountCode: '304', amountMinor: 36000 }],
        ['ErpCostLayer', { ...base('ErpCostLayer'), poolId: id('ErpValuePool'), layerNo: 1, originEntryId: id('ErpValueEntry'), acquiredDay: at, quantity: '6', valueMinor: 36000 }],
        ['ErpCostLayerMove', { ...base('ErpCostLayerMove'), layerId: id('ErpCostLayer'), entryId: id('ErpValueEntry'), quantityDelta: '6', valueDeltaMinor: 36000 }],
        ['ErpCostHold', { ...base('ErpCostHold'), ...book, ...place, movementNumber: 0, lineNo: 1, quantity: '6', occurredDay: at, holdCode: 'OPENING_COST' }],
        ['ErpCostAdjustment', { ...base('ErpCostAdjustment'), ...book, ...command('ErpCostAdjustment'), adjustmentNo: 1, adjustmentKind: 'STATED_COST', adjustmentDay: at, amountMinor: 36000, causeCode: 'OPENING_BALANCE', evidenceReference: 'INV-1', contentHash: hash, preparedByUserId: a }],
        ['ErpCostAdjustmentLine', { ...base('ErpCostAdjustmentLine'), adjustmentId: id('ErpCostAdjustment'), lineNo: 1, targetKind: 'HOLD', targetId: id('ErpCostHold'), amountMinor: 36000 }],
        ['ErpValueBatch', { ...base('ErpValueBatch'), ...book, batchNo: 1, entryDay: at, entryCount: 1, fromEntryNo: 1, toEntryNo: 1, totalsJson: [], contentHash: hash, startedByUserId: a }],
        ['ErpStockExport', { ...base('ErpStockExport'), ...book, ...command('ErpStockExport'), exportNumber: 1, seriesId: id('ErpStockExport'), revision: 1, startsOn: at, endsOn: at, warehouseIds: ['warehouse-1'], throughEntryNo: 1, ledgerThroughNo: 1, progressJson: {}, preparedByUserId: a }],
        ['ErpStockExportFile', { ...base('ErpStockExportFile'), exportId: id('ErpStockExport'), fileKind: 'stock', exportFileName: 'stock.csv', rowCount: 1, controlsJson: {}, contentSha256: hash, byteLength: 3, fileStorageKey: 'key-1' }],
        ['ErpStockExportPart', { ...base('ErpStockExportPart'), exportId: id('ErpStockExport'), fileKind: 'stock', partNo: 1, rowCount: 1, partSha256: hash, partCsv: 'a' }],
    ];
}

type Delegate = {
    create(args: { data: Record<string, unknown> }): Promise<unknown>;
    count(args?: { where: Record<string, unknown> }): Promise<number>;
    updateMany(args: { where: Record<string, unknown>; data: Record<string, unknown> }): Promise<{ count: number }>;
    deleteMany(args: { where: Record<string, unknown> }): Promise<unknown>;
};
const of = (db: object, table: string) => (db as Record<string, Delegate>)[table[0].toLowerCase() + table.slice(1)];
const TABLES = rows('t', 'a', 'b').map(([table]) => table);

beforeAll(async () => {
    await w.setUp();
    await prisma.$transaction(async (tx) => {
        // The subject is who reads a row, not how one comes to be.
        await tx.$executeRaw`SET LOCAL session_replication_role = replica`;
        for (const [table, data] of rows(w.T1, w.user.owner, w.user.controller)) await of(tx, table).create({ data });
    });
});

afterAll(async () => {
    await w.tearDown([...TABLES].reverse().map((table) => (q) => of(prisma, table).deleteMany(q)));
    await prisma.$disconnect();
});

describe('the tables of stock value, between two workspaces (P26)', () => {
    it('covers every table the migration makes', async () => {
        const declared = await prisma.$queryRaw<Array<{ t: string }>>`
            SELECT table_name AS t FROM information_schema.tables WHERE table_schema = 'public'
              AND (table_name LIKE 'ErpCosting%' OR table_name LIKE 'ErpValue%' OR table_name LIKE 'ErpStockExport%'
                OR (table_name LIKE 'ErpCost%' AND table_name <> 'ErpCostEvent') OR table_name IN ('ErpItemCostClass', 'ErpWarehouseBook'))`;
        expect([...new Set(declared.map((d) => d.t))].sort()).toEqual([...TABLES].sort());
    });

    it.each(TABLES)('%s is its own workspace\'s alone', async (table) => {
        const mine = await w.ctxOf(w.T1, 'owner');
        const theirs = await w.ctxOf(w.T2, 'owner2');
        const id = `${table}-${w.T1}`;
        expect(await runInTenantContext(mine, (db) => of(db, table).count())).toBe(1);
        expect(await runInTenantContext(theirs, (db) => of(db, table).count())).toBe(0);
        // Not even by its id, asked past the application's own filters.
        expect(await runInTenantContext(theirs, (db) => db.$queryRaw`SELECT "id" FROM ${Prisma.raw(`"${table}"`)} WHERE "id" = ${id}`)).toEqual([]);
        expect((await runInTenantContext(theirs, (db) => of(db, table).updateMany({ where: { id }, data: { tenantId: w.T2 } }))).count).toBe(0);
        const data = { ...rows(w.T1, w.user.owner, w.user.controller).find(([name]) => name === table)![1], id: `${id}-stolen` };
        await expect(runInTenantContext(theirs, (db) => of(db, table).create({ data }))).rejects.toThrow();
        expect(await of(prisma, table).count({ where: { tenantId: w.T1 } })).toBe(1);
        // A workspace that does not hold ERP reads none of what it wrote.
        expect(await runInTenantContext({ ...mine, heldModules: [] }, (db) => of(db, table).count())).toBe(0);
    });
});
