/**
 * The versioned Audit evidence export of stock, end to end (Inflect Business
 * P26.3): what the five files hold, that a revision never alters the one
 * before it, and who may open, build, release, withdraw and read one. Over the
 * real database, whose guards re-check every step, and real stored files.
 */
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const mockRoot = mkdtempSync(join(tmpdir(), 'erp-export-'));
process.env.STORAGE_PROVIDER = 'local';
process.env.FILE_STORAGE_ROOT = mockRoot;

import type { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { costingWorld, sofiaToday, type CostingWorld } from '../helpers/erp-costing-fixture';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { stockCommand, type StockWarehouse } from '../helpers/erp-stock-fixture';
import { setErpCloseApproverSetting } from '@/app-layer/usecases/erp/close/approver';
import { assignErpItemCostClass, createErpCostClass } from '@/app-layer/usecases/erp/costing/setup';
import { createErpBook } from '@/app-layer/usecases/erp/books';
import {
    approveErpStockExport, getErpStockExport, listErpStockExports, prepareErpStockExport, readErpStockExportFile, rejectErpStockExport, withdrawErpStockExport,
    type ErpStockExportInput,
} from '@/app-layer/usecases/erp/costing/exports';
import { buildErpStockExport } from '@/app-layer/usecases/erp/costing/exports-build';
import { recordErpDeliveryOutcome } from '@/app-layer/usecases/erp/delivery-outcomes';
import { returnErpSalesOrder } from '@/app-layer/usecases/erp/sales-order-stock';
import { STOCK_EXPORT_KINDS } from '@/lib/erp/costing/export/contract';
import { parseStockManifest, type StockManifest } from '@/lib/erp/costing/export/manifest';
import { readExportFile } from '@/lib/erp/costing/export/csv';
import { verifyStockExport } from '@/lib/erp/costing/export/verify';
import { sha256Hex } from '@/lib/erp/vat/hash';

const mockBrake = { on: true };
jest.mock('@/lib/erp/stock-brake', () => ({ ERP_STOCK_WRITES_ACTIVE: true }));
jest.mock('@/lib/erp/posting-brake', () => ({ ERP_POSTING_ACTIVE: true }));
jest.mock('@/lib/erp/costing-brake', () => ({ ERP_STOCK_COSTING_ACTIVE: true, get ERP_STOCK_EXPORT_ACTIVE() { return mockBrake.on; } }));
const mockAfterTx: { run: null | ((result: { own?: boolean; version?: number; progressJson?: { file: number } }) => Promise<void>) } = { run: null };
jest.mock('@/app-layer/usecases/erp/costing/support', () => {
    const actual = jest.requireActual<typeof import('@/app-layer/usecases/erp/costing/support')>('@/app-layer/usecases/erp/costing/support');
    const runCostingTx: typeof actual.runCostingTx = async (ctx, work) => {
        const result = await actual.runCostingTx(ctx, work);
        if (mockAfterTx.run && result) await mockAfterTx.run(result);
        return result;
    };
    return { __esModule: true, ...actual, runCostingTx };
});
jest.mock('@/lib/storage/av-scan', () => {
    const actual = jest.requireActual('@/lib/storage/av-scan');
    return { __esModule: true, ...actual, scanBuffer: async () => ({ status: 'CLEAN' as const }) };
});
jest.setTimeout(180_000);

const prisma: PrismaClient = prismaTestClient();
const world = ledgerWorld(prisma, 'erpexport', { explicitT1: true });
const REFS = { auditRef: 'AUDIT-DEMO', clientRef: 'CLIENT-7', requestRef: 'REQ-11' };
const yesterday = (() => {
    const at = new Date(`${sofiaToday()}T00:00:00.000Z`);
    at.setUTCDate(at.getUTCDate() - 1);
    return at.toISOString().slice(0, 10);
})();
let c: CostingWorld;
let w: StockWarehouse;

beforeAll(async () => {
    await world.setUp();
    c = await costingWorld(prisma, world);
    await c.policy();
});
afterAll(async () => {
    await c?.tearDown();
    await prisma.$disconnect();
    rmSync(mockRoot, { recursive: true, force: true });
});
beforeEach(async () => { w = await c.warehouse(); });

type Ask = Partial<ErpStockExportInput>;
const open = (over: Ask = {}, by = c.owner, bookId = c.bookId) =>
    prepareErpStockExport(by, bookId, { commandId: stockCommand(), startsOn: sofiaToday(), endsOn: sofiaToday(), warehouseIds: [w.id], ...REFS, ...over });
async function built(over: Ask = {}) {
    const done = await buildErpStockExport(c.owner, (await open(over)).id);
    expect(done).toMatchObject({ done: true, exportStatus: 'PREPARED' });
    return done;
}
const release = (e: { id: string; version: number; manifestSha256: string | null }, by = c.controller) =>
    approveErpStockExport(by, e.id, { expectedVersion: e.version, manifestSha256: e.manifestSha256 as string });
async function textOf(id: string, kind: (typeof STOCK_EXPORT_KINDS)[number] | 'manifest', by = c.controller): Promise<string> {
    const { stream } = await readErpStockExportFile(by, id, kind);
    const chunks: Uint8Array[] = [];
    for await (const chunk of stream) chunks.push(Buffer.from(chunk));
    return Buffer.concat(chunks).toString('utf8');
}
async function rowsOf(id: string, kind: (typeof STOCK_EXPORT_KINDS)[number]): Promise<Record<string, string>[]> {
    const text = await textOf(id, kind);
    const header = text.slice(0, text.indexOf('\n')).split(',');
    const rows: Record<string, string>[] = [];
    for await (const cells of readExportFile(kind, [text]).rows) rows.push(Object.fromEntries(header.map((name, i) => [name, cells[i]])));
    return rows;
}
/** The set as a receiver gets it, checked from its bytes alone. */
async function received(id: string): Promise<StockManifest> {
    const manifest = await textOf(id, 'manifest');
    const files = Object.fromEntries(await Promise.all(STOCK_EXPORT_KINDS.map(async (kind) => [kind, [await textOf(id, kind)]] as const)));
    const check = await verifyStockExport(manifest, files);
    if (!check.ok) throw new Error(`${check.code} ${check.kind ?? ''}`);
    return check.manifest;
}
const controls = (m: StockManifest) => Object.fromEntries(m.files.map((f) => [f.kind, f.controls]));
/** Move everything valued so far in the warehouse to the day before, as if this were tomorrow. */
async function aDayPasses(days: { entry?: boolean } = {}): Promise<void> {
    await prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
        const set = days.entry === false ? '"occurredDay" = "occurredDay" - 1, "late" = true' : '"occurredDay" = "occurredDay" - 1, "entryDay" = "entryDay" - 1';
        await tx.$executeRawUnsafe(`UPDATE "ErpValueEntry" SET ${set} WHERE "warehouseId" = $1`, w.id);
    });
}
/** The accepted example: ten bought at 60.00 before the period, four sent in it. */
async function tenThenFour() {
    const item = await c.stock.item();
    const { lineId } = await c.received(w, item.id, '10', '60');
    await c.run();
    await aDayPasses();
    const { order, movementId } = await c.sold(w, item.id, '4');
    await c.run();
    return { item, lineId, order, movementId };
}
const pool = (itemId: string) => prisma.erpValuePool.findFirstOrThrow({ where: { warehouseId: w.id, itemId } });
const keysOf = async (id: string) => Object.fromEntries((await prisma.erpStockExportFile.findMany({ where: { exportId: id } })).map((f) => [f.fileKind, join(mockRoot, f.fileStorageKey)]));

describe('the release gate', () => {
    it('ten at 60.00, four sent: five files with exactly the accepted controls', async () => {
        const { item } = await tenThenFour();
        const done = await built();
        const m = await received(done.id);
        expect(controls(m)).toEqual({
            stock: { closing_qty: 6, closing_value: '360.00', opening_value: '600.00' },
            movements: { signed_qty: -4 },
            sales: { cost_of_sales: '240.00', net_amount: '400.00', sold_qty: 4 },
            'purchase-costs': { historical_cost: '600.00', historical_qty: 10, period_receipts_qty: 0 },
            prices: { price_records: 1 },
        });
        expect(m.files.map((f) => f.rows)).toEqual([1, 1, 1, 1, 1]);
        expect(m).toMatchObject({
            schema: 'inflect-business.audit-evidence/1', revision: 1, audit_id: 'AUDIT-DEMO', target_client: 'CLIENT-7', request_ref: 'REQ-11', cost_policy: 'weighted_average', unit_scale: 0, changes: null,
            period: { start_inclusive: sofiaToday(), time_zone: 'Europe/Sofia' }, ledger_cutoff: expect.stringMatching(/^J-\d+$/),
            outside_the_files: { booked_after_period: { entries: 0, value_change: '0.00' }, held_after_period: { movements: 0 }, in_transit: { transfer_lines: 0, value: '0.00' } },
        });
        expect(Object.keys(m.warehouse_names)).toHaveLength(1);
        expect(await rowsOf(done.id, 'stock')).toEqual([expect.objectContaining({ sku: item.sku, currency: 'EUR', opening_qty: '10', closing_qty: '6', unit_cost: '60.00', closing_value: '360.00', lot: '' })]);
        const [moved] = await rowsOf(done.id, 'movements');
        expect(moved).toMatchObject({ kind: 'dispatch', signed_qty: '-4', value_change: '-240.00', late: 'no', booked_on: sofiaToday(), reversal_of: '' });
        const [sale] = await rowsOf(done.id, 'sales');
        expect(sale).toMatchObject({ signed_qty: '4', net_amount: '400.00', cost_of_sales: '240.00', allocated_qty: '4', movement_id: moved.movement_id, journal_id: moved.journal_id });
        expect(await rowsOf(done.id, 'purchase-costs')).toEqual([expect.objectContaining({ effective_date: yesterday, quantity: '10', unit_cost: '60.00', basis: 'opening_history' })]);
        expect(await rowsOf(done.id, 'prices')).toEqual([expect.objectContaining({ price_list: sale.document_line, net_unit_price: '100.00' })]);
        // The parts it was read in are gone, and what is stored is what the record names.
        expect(await prisma.erpStockExportPart.count({ where: { exportId: done.id } })).toBe(0);
        const keys = await keysOf(done.id);
        for (const f of done.files) expect(sha256Hex(readFileSync(keys[f.kind], 'utf8'))).toBe(f.sha256);
    });
});

describe('a later revision', () => {
    it('explains late freight, and leaves what was released byte for byte', async () => {
        const { lineId } = await tenThenFour();
        const first = await built();
        await release(first);
        const before = await Promise.all((['manifest', ...STOCK_EXPORT_KINDS] as const).map((kind) => textOf(first.id, kind)));

        await c.adjust({ kind: 'LANDED_COST', causeCode: 'FREIGHT', amount: '50.00', shareBasis: 'VALUE', otherAccount: '6021', lines: [{ targetId: lineId }] });
        await c.run();
        const second = await built({ revisionOf: first.id });

        expect(await Promise.all((['manifest', ...STOCK_EXPORT_KINDS] as const).map((kind) => textOf(first.id, kind)))).toEqual(before);
        expect(await getErpStockExport(c.owner, first.id)).toMatchObject({ exportStatus: 'APPROVED', manifestSha256: first.manifestSha256, files: first.files });

        const m = await received(second.id);
        expect(m).toMatchObject({ revision: 2, series_id: first.seriesId });
        expect(m.files.every((f) => f.revision === 2)).toBe(true);
        expect(controls(m)).toMatchObject({ stock: { closing_qty: 6, closing_value: '390.00', opening_value: '600.00' }, sales: { cost_of_sales: '260.00', net_amount: '400.00', sold_qty: 4 } });
        expect(m.changes).toMatchObject({
            compared_revision: 1, compared_export_id: first.exportCode, compared_manifest_sha256: first.manifestSha256,
            entries_since: [{ effect: 'landed_cost', booked: 'by_period_end', value_change: '30.00' }],
            controls: [
                { kind: 'stock', control: 'closing_value', before: '360.00', after: '390.00' },
                { kind: 'sales', control: 'cost_of_sales', before: '240.00', after: '260.00' },
            ],
        });
        const byKind = Object.fromEntries((m.changes as NonNullable<StockManifest['changes']>).files.map((f) => [f.kind, [f.rows_added, f.rows_removed, f.rows_changed]]));
        expect(byKind).toEqual({ stock: [0, 0, 1], movements: [1, 0, 0], sales: [1, 0, 0], 'purchase-costs': [1, 0, 0], prices: [0, 0, 0] });
        expect(second.changes).toEqual(m.changes);
        // The goods sold were not sold again: only their cost moved.
        expect((await rowsOf(second.id, 'sales'))[1]).toMatchObject({ document_line: '', signed_qty: '0', net_amount: '0.00', cost_of_sales: '20.00' });
    });

    it('covers the same period and warehouses, one at a time', async () => {
        await tenThenFour();
        const other = await c.warehouse();
        const first = await open();
        expect(await reasonOf(open({ revisionOf: first.id }))).toBe('ERP_EXPORT_OPEN');
        await rejectErpStockExport(c.owner, first.id, { expectedVersion: first.version, closedCode: 'NO_LONGER_NEEDED' });
        expect(await reasonOf(open({ revisionOf: first.id, startsOn: yesterday }))).toBe('ERP_EXPORT_SERIES');
        expect(await reasonOf(open({ revisionOf: first.id, warehouseIds: [w.id, other.id] }))).toBe('ERP_EXPORT_SERIES');
        const second = await built({ revisionOf: first.id });
        // Nothing of the first was ever completed, so there is nothing to compare with.
        expect(second).toMatchObject({ revision: 2, seriesId: first.seriesId, changes: null });
    });

    it('is compared with the last released, not with one that was refused', async () => {
        await tenThenFour();
        const first = await built();
        await release(first);
        const refused = await built({ revisionOf: first.id });
        await rejectErpStockExport(c.owner, refused.id, { expectedVersion: refused.version, closedCode: 'WRONG_DATE' });
        const third = await built({ revisionOf: refused.id });
        expect(third.changes).toMatchObject({ compared_revision: 1, entries_since: [], controls: [] });
    });
});

describe('the files of a busy period', () => {
    it('ties returns, transfers, undoing, late entries and write-downs to the closing', async () => {
        const [item, two] = [await c.stock.item(), await c.stock.item()];
        const away = await c.warehouse();
        await c.received(w, item.id, '10', '60');
        await c.run();
        await aDayPasses({ entry: false });
        const { order, movementId } = await c.sold(w, item.id, '4', '99.99');
        await recordErpDeliveryOutcome(c.clerk, order.id, { movementId, outcome: 'DELIVERED', commandId: stockCommand() });
        await returnErpSalesOrder(c.clerk, order.id, { lines: [{ lineId: order.lines[0].id, binId: w.a1, quantity: '1' }], commandId: stockCommand() });
        await c.moved(w, away, item.id, '3', '1');
        const bought = await c.received(w, two.id, '5', '20.5');
        await c.sendBack(bought.order, w.a1, '2');
        const wrong = await c.sold(w, two.id, '1');
        await c.undo(wrong.movementId);
        await c.run();
        await c.adjust({ kind: 'WRITE_DOWN', causeCode: 'DAMAGED', lines: [{ targetId: (await pool(two.id)).id, amount: '15.00' }] });
        await c.run();

        const m = await received((await built()).id);
        const pools = await prisma.erpValuePool.findMany({ where: { warehouseId: w.id } });
        expect(m.ties.stock).toMatchObject({ opening_qty: 0, opening_value: '0.00', closing_qty: 7, closing_value: (pools.reduce((sum, p) => sum + p.valueMinor, 0) / 100).toFixed(2) });
        expect(m.ties.movements_by_kind).toMatchObject({
            receipt: { rows: 2, signed_qty: 15, value_change: '702.50' }, customer_return: { rows: 1, signed_qty: 1, value_change: '60.00' }, transfer_out: { rows: 1, signed_qty: -3, value_change: '-180.00' },
            supplier_return: { rows: 1, signed_qty: -2, value_change: '-41.00' }, undo: { rows: 1, signed_qty: 1, value_change: '20.50' }, write_down: { rows: 1, signed_qty: 0, value_change: '-15.00' },
        });
        expect(m.ties.late).toEqual({ rows: 1, value_change: '600.00' });
        expect(m.outside_the_files.in_transit).toEqual({ transfer_lines: 1, value: '120.00' });
        // Four at 99.99, less one: and a sale undone leaves nothing of itself.
        expect(controls(m)).toMatchObject({
            sales: { sold_qty: 3, net_amount: '299.97', cost_of_sales: '180.00' }, 'purchase-costs': { historical_qty: 0, historical_cost: '0.00', period_receipts_qty: 15 }, prices: { price_records: 2 },
        });
        expect(m.ties.purchases).toMatchObject({ period_receipts_cost: '702.50', period_returns_qty: -2, period_returns_cost: '-41.00' });

        // Both ends of the transfer in one export: only what is still on the way is missing.
        const both = await received((await built({ warehouseIds: [away.id, w.id] })).id);
        expect(both.ties.stock).toMatchObject({ closing_qty: 8 });
        expect(both.ties.movements_by_kind).toMatchObject({ transfer_in: { rows: 1, signed_qty: 1, value_change: '60.00' } });
        expect(Object.keys(both.warehouse_names)).toHaveLength(2);
    });

    it('states goods valued oldest first, and says both methods were used', async () => {
        const [average, oldest] = [await c.stock.item(), await c.stock.item()];
        const cls = await createErpCostClass(c.owner, { code: 'FIFO', label: 'Oldest first' });
        await c.policy({ costClassId: cls.id, costMethod: 'FIFO' });
        await assignErpItemCostClass(c.owner, cls.id, { itemIds: [oldest.id] });
        for (const id of [average.id, oldest.id]) {
            await c.received(w, id, '2', '10');
            await c.received(w, id, '2', '20');
            await c.sold(w, id, '3');
        }
        await c.run();
        const done = await built();
        const m = await received(done.id);
        expect(m.cost_policy).toBe('mixed');
        expect(m.cost_policies.map((p) => [p.cost_class, p.method])).toEqual([['', 'weighted_average'], ['FIFO', 'fifo']]);
        expect(Object.fromEntries((await rowsOf(done.id, 'sales')).map((r) => [r.sku, r.cost_of_sales]))).toEqual({ [average.sku]: '45.00', [oldest.sku]: '40.00' });
        expect(m.ties.stock).toMatchObject({ closing_qty: 2, closing_value: '35.00' });
    });

    it('keeps a name from being run by a sheet, and says what was booked after the period', async () => {
        const { item } = await tenThenFour();
        await prisma.erpItem.update({ where: { id: item.id }, data: { itemLabel: '=HYPERLINK("x"),\nРафт' } });
        const past = await built({ startsOn: yesterday, endsOn: yesterday });
        const [row] = await rowsOf(past.id, 'stock');
        expect(row.description_bg).toBe('\'=HYPERLINK("x"), Рафт');
        expect(row).toMatchObject({ opening_qty: '0', closing_qty: '10', closing_value: '600.00' });
        expect((await received(past.id)).outside_the_files.booked_after_period).toEqual({ entries: 0, value_change: '0.00' });
        // The dispatch now happened the day before and was booked today.
        await prisma.$transaction(async (tx) => {
            await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
            await tx.$executeRawUnsafe(`UPDATE "ErpValueEntry" SET "occurredDay" = "occurredDay" - 1, "late" = true WHERE "warehouseId" = $1 AND "effect" = 'ISSUE'`, w.id);
        });
        const again = await received((await built({ startsOn: yesterday, endsOn: yesterday })).id);
        expect(again.outside_the_files.booked_after_period).toEqual({ entries: 1, value_change: '-240.00' });
        expect(again.ties.stock).toMatchObject({ closing_qty: 10 });
    });
});

describe('opening one', () => {
    it('waits for stock that is not valued, not costed or not posted', async () => {
        expect(await reasonOf(open())).toBe('ERP_EXPORT_EMPTY');
        const item = await c.stock.item();
        await c.received(w, item.id, '10', '60');
        expect(await reasonOf(open())).toBe('ERP_EXPORT_NOT_VALUED');
        await c.run();
        await prisma.erpValueEntry.findFirstOrThrow({ where: { warehouseId: w.id } });
        const batch = await prisma.erpValueEntry.findFirstOrThrow({ where: { warehouseId: w.id }, select: { id: true, batchId: true } });
        const stamp = (batchId: string | null) => prisma.$transaction(async (tx) => {
            await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
            await tx.$executeRawUnsafe('UPDATE "ErpValueEntry" SET "batchId" = $2 WHERE "id" = $1', batch.id, batchId);
        });
        await stamp(null);
        expect(await reasonOf(open())).toBe('ERP_EXPORT_NOT_POSTED');
        await stamp(batch.batchId);
        expect((await open()).exportStatus).toBe('BUILDING');

        const waiting = await c.warehouse((x) => [{ itemId: item.id, binId: x.a1, quantity: '3' }]);
        await c.run();
        expect(await reasonOf(open({ warehouseIds: [waiting.id] }))).toBe('ERP_EXPORT_HELD');
    });

    it('refuses a period, a warehouse or a reference that is not one', async () => {
        await tenThenFour();
        const stranger = await c.stock.erpWarehouse();
        const tomorrow = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
        expect(await reasonOf(open({ endsOn: tomorrow }))).toBe('ERP_EXPORT_PERIOD_AHEAD');
        expect(await reasonOf(open({ endsOn: yesterday }))).toBe('ERP_FIELD_INVALID');
        expect(await reasonOf(open({ warehouseIds: [] }))).toBe('ERP_FIELD_INVALID');
        expect(await reasonOf(open({ warehouseIds: [stranger.id] }))).toBe('ERP_EXPORT_WAREHOUSE');
        await expect(open({ auditRef: 'a\nb' })).rejects.toMatchObject({ status: 400 });
    });

    it('answers a command again, and refuses its id for another ask', async () => {
        await tenThenFour();
        const commandId = stockCommand();
        const first = await open({ commandId });
        expect(await open({ commandId })).toMatchObject({ id: first.id, replayed: true });
        expect(await reasonOf(open({ commandId, requestRef: 'REQ-12' }))).toBe('ERP_COMMAND_REUSED');
        expect(await reasonOf(open({ commandId }, c.controller))).toBe('ERP_COMMAND_REUSED');
    });
});

describe('what cannot be exported', () => {
    it('is a book with no stock, a warehouse with no value, and goods sold in another currency', async () => {
        const spare = (await createErpBook(c.owner, { code: 'SPARE', entityLabel: 'Spare Ltd', taxpayerId: '207000001', openingPeriod: c.month })).id;
        expect(await reasonOf(open({ warehouseIds: undefined }, c.owner, spare))).toBe('ERP_EXPORT_EMPTY');
        expect(await reasonOf(open())).toBe('ERP_EXPORT_EMPTY');
        const { order } = await tenThenFour();
        const change = (currency: string) => prisma.$transaction(async (tx) => {
            await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
            await tx.$executeRawUnsafe('UPDATE "ErpSalesOrder" SET "currency" = $2 WHERE "id" = $1', order.id, currency);
        });
        await change('USD');
        expect(await reasonOf(open())).toBe('ERP_EXPORT_OTHER_CURRENCY');
        await change('EUR');
        const first = await built();
        await expect(open({ revisionOf: first.id, warehouseIds: undefined }, c.owner, spare)).rejects.toThrow();
        await expect(readErpStockExportFile(c.owner, first.id, 'other' as never)).rejects.toThrow('This export has no such file.');
        await release(first);
        const { items, nextBefore } = await listErpStockExports(c.owner, c.bookId, { limit: 1 });
        const older = await listErpStockExports(c.owner, c.bookId, { limit: 1, beforeNumber: items[0].exportNumber });
        expect([items.map((e) => e.id), nextBefore === null || nextBefore === items[0].exportNumber, older.items.some((e) => e.id === first.id)]).toEqual([[first.id], true, false]);
        await prisma.$transaction(async (tx) => {
            await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
            await tx.$executeRawUnsafe(`DELETE FROM "ErpStockExportFile" WHERE "exportId" = $1 AND "fileKind" = 'prices'`, first.id);
        });
        await expect(textOf(first.id, 'stock')).rejects.toMatchObject({ details: { reason: 'ERP_EXPORT_ALTERED' } });
    });
});

describe('building one', () => {
    it('goes on where it stopped, and gives the files it would have given at once', async () => {
        const { item } = await tenThenFour();
        await c.sold(w, item.id, '1');
        await c.sold(w, item.id, '2');
        await c.run();
        const slow = await open();
        const step = () => buildErpStockExport(c.owner, slow.id, { budgetMs: 0, partRows: 1 });
        const seen: number[] = [];
        for (let i = 0; i < 40; i += 1) {
            const at = await step();
            seen.push(at.build.rows);
            if (at.done) break;
            expect(await reasonOf(readErpStockExportFile(c.owner, slow.id, 'stock'))).toBe('ERP_EXPORT_NOT_RELEASED');
        }
        expect(seen.length).toBeGreaterThan(8);
        expect(seen).toEqual([...seen].sort((a, b) => a - b));
        const quick = await built();
        expect(quick.files.map((f) => [f.kind, f.rows, f.sha256])).toEqual((await getErpStockExport(c.owner, slow.id)).files.map((f) => [f.kind, f.rows, f.sha256]));
        // A build that is done stays as it is.
        expect(await step()).toMatchObject({ done: true, exportStatus: 'PREPARED' });
    });

    it('two builders at once make each part once and one set of files', async () => {
        const { item } = await tenThenFour();
        for (let i = 0; i < 4; i += 1) await c.sold(w, item.id, '1');
        await c.run();
        const { id } = await open();
        const both = await Promise.all([1, 2].map(() => buildErpStockExport(c.owner, id, { partRows: 1 })));
        expect(both.map((b) => [b.done, b.manifestSha256])).toEqual([[true, both[0].manifestSha256], [true, both[0].manifestSha256]]);
        const m = await received(id);
        expect(m.files.map((f) => f.rows)).toEqual([1, 5, 5, 1, 5]);
        expect(await prisma.erpStockExportFile.count({ where: { exportId: id } })).toBe(5);
        expect(await prisma.auditLog.count({ where: { tenantId: world.T1, entityId: id, action: 'ERP_STOCK_EXPORT_PREPARED' } })).toBe(1);
    });

    it('keeps its files when the answer to its last step was lost', async () => {
        await tenThenFour();
        const { id } = await open();
        mockAfterTx.run = async (result) => {
            if (result.own !== true) return;
            mockAfterTx.run = null;
            throw new Error('The connection was lost.');
        };
        const done = await buildErpStockExport(c.owner, id);
        expect(done).toMatchObject({ done: true, exportStatus: 'PREPARED' });
        expect((await release(done)).exportStatus).toBe('APPROVED');
        await received(id);
    });

    it('says it was closed when somebody rejects it while its files are written', async () => {
        await tenThenFour();
        const { id } = await open();
        mockAfterTx.run = async (result) => {
            if (result.progressJson?.file !== STOCK_EXPORT_KINDS.length) return;
            mockAfterTx.run = null;
            await rejectErpStockExport(c.owner, id, { expectedVersion: result.version as number, closedCode: 'ENTERED_IN_ERROR' });
        };
        const files = () => readdirSync(mockRoot, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).length;
        const before = files();
        expect(await reasonOf(buildErpStockExport(c.owner, id))).toBe('ERP_EXPORT_CLOSED');
        expect(files()).toBe(before);
    });

    it('stops at a part that was changed, and leaves no file behind', async () => {
        await tenThenFour();
        const { id } = await open();
        await buildErpStockExport(c.owner, id, { budgetMs: 0 });
        await prisma.$transaction(async (tx) => {
            await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = 'replica'`);
            await tx.$executeRawUnsafe(`UPDATE "ErpStockExportPart" SET "partCsv" = replace("partCsv", '360.00', '361.00') WHERE "exportId" = $1`, id);
        });
        await expect(buildErpStockExport(c.owner, id)).rejects.toMatchObject({ status: 409, details: { reason: 'ERP_EXPORT_ALTERED', code: 'PART', kind: 'stock' } });
        expect(await getErpStockExport(c.owner, id)).toMatchObject({ exportStatus: 'BUILDING', files: [] });
        const rejected = await rejectErpStockExport(c.owner, id, { expectedVersion: (await getErpStockExport(c.owner, id)).version, closedCode: 'ENTERED_IN_ERROR' });
        expect(rejected).toMatchObject({ exportStatus: 'REJECTED' });
        expect(await prisma.erpStockExportPart.count({ where: { exportId: id } })).toBe(0);
        expect(await reasonOf(buildErpStockExport(c.owner, id))).toBe('ERP_EXPORT_CLOSED');
    });

    it('knows nothing of what is booked after it was opened', async () => {
        const { item } = await tenThenFour();
        const { id } = await open();
        await c.sold(w, item.id, '5');
        await c.run();
        await buildErpStockExport(c.owner, id);
        expect((await received(id)).ties.stock).toMatchObject({ closing_qty: 6, closing_value: '360.00' });
    });
});

describe('releasing one', () => {
    it('takes another person and the exact content they read', async () => {
        await tenThenFour();
        const e = await built();
        expect(await reasonOf(release(e, c.owner))).toBe('ERP_COST_SELF_APPROVAL');
        expect(await prisma.auditLog.count({ where: { tenantId: world.T1, action: 'AUTHZ_DENIED', entityId: e.id } })).toBe(1);
        expect(await reasonOf(release({ ...e, manifestSha256: sha256Hex('other') }))).toBe('ERP_CONTENT_CHANGED');
        expect(await reasonOf(release({ ...e, version: e.version - 1 }))).toBe('ERP_STALE_VERSION');
        // Not approved: the people of these books see it under a name that says so, and a reader does not.
        expect(await readErpStockExportFile(c.owner, e.id, 'stock')).toMatchObject({ released: false, fileName: expect.stringMatching(/^NOT-APPROVED-.+-stock\.csv$/) });
        const reader = await world.ctxOf(world.T1, 'reader');
        expect(await reasonOf(readErpStockExportFile(reader, e.id, 'stock'))).toBe('ERP_EXPORT_NOT_RELEASED');
        const approved = await release(e);
        expect(approved).toMatchObject({ exportStatus: 'APPROVED', approvedAlone: false, replayed: false });
        expect(await release(e)).toMatchObject({ id: e.id, replayed: true });
        expect(await readErpStockExportFile(reader, e.id, 'stock')).toMatchObject({ released: true, fileName: `${e.exportCode}-stock.csv`, mimeType: 'text/csv; charset=utf-8' });
        expect(await reasonOf(rejectErpStockExport(c.owner, e.id, { expectedVersion: approved.version, closedCode: 'WRONG_DATE' }))).toBe('ERP_EXPORT_NOT_OPEN');
        expect(await prisma.auditLog.count({ where: { tenantId: world.T1, entityId: e.id, action: 'ERP_STOCK_EXPORT_DOWNLOADED' } })).toBe(2);
        // No reference a person typed is in the trail.
        const trail = await prisma.auditLog.findMany({ where: { tenantId: world.T1, entityId: e.id, action: { startsWith: 'ERP_STOCK_EXPORT' } }, take: 50 });
        expect(JSON.stringify(trail.map((t) => t.detailsJson))).not.toContain('CLIENT-7');
    });

    it('is one person\'s where the owner said so, and stays marked', async () => {
        await tenThenFour();
        const e = await built();
        const before = await prisma.erpCloseApproverSetting.count({ where: { tenantId: world.T1, bookId: c.bookId } });
        await setErpCloseApproverSetting(c.owner, { bookId: c.bookId, secondApprover: false, expectedRevision: before });
        expect(await release(e, c.owner)).toMatchObject({ exportStatus: 'APPROVED', approvedAlone: true });
        await setErpCloseApproverSetting(c.owner, { bookId: c.bookId, secondApprover: true, expectedRevision: before + 1 });
    });

    it('never happens over a stored file that was changed, and nobody is given one', async () => {
        await tenThenFour();
        const e = await built();
        const { stock } = await keysOf(e.id);
        const whole = readFileSync(stock);
        writeFileSync(stock, whole.toString('utf8').replace('360.00', '361.00'));
        await expect(release(e)).rejects.toMatchObject({ status: 409, details: { reason: 'ERP_EXPORT_ALTERED', code: 'FILE_HASH', kind: 'stock' } });
        await expect(readErpStockExportFile(c.owner, e.id, 'stock')).rejects.toMatchObject({ status: 409, details: { reason: 'ERP_EXPORT_ALTERED' } });
        expect(await prisma.auditLog.count({ where: { tenantId: world.T1, entityId: e.id, action: 'ERP_STOCK_EXPORT_FILE_ALTERED' } })).toBe(1);
        rmSync(stock);
        expect(await reasonOf(release(e))).toBe('ERP_EXPORT_FILE_UNREADABLE');
        expect(await reasonOf(readErpStockExportFile(c.owner, e.id, 'stock'))).toBe('ERP_EXPORT_FILE_UNREADABLE');
        writeFileSync(stock, whole);
        const approved = await release(e);
        writeFileSync(stock, whole.toString('utf8').replace('360.00', '361.00'));
        expect(await reasonOf(readErpStockExportFile(c.controller, approved.id, 'stock'))).toBe('ERP_EXPORT_ALTERED');
        expect(await textOf(approved.id, 'sales')).toContain('240.00');
    });
});

describe('withdrawing one', () => {
    it('keeps its hashes and rows, stops its files, and lets a next revision follow', async () => {
        await tenThenFour();
        const e = await built();
        const approved = await release(e);
        const gone = await withdrawErpStockExport(c.controller, e.id, { expectedVersion: approved.version, closedCode: 'WRONG_AMOUNT' });
        expect(gone).toMatchObject({ exportStatus: 'WITHDRAWN', closedCode: 'WRONG_AMOUNT', manifestSha256: e.manifestSha256, files: e.files, can: { download: false, revise: true } });
        for (const kind of ['manifest', 'stock'] as const) expect(await reasonOf(readErpStockExportFile(c.owner, e.id, kind))).toBe('ERP_EXPORT_NOT_RELEASED');
        expect(parseStockManifest((await prisma.erpStockExport.findUniqueOrThrow({ where: { id: e.id } })).manifestText as string)).toHaveProperty('manifest');
        const next = await built({ revisionOf: e.id });
        expect(next.changes).toMatchObject({ compared_revision: 1 });
    });
});

describe('who', () => {
    it('another workspace finds none of it', async () => {
        await tenThenFour();
        const e = await built();
        const other = await world.ctxOf(world.T2, 'owner2');
        const at = { expectedVersion: e.version };
        for (const act of [
            () => getErpStockExport(other, e.id), () => buildErpStockExport(other, e.id), () => release(e, other), () => readErpStockExportFile(other, e.id, 'manifest'),
            () => rejectErpStockExport(other, e.id, { ...at, closedCode: 'WRONG_DATE' }), () => withdrawErpStockExport(other, e.id, { ...at, closedCode: 'WRONG_DATE' }),
            () => open({}, other), () => listErpStockExports(other, c.bookId),
        ]) expect(await reasonOf(act())).toBe('status-404');
    });

    it('a reader reads, and only a person with the key acts', async () => {
        await tenThenFour();
        const e = await built();
        const reader = await world.ctxOf(world.T1, 'reader');
        const listed = await listErpStockExports(reader, c.bookId, { limit: 1 });
        expect(listed.items).toEqual([expect.objectContaining({ id: e.id, can: { build: false, approve: false, reject: false, withdraw: false, revise: false, download: false } })]);
        expect((await listErpStockExports(reader, c.bookId, { limit: 1, beforeNumber: listed.nextBefore as number })).items[0].exportNumber).toBeLessThan(e.exportNumber);
        await expect(open({}, reader)).rejects.toMatchObject({ status: 403 });
        await expect(release(e, reader)).rejects.toMatchObject({ status: 403 });
        for (const over of [{ apiKeyId: 'key-1' }, { agentId: 'agent-1' }]) {
            await expect(open({}, { ...c.owner, ...over })).rejects.toMatchObject({ status: 403 });
            await expect(release(e, { ...c.controller, ...over })).rejects.toMatchObject({ status: 403 });
            expect(await reasonOf(readErpStockExportFile({ ...c.owner, ...over }, e.id, 'stock'))).toBe('ERP_EXPORT_NOT_RELEASED');
        }
    });

    it('while exports are paused, what was released is still read and withdrawn', async () => {
        await tenThenFour();
        const [released, waiting, half] = [await built(), await built(), await open()];
        const approved = await release(released);
        mockBrake.on = false;
        try {
            expect(await Promise.all([open(), buildErpStockExport(c.owner, half.id), release(waiting)].map(reasonOf))).toEqual(Array(3).fill('ERP_STOCK_EXPORT_PAUSED'));
            expect(await textOf(released.id, 'stock')).toContain('360.00');
            expect(await withdrawErpStockExport(c.controller, released.id, { expectedVersion: approved.version, closedCode: 'OUT_OF_DATE' })).toMatchObject({ exportStatus: 'WITHDRAWN' });
        } finally {
            mockBrake.on = true;
        }
    });
});
