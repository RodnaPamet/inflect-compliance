/**
 * What somebody asked for, as journal lines (Inflect Business P25.2a).
 *
 * Each builder runs under the locks of `lockStockInTx` and returns the lines
 * for `postStockMovementInTx`; none of them writes a movement. They are what
 * a receipt against an order, a transfer and an order's dispatch share with
 * the direct usecases (`stock-movements.ts`):
 *
 * - `receiptLinesInTx`: a delivery, split over lots and serials, which it
 *   records where they are new;
 * - `allocateLinesInTx`: free stock, soonest expiry first, for a reservation,
 *   a dispatch or a transfer;
 * - `reservationLinesInTx`: what a reservation still holds, released or
 *   taken out.
 *
 * A quantity is parsed in the unit it was entered in and converted exactly;
 * a line that is split names its parts in the base unit.
 *
 * @module usecases/erp/stock-lines
 */
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { badRequest, ConflictError, notFound } from '@/lib/errors/types';
import { dateAsDay, dayAsDate, isCalendarDay } from '@/lib/erp/books';
import { BASE_RATIO, formatQuantity, parseQuantity, QUANTITY_SCALE, quantityOf, toBaseQuantity, type UnitRatio } from '@/lib/erp/quantity';
import { allocateFefo, stockCodeOf, sumAvailability, type FefoCandidate } from '@/lib/erp/stock';
import { ERP_STOCK_LINES_MAX, type StockLineInput } from './stock-journal';
import { isErpRecordId } from './policy';

/** The most balances of the named items in one warehouse an allocation reads; more is refused, never cut. */
export const ERP_STOCK_BALANCES_MAX = 5000;

const ZERO = BigInt(0);

export function invalidStockField(field: string, message: string): never {
    throw badRequest(message, { reason: 'ERP_FIELD_INVALID', field });
}

/** A list of asked lines, 1 to the journal's cap. */
export function askedLines<T>(raw: readonly T[] | undefined, field = 'lines'): readonly T[] {
    if (!Array.isArray(raw) || raw.length < 1 || raw.length > ERP_STOCK_LINES_MAX) {
        invalidStockField(field, 'Between 1 and 1000 lines are required.');
    }
    return raw;
}

// ─── The items and the bins ───────────────────────────────────────────────

export interface StockItem {
    id: string;
    sku: string;
    active: boolean;
    tracking: 'NONE' | 'LOT' | 'SERIAL';
    expiryTracked: boolean;
    baseUnitId: string;
    unitCode: string;
    decimals: number;
    units: ReadonlyMap<string, { unitCode: string; decimals: number; ratio: UnitRatio }>;
}

/** The goods named, with their tracking and the units they are counted in. */
export async function readStockItemsInTx(db: PrismaTx, ctx: RequestContext, itemIds: readonly string[]): Promise<Map<string, StockItem>> {
    const ids = [...new Set(itemIds)];
    if (ids.some((id) => !isErpRecordId(id))) throw notFound('Item not found.');
    const rows = await db.erpItem.findMany({
        where: { tenantId: ctx.tenantId, id: { in: ids } },
        select: {
            id: true, sku: true, itemKind: true, status: true, unitId: true,
            unit: { select: { unitCode: true, quantityDecimals: true } },
            stockRule: { select: { tracking: true, expiryTracked: true } },
            conversions: {
                where: { active: true }, take: 100,
                select: { unitId: true, numerator: true, denominator: true, unit: { select: { unitCode: true, quantityDecimals: true } } },
            },
        },
        take: ERP_STOCK_LINES_MAX,
    });
    if (rows.length !== ids.length) throw notFound('Item not found.');
    const items = new Map<string, StockItem>();
    for (const r of rows) {
        if (r.itemKind !== 'GOODS') throw new ConflictError('Only goods are kept in stock.', { reason: 'ERP_ITEM_NOT_GOODS' });
        const units = new Map([[r.unitId, { unitCode: r.unit.unitCode, decimals: r.unit.quantityDecimals, ratio: BASE_RATIO }]]);
        for (const c of r.conversions) {
            units.set(c.unitId, {
                unitCode: c.unit.unitCode, decimals: c.unit.quantityDecimals, ratio: { numerator: c.numerator, denominator: c.denominator },
            });
        }
        items.set(r.id, {
            id: r.id, sku: r.sku, active: r.status === 'ACTIVE', tracking: r.stockRule?.tracking ?? 'NONE',
            expiryTracked: r.stockRule?.expiryTracked ?? false, baseUnitId: r.unitId, unitCode: r.unit.unitCode,
            decimals: r.unit.quantityDecimals, units,
        });
    }
    return items;
}

function itemOf(items: ReadonlyMap<string, StockItem>, itemId: string): StockItem {
    const item = items.get(itemId);
    if (!item) throw notFound('Item not found.');
    return item;
}

export interface StockBin { id: string; binCode: string; binUse: 'STORAGE' | 'QUARANTINE'; active: boolean }

/** The bins named, all in this warehouse. */
export async function readStockBinsInTx(db: PrismaTx, ctx: RequestContext, warehouseId: string, binIds: readonly string[]): Promise<Map<string, StockBin>> {
    const ids = [...new Set(binIds)];
    if (ids.some((id) => !isErpRecordId(id))) throw notFound('Bin not found.');
    const rows = await db.erpBin.findMany({
        where: { tenantId: ctx.tenantId, warehouseId, id: { in: ids } },
        select: { id: true, binCode: true, binUse: true, active: true },
        take: ERP_STOCK_LINES_MAX * 2,
    });
    if (rows.length !== ids.length) throw notFound('Bin not found.');
    return new Map(rows.map((b) => [b.id, b]));
}

export interface EnteredQuantity { base: bigint; text: string; unitCode: string }

/** A quantity as entered, in base units, exactly. */
export function enteredQuantity(item: StockItem, quantity: unknown, unitId: string | null | undefined): EnteredQuantity {
    const unit = item.units.get(unitId ?? item.baseUnitId);
    if (!unit) throw badRequest('The item is not counted in that unit.', { reason: 'ERP_ITEM_UNIT_UNKNOWN', field: 'unitId', itemId: item.id });
    const parsed = parseQuantity(quantity, { decimals: unit.decimals });
    if (!parsed.ok) invalidStockField('quantity', 'A quantity is a positive number within its unit\'s decimals.');
    const base = toBaseQuantity(parsed.micro, unit.ratio, item.decimals);
    if (!base.ok) invalidStockField('quantity', 'That quantity does not convert exactly into the item\'s base unit.');
    return { base: base.micro, text: parsed.text, unitCode: unit.unitCode };
}

function askedCode(field: string, raw: unknown): string {
    const code = stockCodeOf(raw);
    if (code === null) invalidStockField(field, 'A lot or serial number is 1 to 64 letters, digits and . _ - / + # : ( ).');
    return code;
}

/** The serial numbers of a line, normalised, without repeats. */
function askedSerials(raw: readonly string[] | null | undefined): string[] {
    const codes = (raw ?? []).map((c) => askedCode('serialCodes', c));
    if (new Set(codes).size !== codes.length) invalidStockField('serialCodes', 'A serial number is named once.');
    return codes;
}

// ─── Receiving ────────────────────────────────────────────────────────────

export interface StockReceiptLineRequest {
    itemId: string;
    binId: string;
    /** In `unitId`, else in the base unit. Left out for serial numbers, which are counted. */
    quantity?: string | null;
    unitId?: string | null;
    lotCode?: string | null;
    /** The lot's last good day, `YYYY-MM-DD`: required exactly where the item's rule tracks it. */
    expiryDay?: string | null;
    serialCodes?: readonly string[] | null;
    sourceLineId?: string | null;
}

interface LotAsk { itemId: string; lotCode: string; expiryDay: string | null }
interface SerialAsk { itemId: string; serialCode: string }

/** A lot or serial by its item and number. */
export const stockPairKey = (itemId: string, code: string): string => `${itemId}:${code}`;

/** The lots named, written where they are new. A lot has one expiry for good. */
export async function ensureStockLotsInTx(db: PrismaTx, ctx: RequestContext, asks: readonly LotAsk[]): Promise<Map<string, string>> {
    const wanted = new Map<string, LotAsk>();
    for (const ask of asks) {
        const prior = wanted.get(stockPairKey(ask.itemId, ask.lotCode));
        if (prior && prior.expiryDay !== ask.expiryDay) refuseExpiry();
        wanted.set(stockPairKey(ask.itemId, ask.lotCode), ask);
    }
    if (wanted.size === 0) return new Map();
    const where = {
        tenantId: ctx.tenantId,
        itemId: { in: [...new Set(asks.map((a) => a.itemId))] },
        lotCode: { in: [...new Set(asks.map((a) => a.lotCode))] },
    };
    const known = await db.erpStockLot.findMany({ where, select: { itemId: true, lotCode: true, expiryDay: true }, take: ERP_STOCK_BALANCES_MAX });
    for (const lot of known) {
        const ask = wanted.get(stockPairKey(lot.itemId, lot.lotCode));
        if (!ask) continue;
        if ((lot.expiryDay ? dateAsDay(lot.expiryDay) : null) !== ask.expiryDay) refuseExpiry();
        wanted.delete(stockPairKey(lot.itemId, lot.lotCode));
    }
    if (wanted.size > 0) {
        await db.erpStockLot.createMany({
            data: [...wanted.values()].map((a) => ({
                tenantId: ctx.tenantId, itemId: a.itemId, lotCode: a.lotCode,
                expiryDay: a.expiryDay === null ? null : dayAsDate(a.expiryDay), createdByUserId: ctx.userId,
            })),
        });
    }
    const rows = await db.erpStockLot.findMany({ where, select: { id: true, itemId: true, lotCode: true }, take: ERP_STOCK_BALANCES_MAX });
    return new Map(rows.map((r) => [stockPairKey(r.itemId, r.lotCode), r.id]));
}

function refuseExpiry(): never {
    throw new ConflictError('That lot was received with another expiry day.', { reason: 'ERP_STOCK_LOT_EXPIRY_DIFFERS' });
}

/** The serial numbers named, written where they are new. */
export async function ensureStockSerialsInTx(db: PrismaTx, ctx: RequestContext, asks: readonly SerialAsk[]): Promise<Map<string, string>> {
    if (asks.length === 0) return new Map();
    const where = {
        tenantId: ctx.tenantId,
        itemId: { in: [...new Set(asks.map((a) => a.itemId))] },
        serialCode: { in: [...new Set(asks.map((a) => a.serialCode))] },
    };
    const select = { id: true, itemId: true, serialCode: true } as const;
    const known = await db.erpStockSerial.findMany({ where, select, take: ERP_STOCK_BALANCES_MAX });
    const have = new Set(known.map((k) => stockPairKey(k.itemId, k.serialCode)));
    const missing = asks.filter((a) => !have.has(stockPairKey(a.itemId, a.serialCode)));
    if (missing.length === 0) return new Map(known.map((r) => [stockPairKey(r.itemId, r.serialCode), r.id]));
    await db.erpStockSerial.createMany({
        data: missing.map((a) => ({ tenantId: ctx.tenantId, itemId: a.itemId, serialCode: a.serialCode, createdByUserId: ctx.userId })),
    });
    const rows = await db.erpStockSerial.findMany({ where, select, take: ERP_STOCK_BALANCES_MAX });
    return new Map(rows.map((r) => [stockPairKey(r.itemId, r.serialCode), r.id]));
}

export interface ArrivingUnit {
    itemId: string;
    binId: string;
    lotCode: string | null;
    expiryDay: string | null;
    serialCode: string | null;
    quantity: EnteredQuantity;
    sourceLineId: string | null;
}

/**
 * What arrives, one entry per bin and lot or per unit: the item's rule is
 * asked, and nothing is written. A delivery of one item over two lots is two
 * request lines.
 */
export function arrivingUnits(items: ReadonlyMap<string, StockItem>, lines: readonly StockReceiptLineRequest[]): ArrivingUnit[] {
    const units: ArrivingUnit[] = [];
    const serials = new Set<string>();
    for (const line of lines) {
        const item = itemOf(items, line.itemId);
        const sourceLineId = line.sourceLineId ?? null;
        const base = { itemId: item.id, binId: line.binId, sourceLineId };
        if (item.tracking !== 'LOT' && (line.lotCode || line.expiryDay)) {
            invalidStockField('lotCode', 'This item is not kept in lots.');
        }
        if (item.tracking !== 'SERIAL' && line.serialCodes?.length) {
            invalidStockField('serialCodes', 'This item is not kept by serial number.');
        }
        if (item.tracking === 'SERIAL') {
            const codes = askedSerials(line.serialCodes);
            if (codes.length === 0) invalidStockField('serialCodes', 'This item is received by serial number.');
            if (line.quantity != null && enteredQuantity(item, line.quantity, line.unitId).base !== BigInt(codes.length) * QUANTITY_SCALE) {
                invalidStockField('quantity', 'The quantity is not the number of serial numbers named.');
            }
            for (const serialCode of codes) {
                if (serials.has(stockPairKey(item.id, serialCode))) invalidStockField('serialCodes', 'A serial number is named once.');
                serials.add(stockPairKey(item.id, serialCode));
                units.push({ ...base, lotCode: null, expiryDay: null, serialCode, quantity: oneUnit(item) });
            }
            continue;
        }
        const quantity = enteredQuantity(item, line.quantity, line.unitId);
        if (item.tracking === 'NONE') {
            units.push({ ...base, lotCode: null, expiryDay: null, serialCode: null, quantity });
            continue;
        }
        if (!line.lotCode) invalidStockField('lotCode', 'This item is received by lot.');
        const expiryDay = line.expiryDay ?? null;
        if (item.expiryTracked !== (expiryDay !== null) || (expiryDay !== null && !isCalendarDay(expiryDay))) {
            invalidStockField('expiryDay', 'A lot names its expiry day exactly where the item tracks one, as YYYY-MM-DD.');
        }
        units.push({ ...base, lotCode: askedCode('lotCode', line.lotCode), expiryDay, serialCode: null, quantity });
    }
    if (units.length > ERP_STOCK_LINES_MAX) invalidStockField('lines', 'Between 1 and 1000 lines are required.');
    return units;
}

function oneUnit(item: StockItem): EnteredQuantity {
    return { base: QUANTITY_SCALE, text: '1', unitCode: item.unitCode };
}

/** The lines of what arrives, its lots and serials written where they are new. */
export async function arrivalLinesInTx(db: PrismaTx, ctx: RequestContext, units: readonly ArrivingUnit[]): Promise<StockLineInput[]> {
    const lots = await ensureStockLotsInTx(
        db, ctx, units.flatMap((u) => (u.lotCode === null ? [] : [{ itemId: u.itemId, lotCode: u.lotCode, expiryDay: u.expiryDay }])),
    );
    const serials = await ensureStockSerialsInTx(
        db, ctx, units.flatMap((u) => (u.serialCode === null ? [] : [{ itemId: u.itemId, serialCode: u.serialCode }])),
    );
    return units.map((u) => ({
        itemId: u.itemId,
        binId: u.binId,
        lotId: u.lotCode === null ? null : (lots.get(stockPairKey(u.itemId, u.lotCode)) ?? null),
        serialId: u.serialCode === null ? null : (serials.get(stockPairKey(u.itemId, u.serialCode)) ?? null),
        onHandDelta: u.quantity.base,
        reservedDelta: ZERO,
        quantityText: u.quantity.text,
        unitCode: u.quantity.unitCode,
        sourceLineId: u.sourceLineId,
    }));
}

/** The lines of a delivery into one warehouse. */
export async function receiptLinesInTx(
    db: PrismaTx,
    ctx: RequestContext,
    input: { warehouseId: string; items: ReadonlyMap<string, StockItem>; lines: readonly StockReceiptLineRequest[] },
): Promise<StockLineInput[]> {
    const bins = await readStockBinsInTx(db, ctx, input.warehouseId, input.lines.map((l) => l.binId));
    if ([...bins.values()].some((b) => !b.active)) throw new ConflictError('That bin is retired.', { reason: 'ERP_BIN_INACTIVE' });
    for (const line of input.lines) {
        if (!itemOf(input.items, line.itemId).active) {
            throw new ConflictError('That item is archived.', { reason: 'ERP_ITEM_ARCHIVED', itemId: line.itemId });
        }
    }
    return arrivalLinesInTx(db, ctx, arrivingUnits(input.items, input.lines));
}

// ─── Allocating ───────────────────────────────────────────────────────────

export interface StockAllocationRequest {
    itemId: string;
    /** In `unitId`, else in the base unit. Left out for serial numbers, which are counted. */
    quantity?: string | null;
    unitId?: string | null;
    /** Only from this bin, this lot or these units; anywhere free otherwise. */
    binId?: string | null;
    lotCode?: string | null;
    serialCodes?: readonly string[] | null;
    sourceLineId?: string | null;
}

interface Place extends FefoCandidate {
    itemId: string;
    binId: string;
    lotId: string | null;
    serialId: string | null;
}

/** Every balance on hand of the items in one warehouse, with its bin, lot and serial. */
export async function readStockPlacesInTx(db: PrismaTx, ctx: RequestContext, warehouseId: string, itemIds: readonly string[]): Promise<Place[]> {
    const rows = await db.erpStockBalance.findMany({
        where: { tenantId: ctx.tenantId, warehouseId, itemId: { in: [...new Set(itemIds)] }, onHand: { gt: 0 } },
        select: {
            balanceKey: true, itemId: true, binId: true, lotId: true, serialId: true, onHand: true, reserved: true,
            bin: { select: { binCode: true, binUse: true } }, lot: { select: { lotCode: true, expiryDay: true } }, serial: { select: { serialCode: true } },
        },
        orderBy: { balanceKey: 'asc' },
        take: ERP_STOCK_BALANCES_MAX + 1,
    });
    if (rows.length > ERP_STOCK_BALANCES_MAX) {
        throw new ConflictError('Those items are in too many places to allocate at once. Ask for fewer items.', { reason: 'ERP_STOCK_TOO_MANY_PLACES' });
    }
    return rows.map((r) => ({
        balanceKey: r.balanceKey, itemId: r.itemId, binId: r.binId, lotId: r.lotId, serialId: r.serialId,
        onHand: quantityOf(r.onHand), reserved: quantityOf(r.reserved), binUse: r.bin.binUse, binCode: r.bin.binCode,
        lotCode: r.lot?.lotCode ?? null, expiryDay: r.lot?.expiryDay ? dateAsDay(r.lot.expiryDay) : null,
        serialCode: r.serial?.serialCode ?? null,
    }));
}

export interface AllocatedPart {
    itemId: string;
    binId: string;
    lotId: string | null;
    serialId: string | null;
    quantity: EnteredQuantity;
    sourceLineId: string | null;
}

/**
 * Free stock for every line, soonest expiry first, or a refusal naming the
 * item and what is free. `day` is the day expiry is judged on.
 */
export async function allocateLinesInTx(
    db: PrismaTx,
    ctx: RequestContext,
    input: {
        warehouseId: string; day: string; items: ReadonlyMap<string, StockItem>; lines: readonly StockAllocationRequest[];
        /** Take what is free where that is less than asked, and leave telling so to the caller. Never of named serial numbers. */
        partial?: boolean;
    },
): Promise<AllocatedPart[]> {
    const places = new Map((await readStockPlacesInTx(db, ctx, input.warehouseId, input.lines.map((l) => l.itemId))).map((p) => [p.balanceKey, p]));
    const parts: AllocatedPart[] = [];
    const take = (place: Place, quantity: EnteredQuantity, sourceLineId: string | null): void => {
        // What one line took is not free for the next.
        places.set(place.balanceKey, { ...place, reserved: place.reserved + quantity.base });
        parts.push({ itemId: place.itemId, binId: place.binId, lotId: place.lotId, serialId: place.serialId, quantity, sourceLineId });
    };
    for (const line of input.lines) {
        const item = itemOf(input.items, line.itemId);
        const codes = askedSerials(line.serialCodes);
        if (codes.length > 0 && item.tracking !== 'SERIAL') invalidStockField('serialCodes', 'This item is not kept by serial number.');
        if (line.lotCode && item.tracking !== 'LOT') invalidStockField('lotCode', 'This item is not kept in lots.');
        const lotCode = line.lotCode ? askedCode('lotCode', line.lotCode) : null;
        const counted = BigInt(codes.length) * QUANTITY_SCALE;
        const asked =
            codes.length > 0 && line.quantity == null
                ? { base: counted, text: String(codes.length), unitCode: item.unitCode }
                : enteredQuantity(item, line.quantity, line.unitId);
        if (codes.length > 0 && asked.base !== counted) invalidStockField('quantity', 'The quantity is not the number of serial numbers named.');
        const wanted = new Set(codes);
        const candidates = [...places.values()].filter(
            (p) =>
                p.itemId === item.id &&
                (!line.binId || p.binId === line.binId) &&
                (lotCode === null || p.lotCode === lotCode) &&
                (wanted.size === 0 || (p.serialCode !== null && wanted.has(p.serialCode))),
        );
        const { taken, missing } = allocateFefo(candidates, asked.base, input.day);
        if (missing > ZERO && (!input.partial || codes.length > 0)) {
            throw new ConflictError('There is not that much free stock.', {
                reason: 'ERP_STOCK_INSUFFICIENT', itemId: item.id, itemSku: item.sku,
                available: formatQuantity(sumAvailability(candidates, input.day).available),
            });
        }
        for (const { candidate, quantity } of taken) {
            const whole = quantity === asked.base ? asked : { base: quantity, text: formatQuantity(quantity), unitCode: item.unitCode };
            take(candidate, whole, line.sourceLineId ?? null);
        }
    }
    if (parts.length > ERP_STOCK_LINES_MAX) invalidStockField('lines', 'Between 1 and 1000 lines are required.');
    return parts;
}

export interface StockPlaceRequest {
    itemId: string;
    binId: string;
    /** In `unitId`, else in the base unit. Left out for serial numbers, which are counted. */
    quantity?: string | null;
    unitId?: string | null;
    /** Required where the item is kept in lots. */
    lotCode?: string | null;
    /** Required where the item is kept by serial number. */
    serialCodes?: readonly string[] | null;
    sourceLineId?: string | null;
}

/**
 * Free stock exactly where it was named: one part per asked line, or one per
 * serial number. Quarantined and expired stock is taken too, because carrying
 * it away and sending it back to a supplier are what it waits for.
 */
export async function namedPartsInTx(
    db: PrismaTx,
    ctx: RequestContext,
    input: { warehouseId: string; items: ReadonlyMap<string, StockItem>; lines: readonly StockPlaceRequest[] },
): Promise<AllocatedPart[][]> {
    const places = await readStockPlacesInTx(db, ctx, input.warehouseId, input.lines.map((l) => l.itemId));
    const used = new Map<string, bigint>();
    return input.lines.map((line) => {
        const item = itemOf(input.items, line.itemId);
        const lotCode = line.lotCode ? askedCode('lotCode', line.lotCode) : null;
        if ((item.tracking === 'LOT') !== (lotCode !== null)) {
            invalidStockField('lotCode', 'Name the lot exactly where the item is kept in lots.');
        }
        const serials = askedSerials(line.serialCodes);
        if ((item.tracking === 'SERIAL') !== serials.length > 0) {
            invalidStockField('serialCodes', 'Name the serial numbers exactly where the item is kept by them.');
        }
        if (serials.length > 0 && line.quantity != null
            && enteredQuantity(item, line.quantity, line.unitId).base !== BigInt(serials.length) * QUANTITY_SCALE) {
            invalidStockField('quantity', 'The quantity is not the number of serial numbers named.');
        }
        return (serials.length > 0 ? serials : [null]).map((serialCode) => {
            const place = places.find((p) => p.itemId === item.id && p.binId === line.binId && p.lotCode === lotCode && p.serialCode === serialCode);
            const quantity = serialCode === null ? enteredQuantity(item, line.quantity, line.unitId) : enteredQuantity(item, '1', null);
            const before = place ? (used.get(place.balanceKey) ?? ZERO) : ZERO;
            if (!place || place.onHand - place.reserved - before < quantity.base) {
                throw new ConflictError('There is not that much free stock.', { reason: 'ERP_STOCK_INSUFFICIENT', itemId: item.id, itemSku: item.sku });
            }
            used.set(place.balanceKey, before + quantity.base);
            return { itemId: item.id, binId: place.binId, lotId: place.lotId, serialId: place.serialId, quantity, sourceLineId: line.sourceLineId ?? null };
        });
    });
}

/** Allocated parts as the lines of a movement: held, or taken out. */
export function allocatedLines(parts: readonly AllocatedPart[], as: 'RESERVED' | 'OUT'): StockLineInput[] {
    return parts.map((p) => ({
        itemId: p.itemId, binId: p.binId, lotId: p.lotId, serialId: p.serialId, sourceLineId: p.sourceLineId,
        onHandDelta: as === 'OUT' ? -p.quantity.base : ZERO,
        reservedDelta: as === 'RESERVED' ? p.quantity.base : ZERO,
        quantityText: p.quantity.text, unitCode: p.quantity.unitCode,
    }));
}

// ─── What a reservation holds ─────────────────────────────────────────────

export interface StockReservationUse {
    reservationId: string;
    /** In the base unit; everything it still holds where left out. */
    quantity?: string | null;
}

const RESERVATION_SELECT = {
    id: true, warehouseId: true, itemId: true, binId: true, lotId: true, serialId: true, sourceKind: true, sourceId: true,
    sourceLineId: true, orderReference: true, quantity: true, consumed: true, released: true,
} as const;

/** The reservations named, each once. */
export async function readStockReservationsInTx(db: PrismaTx, ctx: RequestContext, uses: readonly StockReservationUse[]) {
    const ids = uses.map((u) => u.reservationId);
    if (new Set(ids).size !== ids.length) invalidStockField('reservations', 'A reservation is named once.');
    if (ids.some((id) => !isErpRecordId(id))) throw notFound('Reservation not found.');
    const rows = await db.erpStockReservation.findMany({
        where: { tenantId: ctx.tenantId, id: { in: ids } }, select: RESERVATION_SELECT, take: ERP_STOCK_LINES_MAX,
    });
    if (rows.length !== ids.length) throw notFound('Reservation not found.');
    const byId = new Map(rows.map((r) => [r.id, r]));
    return ids.flatMap((id) => byId.get(id) ?? []);
}
export type StockReservationRow = Awaited<ReturnType<typeof readStockReservationsInTx>>[number];

/** What a reservation still holds, in millionths. */
export function openReservationQuantity(r: Pick<StockReservationRow, 'quantity' | 'consumed' | 'released'>): bigint {
    return quantityOf(r.quantity) - quantityOf(r.consumed) - quantityOf(r.released);
}

/** What the reservations still hold, released (`RELEASED`) or taken out of stock (`OUT`). */
export function reservationLines(
    items: ReadonlyMap<string, StockItem>,
    rows: readonly StockReservationRow[],
    uses: readonly StockReservationUse[],
    as: 'RELEASED' | 'OUT',
): StockLineInput[] {
    const asked = new Map(uses.map((u) => [u.reservationId, u.quantity ?? null]));
    return rows.map((r) => {
        const item = itemOf(items, r.itemId);
        const open = openReservationQuantity(r);
        const named = asked.get(r.id) ?? null;
        const quantity = named === null ? open : enteredQuantity(item, named, null).base;
        if (quantity <= ZERO || quantity > open) {
            throw new ConflictError('Less than that is still reserved.', { reason: 'ERP_STOCK_RESERVATION_SPENT', reservationId: r.id, open: formatQuantity(open) });
        }
        return {
            itemId: r.itemId, binId: r.binId, lotId: r.lotId, serialId: r.serialId, reservationId: r.id, sourceLineId: r.sourceLineId,
            onHandDelta: as === 'OUT' ? -quantity : ZERO, reservedDelta: -quantity,
            quantityText: formatQuantity(quantity), unitCode: item.unitCode,
        };
    });
}
