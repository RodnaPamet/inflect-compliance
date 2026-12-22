/**
 * The ERP_INVENTORY stock provider (Inflect Business P25.3c): the workspace's
 * own ERP stock, read as CRM reads any stock system. It has the contract's four
 * reads and nothing else, so CRM reserves, moves and values nothing: a sales
 * order fulfilled from ERP's stock moves ERP's journal once, there, and CRM
 * only hears of it.
 *
 * CRM code never imports ERP code. The stock is asked through the Platform's
 * registry (`src/lib/modules/stock-read.ts`), handed in as `reader`, which
 * checks on EVERY read that the workspace holds both modules and reads only
 * that workspace. A workspace that loses one, and every workspace while the
 * brake is on, is answered `NOT_OFFERED`: never the figures of before.
 *
 * How ERP's stock is told in CRM's terms:
 *   - An ITEM is ERP's goods item by its id, labelled `SKU · name`, in the unit
 *     ERP counts it in.
 *   - AVAILABILITY is per warehouse: what may be sent (no quarantined or
 *     expired stock) and what ERP's own reservations hold of it, so CRM's
 *     figure is ERP's `available`. A frozen warehouse is shown as it was
 *     confirmed and is `notPromised`. A warehouse another system keeps has no
 *     figure and makes the answer `incomplete`, so the line never reads as
 *     enough. An item ERP does not know is incomplete with no figure:
 *     unavailable, not zero.
 *   - A MOVEMENT is a dispatch (DELIVERY) or a return, customer's or
 *     undelivered (RETURN), of an order named by CRM's reference `SO-0001`. Its
 *     source id is `erp-mv:<number>`, the journal's own number, and the cursor
 *     is the last number read. The numbers are gapless and in commit order, so
 *     nothing is passed over, and the same movement has the same source id on
 *     every connection.
 *   - A movement UNDONE in ERP is told as the opposite one, under the undoing
 *     correction's own number: the journal keeps both, so CRM ends at the same
 *     count whether it read the first before the correction or after it.
 *   - The delivery reference is the document's with the movement's number
 *     (`WB-17 #42`): one waybill may be sent, undone and sent again, and CRM
 *     refuses a reference already used on the order.
 */
import type { BoundModuleStockReader, ModuleStockRead } from '@/lib/modules/stock-read';
import type { ModuleStockItem, ModuleStockOrderMovement } from '@/lib/modules/stock-read-types';
import { logger } from '@/lib/observability/logger';
import {
    STOCK_AVAILABILITY_ITEMS_MAX,
    STOCK_PAGE_MAX,
    type RawStockMovement,
    type StockAdapter,
    type StockItem,
    type StockResult,
} from './contract';
import { CRM_ORDER_REFERENCE_PATTERN, CRM_STOCK_MOVEMENT_LINES_MAX, STOCK_ITEM_ID } from './movements';
import { formatStockQuantity, parseStockQuantity } from './quantity';

const CURSOR = /^(0|[1-9][0-9]{0,9})$/;
const DELIVERY_REFERENCE_TEXT_MAX = 85;

export const erpMovementSourceId = (movementNumber: number): string => `erp-mv:${movementNumber}`;

function itemOf(item: ModuleStockItem): StockItem {
    return { externalItemId: item.itemId, itemLabel: `${item.sku} · ${item.itemLabel}`, unitCode: item.unitCode };
}

/** `WB-17 #42`; null when the movement names no document. */
export function erpDeliveryReference(documentRef: string | null, movementNumber: number): string | null {
    const text = documentRef?.replace(/\p{Cc}/gu, ' ').trim();
    return text ? `${text.slice(0, DELIVERY_REFERENCE_TEXT_MAX)} #${movementNumber}` : null;
}

function linesOf(movement: ModuleStockOrderMovement): { externalItemId: string; unitCode: string; quantity: string; warehouseCode: string; lotCode: string | null }[] {
    const lines = movement.lines.map((l) => ({
        externalItemId: l.itemId,
        unitCode: l.unitCode,
        quantity: l.quantity,
        warehouseCode: movement.warehouseCode,
        lotCode: l.lotCode,
    }));
    if (lines.length <= CRM_STOCK_MOVEMENT_LINES_MAX) return lines;
    // More lots than CRM keeps lines: the quantities are what counts on the
    // order, so they are told per item and the lots stay in ERP.
    const byItem = new Map<string, (typeof lines)[number] & { units: bigint }>();
    for (const line of lines) {
        const units = parseStockQuantity(line.quantity) ?? BigInt(0);
        const seen = byItem.get(line.externalItemId);
        if (seen) seen.units += units;
        else byItem.set(line.externalItemId, { ...line, lotCode: null, units });
    }
    return [...byItem.values()].map(({ units, ...line }) => ({ ...line, quantity: formatStockQuantity(units) }));
}

function movementOf(movement: ModuleStockOrderMovement): RawStockMovement {
    return {
        sourceId: erpMovementSourceId(movement.movementNumber),
        kind: movement.direction === 'OUT' ? 'DELIVERY' : 'RETURN',
        orderReference: movement.orderReference,
        deliveryReference: erpDeliveryReference(movement.documentRef, movement.movementNumber),
        occurredAt: movement.occurredAt,
        lines: linesOf(movement),
    };
}

const fail = (failure: 'UNAVAILABLE' | 'UNEXPECTED_SHAPE' | 'NOT_OFFERED' | 'NOT_FOUND' | 'CURSOR_EXPIRED') => ({ ok: false as const, failure });

/** `reader` is the registry's, bound to one workspace; null while the brake is on. */
export function erpInventoryStockAdapter(reader: BoundModuleStockReader | null): StockAdapter {
    /** One read: refused, failed, or its value mapped. A failed read is never an empty one. */
    async function ask<T, R>(
        read: (r: BoundModuleStockReader) => Promise<ModuleStockRead<T>>,
        answer: (value: T) => StockResult<R>,
    ): Promise<StockResult<R>> {
        if (!reader) return fail('NOT_OFFERED');
        try {
            const got = await read(reader);
            return got.held ? answer(got.value) : fail('NOT_OFFERED');
        } catch (err) {
            logger.warn('crm.stock.erp_inventory.read_failed', { error: err instanceof Error ? err.name : 'unknown' });
            return fail('UNAVAILABLE');
        }
    }

    return {
        listItems: async ({ search, cursor, take }) => {
            if (cursor && !STOCK_ITEM_ID.test(cursor)) return fail('UNEXPECTED_SHAPE');
            return ask(
                (r) => r.listItems({ search: search?.trim() || null, cursor: cursor ?? null, take: Math.min(Math.max(take, 1), STOCK_PAGE_MAX) }),
                (page) => ({ ok: true, value: { items: page.items.map(itemOf), nextCursor: page.nextCursor } }),
            );
        },
        readItem: async (externalItemId) => {
            if (!STOCK_ITEM_ID.test(externalItemId)) return fail('NOT_FOUND');
            return ask(
                (r) => r.readItem(externalItemId),
                (item) => (item ? { ok: true, value: itemOf(item) } : fail('NOT_FOUND')),
            );
        },
        readAvailability: async (externalItemIds) => {
            const ids = [...new Set(externalItemIds)];
            if (ids.length > STOCK_AVAILABILITY_ITEMS_MAX) return fail('UNEXPECTED_SHAPE');
            const askedAt = new Date();
            return ask(
                (r) => r.readFigures(ids),
                (answers) => {
                    const byItem = new Map(answers.map((a) => [a.itemId, a]));
                    return {
                        ok: true,
                        value: ids.map((externalItemId) => {
                            const a = byItem.get(externalItemId);
                            if (!a) return { externalItemId, answeredAt: askedAt, balances: [], incomplete: true };
                            return {
                                externalItemId,
                                answeredAt: a.answeredAt,
                                balances: a.figures.map((f) => ({
                                    warehouseCode: f.warehouseCode,
                                    lotCode: null,
                                    unitCode: a.unitCode,
                                    onHand: f.onHand,
                                    reserved: f.reserved,
                                    sourceTime: f.asOf,
                                    notPromised: !f.promised,
                                })),
                                incomplete: !a.whole,
                            };
                        }),
                    };
                },
            );
        },
        listMovements: async (cursor, take) => {
            if (cursor !== null && !CURSOR.test(cursor)) return fail('UNEXPECTED_SHAPE');
            return ask(
                (r) =>
                    r.listOrderMovements({
                        after: cursor === null ? 0 : Number(cursor),
                        take: Math.min(Math.max(take, 1), STOCK_PAGE_MAX),
                        orderPattern: CRM_ORDER_REFERENCE_PATTERN,
                    }),
                (page) =>
                    page
                        ? { ok: true, value: { movements: page.movements.map(movementOf), nextCursor: String(page.readTo), more: page.more } }
                        : fail('CURSOR_EXPIRED'),
            );
        },
    };
}
