/**
 * How an item is kept in stock (Inflect Business P25.1a): whether its lots or
 * serial numbers are tracked, the other units it is counted in, and the
 * barcodes that name it.
 *
 * Rules a careless edit undoes:
 * - Stock is always written in the item's BASE unit. A conversion says what
 *   one other unit is worth as a ratio in lowest terms, and is never
 *   rewritten: it is retired and a new one written, because a box of 12 that
 *   became a box of 10 would change what a printed label means. It is not
 *   retired while a barcode or a supplier's terms count in it (here and in
 *   the trigger).
 * - A barcode names one item and unit in the workspace while it is in force.
 *   It is retired, never moved to another item.
 * - The reads carry the item's label, unit and rule themselves, so somebody
 *   holding `erp_inventory.view` alone (the auditor, a warehouse worker) needs
 *   no key of the books to work with an item. They carry no price.
 */
import type { ErpStockTracking, Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError, notFound } from '@/lib/errors/types';
import { parseBarcode } from '@/lib/erp/barcode';
import { erpNameKey } from '@/lib/erp/normalize';
import { BASE_RATIO, reduceRatio, type UnitRatio } from '@/lib/erp/quantity';
import { assertErpInventory, erpPageSize, erpStaleVersion, isErpRecordId } from './policy';
import { runStockTx } from './stock-journal';
import { lockErpStockMaster } from './warehouses';
import { escapeLike } from '@/lib/db/like-text';

const unitSelect = { id: true, unitCode: true, unitLabel: true, quantityDecimals: true } satisfies Prisma.ErpUnitSelect;

const stockItemSelect = {
    id: true, sku: true, itemLabel: true, itemKind: true, status: true,
    unit: { select: unitSelect },
    stockRule: { select: { tracking: true, expiryTracked: true, version: true } },
} satisfies Prisma.ErpItemSelect;

const conversionSelect = {
    id: true, unitId: true, numerator: true, denominator: true, active: true, retiredAt: true, createdAt: true,
    unit: { select: unitSelect },
} satisfies Prisma.ErpItemUnitConversionSelect;

const barcodeSelect = {
    id: true, barcode: true, itemId: true, unitId: true, active: true, retiredAt: true, createdAt: true,
} satisfies Prisma.ErpItemBarcodeSelect;

type StockItemRow = Prisma.ErpItemGetPayload<{ select: typeof stockItemSelect }>;
export type ErpItemConversionView = Prisma.ErpItemUnitConversionGetPayload<{ select: typeof conversionSelect }>;
export type ErpItemBarcodeView = Prisma.ErpItemBarcodeGetPayload<{ select: typeof barcodeSelect }>;

export interface ErpItemStockRuleView {
    tracking: ErpStockTracking;
    expiryTracked: boolean;
    /** 0 while no rule was written: the item is counted, not tracked. */
    version: number;
}
export type ErpStockItemView = Omit<StockItemRow, 'stockRule'> & { stockRule: ErpItemStockRuleView };

const NO_RULE: ErpItemStockRuleView = { tracking: 'NONE', expiryTracked: false, version: 0 };
const PARTS_MAX = 200;

function stockItemView(row: StockItemRow): ErpStockItemView {
    return { ...row, stockRule: row.stockRule ?? NO_RULE };
}

// ─── Reading ────────────────────────────────────────────────────────────────

/** The goods of the workspace, with how each is counted and tracked; `ids` reads the named ones. */
export async function listErpStockItems(
    ctx: RequestContext, query: { q?: string; status?: 'ACTIVE' | 'ARCHIVED'; ids?: readonly string[]; cursor?: string; pageSize?: number } = {},
): Promise<{ items: ErpStockItemView[]; nextCursor: string | null }> {
    await assertErpInventory(ctx, 'view', 'ErpItem');
    const take = erpPageSize(query.pageSize);
    const key = query.q ? erpNameKey(query.q) : '';
    return runInTenantContext(ctx, async (db) => {
        const rows = await db.erpItem.findMany({
            where: {
                tenantId: ctx.tenantId,
                itemKind: 'GOODS',
                ...(query.ids ? { id: { in: query.ids.filter(isErpRecordId) } } : {}),
                ...(query.status ? { status: query.status } : {}),
                ...(key ? { OR: [{ itemLabelKey: { contains: escapeLike(key) } }, { sku: { contains: escapeLike(query.q?.trim() ?? ''), mode: 'insensitive' } }] } : {}),
            },
            orderBy: [{ sku: 'asc' }, { id: 'asc' }],
            ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
            take: take + 1,
            select: stockItemSelect,
        });
        const page = rows.slice(0, take);
        return { items: page.map(stockItemView), nextCursor: rows.length > take ? page[page.length - 1].id : null };
    });
}

async function readStockItem(db: PrismaTx, ctx: RequestContext, itemId: string): Promise<ErpStockItemView> {
    const row = isErpRecordId(itemId)
        ? await db.erpItem.findFirst({ where: { tenantId: ctx.tenantId, id: itemId }, select: stockItemSelect })
        : null;
    if (!row) throw notFound('Item not found.');
    return stockItemView(row);
}

/** An item as stock: its rule, and its units and barcodes, retired ones too. */
export async function getErpStockItem(ctx: RequestContext, itemId: string) {
    await assertErpInventory(ctx, 'view', 'ErpItem', itemId);
    return runInTenantContext(ctx, async (db) => {
        const item = await readStockItem(db, ctx, itemId);
        const conversions = await db.erpItemUnitConversion.findMany({
            where: { tenantId: ctx.tenantId, itemId },
            orderBy: [{ active: 'desc' }, { createdAt: 'desc' }, { id: 'asc' }],
            take: PARTS_MAX,
            select: conversionSelect,
        });
        const barcodes = await db.erpItemBarcode.findMany({
            where: { tenantId: ctx.tenantId, itemId },
            orderBy: [{ active: 'desc' }, { createdAt: 'desc' }, { id: 'asc' }],
            take: PARTS_MAX,
            select: barcodeSelect,
        });
        return { item, conversions, barcodes };
    });
}

/** Goods this workspace still trades, for a write; anything else is refused by name. */
async function readGoodsToChange(db: PrismaTx, ctx: RequestContext, itemId: string): Promise<ErpStockItemView> {
    const item = await readStockItem(db, ctx, itemId);
    if (item.itemKind !== 'GOODS') throw badRequest('Only goods are kept in stock.', { reason: 'ERP_ITEM_NOT_GOODS' });
    if (item.status !== 'ACTIVE') throw new ConflictError('This item is archived.', { reason: 'ERP_ITEM_ARCHIVED' });
    return item;
}

/**
 * What one `unitId` is worth in the item's base unit now, or null where the
 * item is not counted in it. The one place a purchase or a scan asks.
 */
export async function readErpUnitRatioInTx(db: PrismaTx, tenantId: string, item: { id: string; unit: { id: string } }, unitId: string): Promise<UnitRatio | null> {
    if (unitId === item.unit.id) return BASE_RATIO;
    return db.erpItemUnitConversion.findFirst({
        where: { tenantId, itemId: item.id, unitId, active: true },
        select: { numerator: true, denominator: true },
    });
}

function unitUnknown(): Error {
    return badRequest('This item is not counted in that unit. Add the unit to the item first.', { reason: 'ERP_ITEM_UNIT_UNKNOWN' });
}

// ─── Tracking ───────────────────────────────────────────────────────────────

/**
 * Set how an item is tracked. `expectedVersion` 0 says no rule is written yet.
 * Once the item has moved in stock its tracking is kept (trigger).
 */
export async function setErpItemStockRule(
    ctx: RequestContext, itemId: string, input: { expectedVersion: number; tracking: ErpStockTracking; expiryTracked?: boolean },
): Promise<ErpStockItemView> {
    await assertErpInventory(ctx, 'manage', 'ErpItemStockRule', itemId);
    const expiryTracked = input.expiryTracked ?? false;
    if (expiryTracked && input.tracking !== 'LOT') {
        throw badRequest('Expiry dates are kept on lots, so the item must be tracked by lot.', { reason: 'ERP_ITEM_EXPIRY_NEEDS_LOTS' });
    }
    return runStockTx(ctx, async (db) => {
        await lockErpStockMaster(db, ctx.tenantId);
        const item = await readGoodsToChange(db, ctx, itemId);
        if (item.stockRule.version !== input.expectedVersion) throw erpStaleVersion('tracking rule', item.stockRule);
        if (item.stockRule.version > 0 && item.stockRule.tracking === input.tracking && item.stockRule.expiryTracked === expiryTracked) return item;
        if (item.stockRule.version === 0) {
            await db.erpItemStockRule.create({
                data: { tenantId: ctx.tenantId, itemId, tracking: input.tracking, expiryTracked, createdByUserId: ctx.userId ?? null },
            });
        } else {
            await db.erpItemStockRule.updateMany({
                where: { tenantId: ctx.tenantId, itemId, version: input.expectedVersion },
                data: { tracking: input.tracking, expiryTracked, version: { increment: 1 } },
            });
        }
        const latest = await readStockItem(db, ctx, itemId);
        await logEvent(db, ctx, {
            action: 'ERP_ITEM_STOCK_RULE_SET', entityType: 'ErpItemStockRule', entityId: itemId,
            detailsJson: {
                category: 'custom', event: 'erp_item_stock_rule_set',
                before: { tracking: item.stockRule.tracking, expiryTracked: item.stockRule.expiryTracked },
                after: { tracking: input.tracking, expiryTracked }, version: latest.stockRule.version,
            },
        });
        return latest;
    });
}

// ─── Units an item is counted in ────────────────────────────────────────────

/** Count the item in another unit: one of it is `numerator / denominator` base units. */
export async function addErpItemConversion(
    ctx: RequestContext, itemId: string, input: { unitId: string; numerator: number; denominator?: number },
): Promise<{ conversion: ErpItemConversionView; created: boolean }> {
    await assertErpInventory(ctx, 'manage', 'ErpItemUnitConversion', itemId);
    const ratio = reduceRatio(input.numerator, input.denominator ?? 1);
    if (!ratio) throw badRequest('A unit is worth a ratio of whole numbers from 1 to 1000000.', { reason: 'ERP_FIELD_INVALID', field: 'numerator' });
    return runInTenantContext(ctx, async (db) => {
        await lockErpStockMaster(db, ctx.tenantId);
        const item = await readGoodsToChange(db, ctx, itemId);
        if (input.unitId === item.unit.id) {
            throw badRequest('That is the item’s own unit.', { reason: 'ERP_ITEM_CONVERSION_BASE' });
        }
        const inForce = await db.erpItemUnitConversion.findFirst({
            where: { tenantId: ctx.tenantId, itemId, unitId: input.unitId, active: true }, select: conversionSelect,
        });
        if (inForce) {
            if (inForce.numerator === ratio.numerator && inForce.denominator === ratio.denominator) return { conversion: inForce, created: false };
            throw new ConflictError('The item is already counted in this unit with another figure. Retire that one first.', {
                reason: 'ERP_ITEM_CONVERSION_EXISTS', conversionId: inForce.id,
            });
        }
        const unit = isErpRecordId(input.unitId)
            ? await db.erpUnit.findFirst({ where: { tenantId: ctx.tenantId, id: input.unitId, active: true }, select: { id: true } })
            : null;
        if (!unit) throw badRequest('That unit is not an active unit of this workspace.', { reason: 'ERP_UNIT_UNKNOWN' });
        const conversion = await db.erpItemUnitConversion.create({
            data: { tenantId: ctx.tenantId, itemId, unitId: input.unitId, ...ratio, createdByUserId: ctx.userId ?? null },
            select: conversionSelect,
        });
        await logEvent(db, ctx, {
            action: 'ERP_ITEM_CONVERSION_ADDED', entityType: 'ErpItemUnitConversion', entityId: conversion.id,
            detailsJson: { category: 'custom', event: 'erp_item_conversion_added', itemId, unitId: input.unitId, ...ratio },
        });
        return { conversion, created: true };
    });
}

/** Stop counting the item in a unit. Refused while a barcode or a supplier's terms use it. */
export async function retireErpItemConversion(ctx: RequestContext, conversionId: string): Promise<{ conversion: ErpItemConversionView; retired: boolean }> {
    await assertErpInventory(ctx, 'manage', 'ErpItemUnitConversion', conversionId);
    if (!isErpRecordId(conversionId)) throw notFound('Unit conversion not found.');
    return runInTenantContext(ctx, async (db) => {
        await lockErpStockMaster(db, ctx.tenantId);
        const where = { tenantId: ctx.tenantId, id: conversionId };
        const current = await db.erpItemUnitConversion.findFirst({ where, select: { ...conversionSelect, itemId: true } });
        if (!current) throw notFound('Unit conversion not found.');
        const { itemId, ...conversion } = current;
        if (!conversion.active) return { conversion, retired: false };
        const barcodes = await db.erpItemBarcode.count({ where: { tenantId: ctx.tenantId, itemId, unitId: conversion.unitId, active: true } });
        const supplierTerms = await db.erpSupplierItemTerm.count({ where: { tenantId: ctx.tenantId, itemId, purchaseUnitId: conversion.unitId, active: true } });
        if (barcodes + supplierTerms > 0) {
            throw new ConflictError('A barcode or a supplier’s terms count this item in this unit. Retire those first.', {
                reason: 'ERP_ITEM_CONVERSION_IN_USE', barcodes, supplierTerms,
            });
        }
        await db.erpItemUnitConversion.updateMany({ where: { ...where, active: true }, data: { active: false, retiredAt: new Date(), retiredByUserId: ctx.userId ?? null } });
        const latest = await db.erpItemUnitConversion.findFirstOrThrow({ where, select: conversionSelect });
        await logEvent(db, ctx, {
            action: 'ERP_ITEM_CONVERSION_RETIRED', entityType: 'ErpItemUnitConversion', entityId: conversionId,
            detailsJson: { category: 'custom', event: 'erp_item_conversion_retired', itemId, unitId: conversion.unitId },
        });
        return { conversion: latest, retired: true };
    });
}

// ─── Barcodes ───────────────────────────────────────────────────────────────

function barcodeOf(value: unknown): string {
    const parsed = parseBarcode(value);
    if (parsed.ok) return parsed.barcode;
    if (parsed.failure === 'CHECK_DIGIT') {
        throw badRequest('The last digit of this barcode does not match the others. Check it against the label.', { reason: 'ERP_BARCODE_CHECK_DIGIT' });
    }
    throw badRequest('A barcode is 1 to 64 Latin letters, digits and signs.', { reason: 'ERP_FIELD_INVALID', field: 'barcode' });
}

/** Give an item a barcode, for one unit of it (its base unit unless named). */
export async function addErpItemBarcode(
    ctx: RequestContext, itemId: string, input: { barcode: string; unitId?: string },
): Promise<{ barcode: ErpItemBarcodeView; created: boolean }> {
    await assertErpInventory(ctx, 'manage', 'ErpItemBarcode', itemId);
    const code = barcodeOf(input.barcode);
    return runInTenantContext(ctx, async (db) => {
        await lockErpStockMaster(db, ctx.tenantId);
        const item = await readGoodsToChange(db, ctx, itemId);
        const unitId = input.unitId ?? item.unit.id;
        const holder = await db.erpItemBarcode.findFirst({ where: { tenantId: ctx.tenantId, barcode: code, active: true }, select: barcodeSelect });
        if (holder) {
            if (holder.itemId === itemId && holder.unitId === unitId) return { barcode: holder, created: false };
            throw new ConflictError('This barcode already names an item. Retire it there first.', {
                reason: 'ERP_BARCODE_TAKEN', itemId: holder.itemId, unitId: holder.unitId,
            });
        }
        if (!(await readErpUnitRatioInTx(db, ctx.tenantId, item, unitId))) throw unitUnknown();
        const barcode = await db.erpItemBarcode.create({
            data: { tenantId: ctx.tenantId, barcode: code, itemId, unitId, createdByUserId: ctx.userId ?? null },
            select: barcodeSelect,
        });
        await logEvent(db, ctx, {
            action: 'ERP_ITEM_BARCODE_ADDED', entityType: 'ErpItemBarcode', entityId: barcode.id,
            detailsJson: { category: 'custom', event: 'erp_item_barcode_added', itemId, unitId, barcode: code },
        });
        return { barcode, created: true };
    });
}

/** Take a barcode out of force; another item may then carry it. */
export async function retireErpItemBarcode(ctx: RequestContext, barcodeId: string): Promise<{ barcode: ErpItemBarcodeView; retired: boolean }> {
    await assertErpInventory(ctx, 'manage', 'ErpItemBarcode', barcodeId);
    if (!isErpRecordId(barcodeId)) throw notFound('Barcode not found.');
    return runInTenantContext(ctx, async (db) => {
        const where = { tenantId: ctx.tenantId, id: barcodeId };
        const updated = await db.erpItemBarcode.updateMany({ where: { ...where, active: true }, data: { active: false, retiredAt: new Date(), retiredByUserId: ctx.userId ?? null } });
        const barcode = await db.erpItemBarcode.findFirst({ where, select: barcodeSelect });
        if (!barcode) throw notFound('Barcode not found.');
        if (updated.count !== 1) return { barcode, retired: false };
        await logEvent(db, ctx, {
            action: 'ERP_ITEM_BARCODE_RETIRED', entityType: 'ErpItemBarcode', entityId: barcodeId,
            detailsJson: { category: 'custom', event: 'erp_item_barcode_retired', itemId: barcode.itemId, barcode: barcode.barcode },
        });
        return { barcode, retired: true };
    });
}

export interface ErpBarcodeLookup {
    barcode: string;
    item: ErpStockItemView;
    unit: Prisma.ErpUnitGetPayload<{ select: typeof unitSelect }>;
    /** One scanned unit is `numerator / denominator` base units. */
    ratio: UnitRatio;
}

/** What a scanned code names: the item, the unit on the label and its worth in base units. */
export async function lookupErpBarcode(ctx: RequestContext, value: string): Promise<ErpBarcodeLookup> {
    await assertErpInventory(ctx, 'view', 'ErpItemBarcode');
    const parsed = parseBarcode(value);
    // A code that could not have been stored names nothing: the same 404.
    if (!parsed.ok) throw notFound('No item carries this barcode.');
    return runInTenantContext(ctx, async (db) => {
        const row = await db.erpItemBarcode.findFirst({
            where: { tenantId: ctx.tenantId, barcode: parsed.barcode, active: true },
            select: { barcode: true, item: { select: stockItemSelect }, unit: { select: unitSelect } },
        });
        if (!row) throw notFound('No item carries this barcode.');
        const ratio = await readErpUnitRatioInTx(db, ctx.tenantId, row.item, row.unit.id);
        // The trigger keeps a conversion in force while a barcode uses it.
        if (!ratio) throw new ConflictError('This barcode’s unit is no longer one of the item’s units.', { reason: 'ERP_ITEM_UNIT_UNKNOWN' });
        return { barcode: row.barcode, item: stockItemView(row.item), unit: row.unit, ratio };
    });
}
