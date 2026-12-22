/**
 * P25.1a — ERP STOCK MASTER DATA and purchasing set-up (Inflect Business),
 * against the real database with row-level security live.
 *
 * What the part carries: a warehouse starts as somebody else's stock and
 * nothing here can make ERP its writer; no moment has two writers; a box is
 * worth what it was worth when its label was printed; a barcode names one
 * item and unit in a workspace, once, under concurrency; terms start from a
 * unit the item is counted in; the policy starts at zero; every key is asked;
 * another workspace sees nothing; and the database refuses what the usecases
 * refuse when somebody goes round them.
 */
import { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { ledgerWorld, reasonOf } from '../helpers/erp-ledger-fixture';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';
import { createErpItem, createErpSupplier, createErpUnit } from '@/app-layer/usecases/erp/master-records';
import {
    addErpBin, createErpWarehouse, getErpWarehouse, listErpWarehouses, updateErpBin, updateErpWarehouse,
} from '@/app-layer/usecases/erp/warehouses';
import {
    addErpItemBarcode, addErpItemConversion, getErpStockItem, listErpStockItems, lookupErpBarcode,
    retireErpItemBarcode, retireErpItemConversion, setErpItemStockRule,
} from '@/app-layer/usecases/erp/stock-items';
import {
    createErpSupplierItemTerm, getErpPurchasingPolicy, listErpSupplierItemTerms, setErpPurchasingPolicy, updateErpSupplierItemTerm,
} from '@/app-layer/usecases/erp/supplier-terms';

const prisma: PrismaClient = prismaTestClient();
const w = ledgerWorld(prisma, 'p251a');

let owner: RequestContext;
let clerk: RequestContext;
let reader: RequestContext;
let auditor: RequestContext;
let other: RequestContext;
let piece: string;
let box: string;
let pallet: string;
let widget: string;
let service: string;

beforeAll(async () => {
    await w.setUp();
    owner = await w.ctxOf(w.T1, 'owner');
    clerk = await w.ctxOf(w.T1, 'clerk');
    reader = await w.ctxOf(w.T1, 'reader');
    auditor = await w.ctxOf(w.T1, 'auditor');
    other = await w.ctxOf(w.T2, 'owner2');
    piece = (await createErpUnit(owner, { unitCode: 'pcs', unitLabel: 'Piece' })).id;
    box = (await createErpUnit(owner, { unitCode: 'box', unitLabel: 'Box' })).id;
    pallet = (await createErpUnit(owner, { unitCode: 'pal', unitLabel: 'Pallet' })).id;
    widget = (await createErpItem(owner, { sku: 'WIDGET', itemLabel: 'Widget', unitId: piece, listPrice: '10', vatRateBp: 2000 })).id;
    service = (await createErpItem(owner, { sku: 'HOUR', itemLabel: 'Hour of work', itemKind: 'SERVICE', unitId: piece, listPrice: '50', vatRateBp: 2000 })).id;
});

afterAll(async () => {
    await w.tearDown([
        (q) => prisma.erpPurchasingPolicy.deleteMany(q),
        (q) => prisma.erpSupplierItemTerm.deleteMany(q),
        (q) => prisma.erpItemBarcode.deleteMany(q),
        (q) => prisma.erpItemUnitConversion.deleteMany(q),
        (q) => prisma.erpItemStockRule.deleteMany(q),
        (q) => prisma.erpStockAuthority.deleteMany(q),
        (q) => prisma.erpBin.deleteMany(q),
        (q) => prisma.erpWarehouse.deleteMany(q),
        (q) => prisma.erpItem.deleteMany(q),
        (q) => prisma.erpUnit.deleteMany(q),
        (q) => prisma.erpSupplier.deleteMany(q),
    ]);
    await prisma.$disconnect();
});

let seq = 0;
/** Fresh goods counted in pieces. */
async function goods(): Promise<string> {
    seq += 1;
    return (await createErpItem(owner, { sku: `G-${seq}`, itemLabel: `Goods ${seq}`, unitId: piece, listPrice: '1', vatRateBp: 2000 })).id;
}
const auditCount = (action: string, entityId: string) => prisma.auditLog.count({ where: { tenantId: w.T1, action, entityId } });
/** A write past the usecases, as the application's own database role. */
const asApp = (ctx: RequestContext, sql: string, ...args: unknown[]) => runInTenantContext(ctx, (db) => db.$executeRawUnsafe(sql, ...args));

describe('warehouses and bins', () => {
    it('starts as external stock, in the same act, and says who writes it', async () => {
        const made = await createErpWarehouse(owner, { warehouseCode: ' main ', warehouseLabel: 'Main  warehouse', externalSystem: 'Old WMS' });
        expect(made).toMatchObject({ warehouseCode: 'MAIN', warehouseLabel: 'Main warehouse', status: 'ACTIVE', version: 1 });
        expect(made.stockAuthority).toMatchObject({ writer: 'EXTERNAL', externalSystem: 'Old WMS', validTo: null });
        expect(made.stockAuthority?.validFrom).toEqual(made.createdAt);
        expect(await reasonOf(createErpWarehouse(owner, { warehouseCode: 'MAIN', warehouseLabel: 'Again' }))).toBe('ERP_WAREHOUSE_CODE_TAKEN');
        const detail = await getErpWarehouse(auditor, made.id);
        expect(detail.authorities).toHaveLength(1);
        expect((await listErpWarehouses(reader)).items.map((x) => x.stockAuthority?.writer)).toEqual(['EXTERNAL']);
        expect(await auditCount('ERP_WAREHOUSE_CREATED', made.id)).toBe(1);
    });

    it('names the version it read, and archives and brings back', async () => {
        const made = await createErpWarehouse(owner, { warehouseCode: 'NORTH', warehouseLabel: 'North' });
        const archived = await updateErpWarehouse(owner, made.id, { expectedVersion: 1, status: 'ARCHIVED' });
        expect(archived).toMatchObject({ status: 'ARCHIVED', version: 2 });
        expect(await reasonOf(updateErpWarehouse(owner, made.id, { expectedVersion: 1, warehouseLabel: 'Late' }))).toBe('ERP_STALE_VERSION');
        expect(await reasonOf(addErpBin(owner, made.id, { binCode: 'A1' }))).toBe('ERP_WAREHOUSE_ARCHIVED');
        expect((await updateErpWarehouse(owner, made.id, { expectedVersion: 2, status: 'ACTIVE' })).status).toBe('ACTIVE');
    });

    it('adds a bin once, whatever its case, and takes it out of use', async () => {
        const made = await createErpWarehouse(owner, { warehouseCode: 'BINS', warehouseLabel: 'Bins' });
        const bin = await addErpBin(owner, made.id, { binCode: 'a-1' });
        expect(bin).toMatchObject({ binCode: 'A-1', binUse: 'STORAGE', active: true });
        expect(await reasonOf(addErpBin(owner, made.id, { binCode: 'A-1', binUse: 'QUARANTINE' }))).toBe('ERP_BIN_CODE_TAKEN');
        expect(await reasonOf(addErpBin(owner, made.id, { binCode: 'A 1' }))).toBe('ERP_FIELD_INVALID');
        expect((await updateErpBin(owner, bin.id, { expectedVersion: 1, active: false })).active).toBe(false);
        expect(await reasonOf(updateErpBin(owner, bin.id, { expectedVersion: 1, active: true }))).toBe('ERP_STALE_VERSION');
    });

    it('makes one warehouse and one window of ten requests at once', async () => {
        const results = await Promise.all(Array.from({ length: 10 }, () => reasonOf(createErpWarehouse(owner, { warehouseCode: 'RACE', warehouseLabel: 'Race' }))));
        expect(results.filter((r) => r === 'resolved')).toHaveLength(1);
        expect(results.filter((r) => r === 'ERP_WAREHOUSE_CODE_TAKEN')).toHaveLength(9);
        const rows = await prisma.erpWarehouse.findMany({ where: { tenantId: w.T1, warehouseCode: 'RACE' }, take: 5 });
        expect(rows).toHaveLength(1);
        expect(await prisma.erpStockAuthority.count({ where: { warehouseId: rows[0].id } })).toBe(1);
    });
});

describe('how an item is counted, tracked and scanned', () => {
    it('writes the tracking rule from "none yet", replays it, and refuses a stale one', async () => {
        const item = await goods();
        expect((await getErpStockItem(reader, item)).item.stockRule).toEqual({ tracking: 'NONE', expiryTracked: false, version: 0 });
        expect(await reasonOf(setErpItemStockRule(owner, item, { expectedVersion: 0, tracking: 'SERIAL', expiryTracked: true }))).toBe('ERP_ITEM_EXPIRY_NEEDS_LOTS');
        const set = await setErpItemStockRule(owner, item, { expectedVersion: 0, tracking: 'LOT', expiryTracked: true });
        expect(set.stockRule).toEqual({ tracking: 'LOT', expiryTracked: true, version: 1 });
        // The same rule again, naming the version it has, writes nothing.
        expect((await setErpItemStockRule(owner, item, { expectedVersion: 1, tracking: 'LOT', expiryTracked: true })).stockRule.version).toBe(1);
        expect(await reasonOf(setErpItemStockRule(owner, item, { expectedVersion: 0, tracking: 'NONE' }))).toBe('ERP_STALE_VERSION');
        expect(await reasonOf(setErpItemStockRule(owner, service, { expectedVersion: 0, tracking: 'LOT' }))).toBe('ERP_ITEM_NOT_GOODS');
        expect(await auditCount('ERP_ITEM_STOCK_RULE_SET', item)).toBe(1);
    });

    it('keeps a unit at the ratio it was written with, in lowest terms', async () => {
        const item = await goods();
        const first = await addErpItemConversion(owner, item, { unitId: box, numerator: 24, denominator: 2 });
        expect(first).toMatchObject({ created: true, conversion: { numerator: 12, denominator: 1, active: true } });
        expect(await addErpItemConversion(owner, item, { unitId: box, numerator: 12 })).toMatchObject({ created: false, conversion: { id: first.conversion.id } });
        expect(await reasonOf(addErpItemConversion(owner, item, { unitId: box, numerator: 10 }))).toBe('ERP_ITEM_CONVERSION_EXISTS');
        expect(await reasonOf(addErpItemConversion(owner, item, { unitId: piece, numerator: 2 }))).toBe('ERP_ITEM_CONVERSION_BASE');
        expect(await reasonOf(addErpItemConversion(owner, item, { unitId: 'nope', numerator: 2 }))).toBe('ERP_UNIT_UNKNOWN');

        // A barcode counting in boxes holds the ratio until it is retired.
        const code = await addErpItemBarcode(owner, item, { barcode: 'BOX-HOLD', unitId: box });
        expect(await reasonOf(retireErpItemConversion(owner, first.conversion.id))).toBe('ERP_ITEM_CONVERSION_IN_USE');
        expect((await retireErpItemBarcode(owner, code.barcode.id)).retired).toBe(true);
        expect((await retireErpItemConversion(owner, first.conversion.id)).retired).toBe(true);
        expect((await retireErpItemConversion(owner, first.conversion.id)).retired).toBe(false);
        expect((await addErpItemConversion(owner, item, { unitId: box, numerator: 10 })).created).toBe(true);
    });

    it('finds the item, the unit and what that unit is worth from a scan', async () => {
        const item = await goods();
        await addErpItemConversion(owner, item, { unitId: box, numerator: 12 });
        await addErpItemBarcode(owner, item, { barcode: '036000291452', unitId: box });
        // The same label, read as a UPC-A or as the EAN-13 it is.
        for (const scan of ['036000291452', '0036000291452', '0036000291452\n']) {
            const found = await lookupErpBarcode(auditor, scan);
            expect(found).toMatchObject({ barcode: '0036000291452', item: { id: item }, unit: { id: box }, ratio: { numerator: 12, denominator: 1 } });
            expect(JSON.stringify(found)).not.toContain('listPrice');
        }
        expect(await reasonOf(lookupErpBarcode(auditor, '4006381333931'))).toBe('status-404');
        expect(await reasonOf(lookupErpBarcode(other, '036000291452'))).toBe('status-404');
        expect(await reasonOf(addErpItemBarcode(owner, item, { barcode: '036000291453' }))).toBe('ERP_BARCODE_CHECK_DIGIT');
        expect(await reasonOf(addErpItemBarcode(owner, item, { barcode: 'PAL-1', unitId: pallet }))).toBe('ERP_ITEM_UNIT_UNKNOWN');
        expect(await reasonOf(addErpItemBarcode(owner, service, { barcode: 'SRV-1' }))).toBe('ERP_ITEM_NOT_GOODS');
    });

    it('gives a code to one of ten items asking for it at once, and frees it when retired', async () => {
        const items: string[] = [];
        for (let i = 0; i < 10; i++) items.push(await goods());
        const results = await Promise.all(items.map((id) => reasonOf(addErpItemBarcode(owner, id, { barcode: 'SAME-CODE' }))));
        expect(results.filter((r) => r === 'resolved')).toHaveLength(1);
        expect(results.filter((r) => r === 'ERP_BARCODE_TAKEN')).toHaveLength(9);
        const held = await prisma.erpItemBarcode.findFirstOrThrow({ where: { tenantId: w.T1, barcode: 'SAME-CODE', active: true } });
        expect(await addErpItemBarcode(owner, held.itemId, { barcode: 'SAME-CODE' })).toMatchObject({ created: false, barcode: { id: held.id } });
        await retireErpItemBarcode(owner, held.id);
        expect(await reasonOf(lookupErpBarcode(owner, 'SAME-CODE'))).toBe('status-404');
        const next = items.find((id) => id !== held.itemId) as string;
        expect((await addErpItemBarcode(owner, next, { barcode: 'SAME-CODE' })).created).toBe(true);
    });

    it('lists goods only, by code or name', async () => {
        const all = await listErpStockItems(auditor, { q: 'wIdGeT' });
        expect(all.items.map((i) => i.id)).toEqual([widget]);
        expect((await listErpStockItems(auditor, { q: 'hour' })).items).toEqual([]);
        const first = await listErpStockItems(auditor, { pageSize: 1 });
        const second = await listErpStockItems(auditor, { pageSize: 1, cursor: first.nextCursor ?? undefined });
        expect(second.items[0].id).not.toBe(first.items[0].id);
    });
});

describe('supplier terms and the purchasing policy', () => {
    it('keeps one row of terms per supplier and item, in a unit the item is counted in', async () => {
        const supplier = await createErpSupplier(owner, { legalName: 'Terms Supply Ltd', countryCode: 'GB' });
        const item = await goods();
        const conversion = await addErpItemConversion(owner, item, { unitId: box, numerator: 12 });
        expect(await reasonOf(createErpSupplierItemTerm(clerk, { supplierId: supplier.id, itemId: item, unitPrice: '1', purchaseUnitId: pallet }))).toBe('ERP_ITEM_UNIT_UNKNOWN');
        expect(await reasonOf(createErpSupplierItemTerm(clerk, { supplierId: supplier.id, itemId: item, unitPrice: '1', minQuantity: '1.5' }))).toBe('ERP_FIELD_INVALID');
        const term = await createErpSupplierItemTerm(clerk, { supplierId: supplier.id, itemId: item, unitPrice: '9.90', purchaseUnitId: box, minQuantity: '5', leadTimeDays: 14 });
        expect(term).toMatchObject({ unitPrice: '9.90', minQuantity: '5', leadTimeDays: 14, currency: supplier.currency, version: 1 });
        expect(await reasonOf(createErpSupplierItemTerm(clerk, { supplierId: supplier.id, itemId: item, unitPrice: '8' }))).toBe('ERP_SUPPLIER_TERM_EXISTS');

        const cheaper = await updateErpSupplierItemTerm(clerk, term.id, { expectedVersion: 1, unitPrice: '9.5' });
        expect(cheaper).toMatchObject({ unitPrice: '9.5', minQuantity: '5', version: 2 });
        expect(await reasonOf(updateErpSupplierItemTerm(clerk, term.id, { expectedVersion: 1, unitPrice: '1' }))).toBe('ERP_STALE_VERSION');

        // Terms in force hold the unit; terms out of use do not, and do not come back in a unit that is gone.
        expect(await reasonOf(retireErpItemConversion(owner, conversion.conversion.id))).toBe('ERP_ITEM_CONVERSION_IN_USE');
        await updateErpSupplierItemTerm(clerk, term.id, { expectedVersion: 2, active: false });
        expect((await retireErpItemConversion(owner, conversion.conversion.id)).retired).toBe(true);
        expect(await reasonOf(updateErpSupplierItemTerm(clerk, term.id, { expectedVersion: 3, active: true }))).toBe('ERP_ITEM_UNIT_UNKNOWN');
        expect((await listErpSupplierItemTerms(reader, { supplierId: supplier.id, active: false })).items.map((t) => t.id)).toEqual([term.id]);
    });

    it('lets one of ten changes from the same page win', async () => {
        const supplier = await createErpSupplier(owner, { legalName: 'Race Supply Ltd', countryCode: 'GB' });
        const term = await createErpSupplierItemTerm(clerk, { supplierId: supplier.id, itemId: await goods(), unitPrice: '1' });
        const results = await Promise.all(Array.from({ length: 10 }, (_v, i) => reasonOf(updateErpSupplierItemTerm(clerk, term.id, { expectedVersion: 1, unitPrice: `${i + 2}` }))));
        expect(results.filter((r) => r === 'resolved')).toHaveLength(1);
        expect(results.filter((r) => r === 'ERP_STALE_VERSION')).toHaveLength(9);
        expect((await prisma.erpSupplierItemTerm.findUniqueOrThrow({ where: { id: term.id } })).version).toBe(2);
    });

    it('tolerates nothing until a policy is written, and names the version it changes', async () => {
        expect(await getErpPurchasingPolicy(auditor)).toEqual({ quantityToleranceBp: 0, priceToleranceBp: 0, amountToleranceMinor: 0, salesOrderSecondPerson: false, version: 0, updatedAt: null });
        const values = { quantityToleranceBp: 0, priceToleranceBp: 200, amountToleranceMinor: 500 };
        const results = await Promise.all([1, 2, 3].map(() => reasonOf(setErpPurchasingPolicy(owner, { expectedVersion: 0, ...values }))));
        expect(results.sort()).toEqual(['ERP_STALE_VERSION', 'ERP_STALE_VERSION', 'resolved']);
        expect(await setErpPurchasingPolicy(owner, { expectedVersion: 1, ...values, priceToleranceBp: 100 })).toMatchObject({ priceToleranceBp: 100, version: 2 });
        expect(await reasonOf(setErpPurchasingPolicy(owner, { expectedVersion: 2, ...values, priceToleranceBp: 10_001 }))).toBe('ERP_FIELD_INVALID');
    });
});

describe('who may do it', () => {
    it('asks the key each act needs, and records the refusal', async () => {
        const before = await prisma.auditLog.count({ where: { tenantId: w.T1, action: 'AUTHZ_DENIED' } });
        const refused: Array<Promise<unknown>> = [
            // Keeping stock master data and the policy is the manager's, not the editor's.
            createErpWarehouse(clerk, { warehouseCode: 'NO', warehouseLabel: 'No' }),
            setErpItemStockRule(clerk, widget, { expectedVersion: 0, tracking: 'LOT' }),
            addErpItemConversion(clerk, widget, { unitId: box, numerator: 2 }),
            addErpItemBarcode(clerk, widget, { barcode: 'NO' }),
            setErpPurchasingPolicy(clerk, { expectedVersion: 0, quantityToleranceBp: 0, priceToleranceBp: 0, amountToleranceMinor: 0 }),
            // Reading is not buying.
            createErpSupplierItemTerm(reader, { supplierId: 's', itemId: widget, unitPrice: '1' }),
            createErpSupplierItemTerm(auditor, { supplierId: 's', itemId: widget, unitPrice: '1' }),
        ];
        const reasons = await Promise.all(refused.map(reasonOf));
        expect(new Set(reasons.map((r) => r.replace(/^.*(MANAGE|PURCHASING).*$/, 'KEY')))).toEqual(new Set(['KEY']));
        expect(await prisma.auditLog.count({ where: { tenantId: w.T1, action: 'AUTHZ_DENIED' } })).toBe(before + refused.length);
    });

    it('refuses a workspace that does not hold ERP, and shows another workspace nothing', async () => {
        const without = await w.ctxOf(w.T3, 'owner3');
        // A 404 naming why, as every module read of a workspace without the module is.
        expect(await reasonOf(listErpWarehouses(without))).toBe('MODULE_NOT_GRANTED');
        expect(await reasonOf(createErpWarehouse(without, { warehouseCode: 'X', warehouseLabel: 'X' }))).toBe('MODULE_NOT_GRANTED');
        const mine = await createErpWarehouse(owner, { warehouseCode: 'MINE', warehouseLabel: 'Mine' });
        const bin = await addErpBin(owner, mine.id, { binCode: 'A1' });
        expect((await listErpWarehouses(other)).items).toEqual([]);
        expect((await listErpStockItems(other)).items).toEqual([]);
        for (const attempt of [
            getErpWarehouse(other, mine.id),
            updateErpWarehouse(other, mine.id, { expectedVersion: 1, warehouseLabel: 'Theirs' }),
            addErpBin(other, mine.id, { binCode: 'B1' }),
            updateErpBin(other, bin.id, { expectedVersion: 1, active: false }),
            getErpStockItem(other, widget),
            setErpItemStockRule(other, widget, { expectedVersion: 0, tracking: 'LOT' }),
        ]) {
            expect(await reasonOf(attempt)).toBe('status-404');
        }
        // The same code is free in another workspace.
        expect((await createErpWarehouse(other, { warehouseCode: 'MINE', warehouseLabel: 'Theirs' })).version).toBe(1);
    });

    it('holds every table to its workspace in the database, not only in the queries', async () => {
        const inA = { where: { tenantId: w.T1 } };
        const counts = (db: PrismaClient | PrismaTx) => Promise.all([
            db.erpWarehouse.count(inA), db.erpBin.count(inA), db.erpStockAuthority.count(inA), db.erpItemStockRule.count(inA),
            db.erpItemUnitConversion.count(inA), db.erpItemBarcode.count(inA), db.erpSupplierItemTerm.count(inA), db.erpPurchasingPolicy.count(inA),
        ]);
        expect((await counts(prisma)).every((n) => n > 0)).toBe(true);
        expect(await runInTenantContext(other, (db) => counts(db))).toEqual([0, 0, 0, 0, 0, 0, 0, 0]);
        await expect(runInTenantContext(other, (db) => db.erpWarehouse.create({ data: { tenantId: w.T1, warehouseCode: 'FOREIGN', warehouseLabel: 'Foreign' } }))).rejects.toThrow();
        const moved = await runInTenantContext(other, (db) => db.erpWarehouse.updateMany({ ...inA, data: { warehouseLabel: 'Taken', version: { increment: 1 } } }));
        expect(moved.count).toBe(0);
    });
});

describe('what the database refuses past the usecases', () => {
    it('opens no ERP window, no second window, and closes one once', async () => {
        const made = await createErpWarehouse(owner, { warehouseCode: 'RAW', warehouseLabel: 'Raw' });
        const open = (writer: string, from: string) => asApp(owner,
            `INSERT INTO "ErpStockAuthority" ("id","tenantId","warehouseId","writer","validFrom") VALUES (gen_random_uuid()::text,$1,$2,'${writer}'::"ErpStockWriter",${from})`,
            w.T1, made.id);
        await expect(open('ERP', 'now()')).rejects.toThrow(/ERP_STOCK_AUTHORITY_ACTIVATION/);
        await expect(open('EXTERNAL', `now() + interval '1 day'`)).rejects.toThrow(/ERP_STOCK_AUTHORITY_OVERLAP/);
        const close = (when: string) => asApp(owner, `UPDATE "ErpStockAuthority" SET "validTo" = ${when} WHERE "warehouseId" = $1`, made.id);
        await close(`now() + interval '1 second'`);
        await expect(close(`now() + interval '1 day'`)).rejects.toThrow(/ERP_STOCK_AUTHORITY_FIXED/);
        // Before the one that ended, or over its end: two writers for a moment.
        await expect(open('EXTERNAL', `now() - interval '1 day'`)).rejects.toThrow(/ERP_STOCK_AUTHORITY_OVERLAP/);
        expect(await open('EXTERNAL', `now() + interval '1 day'`)).toBe(1);
    });

    it('keeps codes, base units, ratios and barcodes as they were written', async () => {
        const made = await createErpWarehouse(owner, { warehouseCode: 'KEEP', warehouseLabel: 'Keep' });
        const bin = await addErpBin(owner, made.id, { binCode: 'K1' });
        const item = await goods();
        const { conversion } = await addErpItemConversion(owner, item, { unitId: box, numerator: 12 });
        const { barcode } = await addErpItemBarcode(owner, item, { barcode: 'KEEP-1', unitId: box });
        const attempts: Array<[string, string, RegExp]> = [
            [`UPDATE "ErpWarehouse" SET "warehouseCode" = 'NEW', "version" = "version" + 1 WHERE "id" = $1`, made.id, /ERP_WAREHOUSE_FIXED/],
            [`UPDATE "ErpWarehouse" SET "warehouseLabel" = 'No version' WHERE "id" = $1`, made.id, /ERP_WAREHOUSE_FIXED/],
            [`UPDATE "ErpBin" SET "binUse" = 'QUARANTINE', "version" = "version" + 1 WHERE "id" = $1`, bin.id, /ERP_BIN_FIXED/],
            [`UPDATE "ErpItem" SET "unitId" = '${box}' WHERE "id" = $1`, item, /ERP_ITEM_BASE_FIXED/],
            [`UPDATE "ErpItem" SET "itemKind" = 'SERVICE' WHERE "id" = $1`, item, /ERP_ITEM_BASE_FIXED/],
            [`UPDATE "ErpUnit" SET "quantityDecimals" = 3 WHERE "id" = $1`, piece, /ERP_ITEM_BASE_FIXED/],
            [`UPDATE "ErpItemUnitConversion" SET "numerator" = 10 WHERE "id" = $1`, conversion.id, /ERP_ITEM_CONVERSION_FIXED/],
            [`UPDATE "ErpItemUnitConversion" SET "active" = false, "retiredAt" = now() WHERE "id" = $1`, conversion.id, /ERP_ITEM_CONVERSION_IN_USE/],
            [`UPDATE "ErpItemBarcode" SET "itemId" = '${widget}' WHERE "id" = $1`, barcode.id, /ERP_ITEM_BARCODE_FIXED/],
        ];
        for (const [sql, id, code] of attempts) await expect(asApp(owner, sql, id)).rejects.toThrow(code);
    });

    it('gives the application no DELETE, and no row of a module the context does not hold', async () => {
        for (const table of ['ErpWarehouse', 'ErpBin', 'ErpStockAuthority', 'ErpItemStockRule', 'ErpItemUnitConversion', 'ErpItemBarcode', 'ErpSupplierItemTerm', 'ErpPurchasingPolicy']) {
            await expect(asApp(owner, `DELETE FROM "${table}"`)).rejects.toThrow(/permission denied/);
        }
        const blind = { ...owner, heldModules: [] };
        expect(await runInTenantContext(blind, (db) => db.erpWarehouse.count({ where: { tenantId: w.T1 } }))).toBe(0);
    });
});
