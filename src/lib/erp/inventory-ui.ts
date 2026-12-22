/**
 * What the stock screens share (Inflect Business P25.2c): the views of the
 * stock page and the paths they read, badge tones, and how a line typed in a
 * form becomes the line the API takes. Every figure on screen is the
 * server's own text, in the item's base unit; nothing is added up here, and
 * nothing here knows a price. The checks below only spare a round trip: the
 * server checks every line again and its refusal is what counts.
 *
 * Client-safe: no server import.
 */
import { parseQuantity } from './quantity';
import {
    ERP_STOCK_CORRECTION_REASONS, ERP_STOCK_MOVEMENT_KINDS, ERP_STOCK_REVERSIBLE_KINDS, ERP_STOCK_REVERSIBLE_SOURCES,
} from './stock';
import { ERP_STOCK_EXCEPTION_STATES, ERP_STOCK_TRANSFER_STATUSES } from './stock-transfers';

export const INVENTORY_VIEWS = ['stock', 'movements', 'transfers', 'exceptions', 'corrections', 'warehouses', 'items'] as const;
export type InventoryView = (typeof INVENTORY_VIEWS)[number];

export function inventoryViewOf(value: string | null | undefined): InventoryView {
    return (INVENTORY_VIEWS as readonly string[]).includes(value ?? '') ? (value as InventoryView) : 'stock';
}

/** Rows read per page. */
export const INVENTORY_PAGE_SIZE = 50;
export const INVENTORY_OPTIONS_LIMIT = 100;

export const ERP_STOCK_DECISION_STATUSES = ['PREPARED', 'APPROVED', 'REJECTED'] as const;
export const ERP_WAREHOUSE_STATUSES = ['ACTIVE', 'FROZEN', 'ARCHIVED'] as const;
export const ERP_ITEM_STATUSES = ['ACTIVE', 'ARCHIVED'] as const;
export const ERP_ITEM_TRACKINGS = ['NONE', 'LOT', 'SERIAL'] as const;
export const ERP_BIN_USES = ['STORAGE', 'QUARANTINE'] as const;
/** Reasons a person may give for a correction (a reversal carries its own). */
export const ERP_CORRECTION_REASON_CHOICES = ERP_STOCK_CORRECTION_REASONS.filter((r) => String(r) !== 'REVERSAL');

export type InventoryFilterKey = 'warehouse' | 'kind' | 'status' | 'state';

/** The filters each view offers; each is one the view's API takes. */
export const INVENTORY_FILTER_KEYS: Readonly<Record<InventoryView, readonly InventoryFilterKey[]>> = {
    stock: ['warehouse'],
    movements: ['warehouse', 'kind'],
    transfers: ['warehouse', 'status'],
    exceptions: ['warehouse', 'state'],
    corrections: ['warehouse', 'status'],
    warehouses: ['status'],
    items: ['status'],
};
/** The views whose API searches by text. */
export const INVENTORY_SEARCHES: Readonly<Record<InventoryView, boolean>> = {
    stock: true, movements: false, transfers: false, exceptions: false, corrections: false, warehouses: false, items: true,
};

const FILTER_VALUES: Readonly<Record<InventoryView, Partial<Record<InventoryFilterKey, readonly string[]>>>> = {
    stock: {},
    movements: { kind: ERP_STOCK_MOVEMENT_KINDS },
    transfers: { status: ERP_STOCK_TRANSFER_STATUSES },
    exceptions: { state: ERP_STOCK_EXCEPTION_STATES },
    corrections: { status: ERP_STOCK_DECISION_STATUSES },
    warehouses: { status: ERP_WAREHOUSE_STATUSES },
    items: { status: ERP_ITEM_STATUSES },
};
/** The choices of a filter whose values are a closed list. */
export function inventoryFilterValues(view: InventoryView, key: InventoryFilterKey): readonly string[] {
    return FILTER_VALUES[view][key] ?? [];
}

export type InventoryQuery = Partial<Record<InventoryFilterKey, string>> & { q?: string };

const RECORD_ID = /^[A-Za-z0-9_-]{1,64}$/;
/** A record id as it may stand in a URL. */
export function isInventoryId(value: unknown): value is string {
    return typeof value === 'string' && RECORD_ID.test(value);
}

/** The view's filters out of anything keyed by name; a value the view does not know is left out. */
export function inventoryQueryOf(view: InventoryView, read: (key: string) => string | null | undefined): InventoryQuery {
    const query: InventoryQuery = {};
    for (const key of INVENTORY_FILTER_KEYS[view]) {
        const value = read(key);
        if (!value) continue;
        if (key === 'warehouse' ? isInventoryId(value) : inventoryFilterValues(view, key).includes(value)) query[key] = value;
    }
    const q = INVENTORY_SEARCHES[view] ? (read('q') ?? '').trim().slice(0, 100) : '';
    if (q) query.q = q;
    return query;
}

/** A path with only the parameters that carry a value. */
export function erpPath(path: string, params: Readonly<Record<string, string | number | null | undefined>> = {}): string {
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) if (value !== null && value !== undefined && value !== '') search.set(key, String(value));
    const text = search.toString();
    return text ? `${path}?${text}` : path;
}

/** The API path of one page of a view. */
export function inventoryPath(view: InventoryView, query: InventoryQuery, cursor?: string): string {
    return erpPath(`/erp/inventory/${view}`, {
        warehouseId: query.warehouse, kind: query.kind, status: query.status, state: query.state, q: query.q, cursor, limit: INVENTORY_PAGE_SIZE,
    });
}

type Tone = 'neutral' | 'info' | 'success' | 'warning' | 'error';
export const STOCK_TRANSFER_TONE: Readonly<Record<string, Tone>> = { IN_TRANSIT: 'info', PARTIALLY_RECEIVED: 'warning', COMPLETED: 'success' };
export const STOCK_EXCEPTION_TONE: Readonly<Record<string, Tone>> = { OPEN: 'warning', RESOLVED: 'success' };
export const STOCK_DECISION_TONE: Readonly<Record<string, Tone>> = { PREPARED: 'warning', APPROVED: 'success', REJECTED: 'neutral' };
export const WAREHOUSE_STATUS_TONE: Readonly<Record<string, Tone>> = { ACTIVE: 'success', FROZEN: 'warning', ARCHIVED: 'neutral' };

/** Whether the server would take a reversal of this movement. */
export function isReversibleMovement(movement: { kind: string; sourceKind: string; reversesMovementId: string | null; reversedByMovementId: string | null }): boolean {
    return movement.reversesMovementId === null && movement.reversedByMovementId === null
        && (ERP_STOCK_REVERSIBLE_KINDS as readonly string[]).includes(movement.kind)
        && (ERP_STOCK_REVERSIBLE_SOURCES as readonly string[]).includes(movement.sourceKind);
}

// ─── What a person types ────────────────────────────────────────────────────

/**
 * A typed quantity as the API's decimal text, or null. A decimal comma is
 * read as a decimal point, except before exactly three digits: "1,250" is a
 * thousand to one reader and one and a quarter to another, so it is refused
 * rather than guessed.
 */
export function typedQuantity(text: string, decimals?: number, zero = false): string | null {
    const raw = text.trim();
    if (/,\d{3}$/.test(raw) || raw.split(',').length > 2) return null;
    const parsed = parseQuantity(raw.replace(',', '.'), { ...(decimals === undefined ? {} : { decimals }), ...(zero ? { allow: 'NOT_NEGATIVE' as const } : {}) });
    return parsed.ok ? parsed.text : null;
}

const two = (n: number): string => String(n).padStart(2, '0');
/** A day (`YYYY-MM-DD`) and a time (`HH:MM`) on this device's clock, as typed. */
export function deviceClock(at: Date): { day: string; time: string } {
    return { day: `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`, time: `${two(at.getHours())}:${two(at.getMinutes())}` };
}
/** The instant a day and time on this device's clock name, or null when they name none. */
export function deviceInstant(day: string, time: string): string | null {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !/^\d{2}:\d{2}$/.test(time)) return null;
    const at = new Date(`${day}T${time}:00`);
    return Number.isNaN(at.getTime()) ? null : at.toISOString();
}

export type StockTracking = 'NONE' | 'LOT' | 'SERIAL';

/** The part of an item a stock form reads. */
export interface StockFormItem {
    id: string;
    sku: string;
    itemLabel: string;
    unit: { id: string; unitCode: string; quantityDecimals: number };
    stockRule: { tracking: StockTracking; expiryTracked: boolean };
}

/** One line of an opening count or a correction, as typed. */
export interface StockFormLine {
    key: string;
    item: StockFormItem | null;
    binId: string;
    direction: 'IN' | 'OUT';
    quantity: string;
    lotCode: string;
    expiryDay: string;
    serialCode: string;
    /** Opening count only: how much of the line the other system already promised. */
    externalReserved: string;
}

export function blankStockLine(key: string): StockFormLine {
    return { key, item: null, binId: '', direction: 'OUT', quantity: '', lotCode: '', expiryDay: '', serialCode: '', externalReserved: '' };
}

export type StockLineMissing = 'item' | 'bin' | 'quantity' | 'lot' | 'expiry' | 'serial' | 'reserved';

/**
 * A typed line as the API takes it: a serial number is one unit, a lot
 * carries its expiry day when the item keeps one and the units arrive.
 */
export function stockLineBody(
    line: StockFormLine, form: 'OPENING' | 'CORRECTION',
): { ok: true; body: Record<string, string> } | { ok: false; missing: StockLineMissing } {
    const { item } = line;
    if (!item) return { ok: false, missing: 'item' };
    if (!line.binId) return { ok: false, missing: 'bin' };
    const body: Record<string, string> = { itemId: item.id, binId: line.binId };
    if (form === 'CORRECTION') body.direction = line.direction;
    if (item.stockRule.tracking === 'SERIAL') {
        const serial = line.serialCode.trim();
        if (!serial) return { ok: false, missing: 'serial' };
        body.serialCode = serial;
    } else {
        const quantity = typedQuantity(line.quantity, item.unit.quantityDecimals);
        if (!quantity) return { ok: false, missing: 'quantity' };
        body.quantity = quantity;
    }
    if (item.stockRule.tracking === 'LOT') {
        const lot = line.lotCode.trim();
        if (!lot) return { ok: false, missing: 'lot' };
        body.lotCode = lot;
        if (item.stockRule.expiryTracked && (form === 'OPENING' || line.direction === 'IN')) {
            if (!line.expiryDay) return { ok: false, missing: 'expiry' };
            body.expiryDay = line.expiryDay;
        }
    }
    if (form === 'OPENING' && line.externalReserved.trim()) {
        const reserved = typedQuantity(line.externalReserved, item.unit.quantityDecimals, true);
        if (reserved === null) return { ok: false, missing: 'reserved' };
        if (reserved !== '0') body.externalReserved = reserved;
    }
    return { ok: true, body };
}

// ─── Refusals ───────────────────────────────────────────────────────────────

/** Refusals the stock screens word themselves (`modules.erp.stockRefusal.*`); any other shows the server's own sentence. */
export const STOCK_REFUSALS = [
    'ERP_STOCK_INSUFFICIENT', 'ERP_WAREHOUSE_FROZEN', 'ERP_STOCK_WRITER_EXTERNAL', 'ERP_STOCK_SERIAL_ON_HAND', 'ERP_STOCK_SERIAL_RECEIVED',
    'ERP_STOCK_LOT_EXPIRED', 'ERP_STOCK_RESERVATION_SPENT', 'ERP_SALES_ORDER_OVER_RESERVED', 'ERP_STALE_VERSION', 'ERP_STOCK_COMMAND_REUSED',
] as const;

/** The message key of a refusal the screens word themselves, or null. */
export function stockRefusalKey(reason: string | null): string | null {
    return reason && (STOCK_REFUSALS as readonly string[]).includes(reason) ? `erp.stockRefusal.${reason}` : null;
}
