/**
 * The SYNTHETIC stock provider (Inflect Business P10.2): answers in process,
 * so CRM's availability and delivery tracking can be built and tested with no
 * stock system, no network and no sub-processor. It keeps nothing of its own:
 * its items, balances and movements are CRM's fixture tables
 * (`CrmStockFixtureBalance`, `CrmStockFixtureMovement`), which nothing in the
 * product writes, passed in as a `SyntheticStockSource`.
 *
 * Its ITEMS are the distinct item ids of its balances, each with the label and
 * unit of its first balance. Fixtures choose a failure by the item id:
 *   - `unavailable-…`  reading the item or its balances answers UNAVAILABLE
 *   - `timeout-…`      reading the item or its balances answers TIMEOUT
 *
 * Its MOVEMENTS are a feed in the order the provider recorded them (`seq`,
 * 1, 2, 3…); a cursor names the last place read. A source id may appear
 * twice, as a provider re-sending a movement does. A feed row whose kind is
 * `UNAVAILABLE` or `TIMEOUT` is an outage at that place: a page that reaches
 * it answers that failure, and the next read from the same cursor answers it
 * again until the row is gone. Rows removed from the front of the feed expire
 * a cursor that pointed before them.
 */
import {
    STOCK_AVAILABILITY_ITEMS_MAX,
    STOCK_PAGE_MAX,
    type RawStockMovement,
    type StockAdapter,
    type StockBalance,
    type StockFailure,
    type StockItem,
    type StockItemAvailability,
    type StockResult,
} from './contract';
import { parseStockQuantity } from './quantity';

/** A balance in the synthetic provider. */
export interface SyntheticStockBalance {
    externalItemId: string;
    itemLabel: string | null;
    unitCode: string;
    warehouseCode: string;
    lotCode: string | null;
    onHand: string;
    reserved: string;
    sourceTime: Date;
}

/** A movement in the synthetic feed, at its place. */
export interface SyntheticStockMovement {
    seq: number;
    sourceId: string;
    movementKind: string;
    orderReference: string;
    deliveryReference: string | null;
    occurredAt: Date;
    lines: unknown;
}

/** Where the synthetic provider keeps a connection's stock (CRM's fixture tables). */
export interface SyntheticStockSource {
    /** Balances in item-id order: of the named items, or, with `itemIds` null, after `afterItemId`, at most `take` rows. */
    balances(input: { itemIds: readonly string[] | null; search: string | null; afterItemId: string | null; take: number }): Promise<SyntheticStockBalance[]>;
    /** Up to `take` movements after place `afterSeq`, in order, and the first place still kept. */
    movements(afterSeq: number, take: number): Promise<{ movements: SyntheticStockMovement[]; firstSeq: number | null }>;
}

const MOVEMENT_CURSOR = /^syn-stock\.(0|[1-9][0-9]{0,8})$/;
const ITEM_CURSOR = /^syn-item\.([A-Za-z0-9][A-Za-z0-9._:-]{0,63})$/;

/** The place a synthetic movement cursor names, or null when it is not one. */
export function readSyntheticStockCursor(cursor: string): number | null {
    const m = MOVEMENT_CURSOR.exec(cursor);
    return m ? Number(m[1]) : null;
}

function failureOfItem(externalItemId: string): StockFailure | null {
    if (externalItemId.startsWith('unavailable-')) return 'UNAVAILABLE';
    if (externalItemId.startsWith('timeout-')) return 'TIMEOUT';
    return null;
}

const OUTAGES: Readonly<Record<string, StockFailure>> = { UNAVAILABLE: 'UNAVAILABLE', TIMEOUT: 'TIMEOUT' };

function fail<T>(failure: StockFailure): StockResult<T> {
    return { ok: false, failure };
}

/** A balance in the documented shape, or null. */
function readBalance(row: SyntheticStockBalance): StockBalance | null {
    if (parseStockQuantity(row.onHand) === null || parseStockQuantity(row.reserved) === null) return null;
    if (!(row.sourceTime instanceof Date) || Number.isNaN(row.sourceTime.getTime())) return null;
    return {
        warehouseCode: row.warehouseCode,
        lotCode: row.lotCode,
        unitCode: row.unitCode,
        onHand: row.onHand,
        reserved: row.reserved,
        sourceTime: row.sourceTime,
    };
}

function itemsOf(rows: readonly SyntheticStockBalance[]): StockItem[] {
    const items = new Map<string, StockItem>();
    for (const row of rows) {
        if (!items.has(row.externalItemId)) {
            items.set(row.externalItemId, { externalItemId: row.externalItemId, itemLabel: row.itemLabel, unitCode: row.unitCode });
        }
    }
    return [...items.values()];
}

/** The synthetic provider over a source of fixture rows. */
export function syntheticStockAdapter(source: SyntheticStockSource, clock: () => Date = () => new Date()): StockAdapter {
    return {
        async listItems({ search = null, cursor = null, take }) {
            const size = Math.max(1, Math.min(take, STOCK_PAGE_MAX));
            let afterItemId: string | null = null;
            if (cursor) {
                const m = ITEM_CURSOR.exec(cursor);
                if (!m) return fail('UNEXPECTED_SHAPE');
                afterItemId = m[1];
            }
            // Balances are rows per warehouse and lot: read enough rows for a page of items.
            const rows = await source.balances({ itemIds: null, search, afterItemId, take: size * 20 + 1 });
            const items = itemsOf(rows);
            const page = items.slice(0, size);
            const nextCursor = items.length > size ? `syn-item.${page[page.length - 1].externalItemId}` : null;
            return { ok: true, value: { items: page, nextCursor } };
        },

        async readItem(externalItemId) {
            const failure = failureOfItem(externalItemId);
            if (failure) return fail(failure);
            const rows = await source.balances({ itemIds: [externalItemId], search: null, afterItemId: null, take: 1 });
            const [item] = itemsOf(rows);
            return item ? { ok: true, value: item } : fail('NOT_FOUND');
        },

        async readAvailability(externalItemIds) {
            if (externalItemIds.length > STOCK_AVAILABILITY_ITEMS_MAX) return fail('UNEXPECTED_SHAPE');
            for (const id of externalItemIds) {
                const failure = failureOfItem(id);
                if (failure) return fail(failure);
            }
            const ids = [...new Set(externalItemIds)];
            if (ids.length === 0) return { ok: true, value: [] };
            const rows = await source.balances({ itemIds: ids, search: null, afterItemId: null, take: 5000 });
            const answeredAt = clock();
            const answers: StockItemAvailability[] = [];
            for (const id of ids) {
                const balances: StockBalance[] = [];
                for (const row of rows) {
                    if (row.externalItemId !== id) continue;
                    const balance = readBalance(row);
                    if (!balance) return fail('UNEXPECTED_SHAPE');
                    balances.push(balance);
                }
                answers.push({ externalItemId: id, answeredAt, balances });
            }
            return { ok: true, value: answers };
        },

        async listMovements(cursor, take) {
            const size = Math.max(1, Math.min(take, STOCK_PAGE_MAX));
            const afterSeq = cursor === null ? 0 : readSyntheticStockCursor(cursor);
            if (afterSeq === null) return fail('UNEXPECTED_SHAPE');
            const { movements, firstSeq } = await source.movements(afterSeq, size + 1);
            if (afterSeq > 0 && firstSeq !== null && firstSeq > afterSeq + 1) return fail('CURSOR_EXPIRED');
            const page = movements.slice(0, size);
            const outage = page.find((m) => OUTAGES[m.movementKind] !== undefined);
            if (outage) return fail(OUTAGES[outage.movementKind]);
            const raw: RawStockMovement[] = page.map((m) => ({
                sourceId: m.sourceId,
                kind: m.movementKind,
                orderReference: m.orderReference,
                deliveryReference: m.deliveryReference,
                occurredAt: m.occurredAt,
                lines: m.lines,
            }));
            const last = page.length > 0 ? page[page.length - 1].seq : afterSeq;
            return { ok: true, value: { movements: raw, nextCursor: `syn-stock.${last}`, more: movements.length > size } };
        },
    };
}
