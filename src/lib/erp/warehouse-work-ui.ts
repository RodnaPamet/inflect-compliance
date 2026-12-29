/**
 * What the warehouse page shares (Inflect Business P25.2c): the jobs, the
 * lines a document still asks for, the list a clerk scans or types before
 * one submit, and how that list becomes the lines the API takes. Every rule
 * here only spares a round trip; the server decides again under its locks.
 * Nothing here knows a price.
 *
 * Client-safe: no server import.
 */
import type { StockFormItem, StockTracking } from './inventory-ui';
import { typedQuantity } from './inventory-ui';
import { addQuantities, formatQuantity, quantityOf, QUANTITY_SCALE, toBaseQuantity } from './quantity';
import { takeReserved } from './sales-orders';
import { stockCodeOf } from './stock';

export const WAREHOUSE_JOBS = ['receive', 'pick', 'transfer', 'find'] as const;
export type WarehouseJob = (typeof WAREHOUSE_JOBS)[number];

export function warehouseJobOf(value: string | null | undefined): WarehouseJob {
    return (WAREHOUSE_JOBS as readonly string[]).includes(value ?? '') ? (value as WarehouseJob) : 'receive';
}

/** What a list of entries becomes when it is submitted. */
export type WorkMode = 'ORDER_RECEIPT' | 'TRANSFER_RECEIPT' | 'PICK' | 'TRANSFER';
export const isReceipt = (mode: WorkMode): boolean => mode === 'ORDER_RECEIPT' || mode === 'TRANSFER_RECEIPT';

/** A unit an item is counted in, and what one of it is worth in the item's base unit. */
export interface WorkUnit {
    unitId: string;
    unitCode: string;
    quantityDecimals: number;
    numerator: number;
    denominator: number;
}

/** A line of the document being worked on. `open` is what it still asks for, in the item's base unit. */
export interface WorkLine {
    id: string;
    lineNo: number;
    itemId: string;
    lotCode: string | null;
    serialCode: string | null;
    open: string;
}

/** One thing the clerk scanned or typed, as typed. */
export interface WorkEntry {
    key: string;
    lineId: string | null;
    item: StockFormItem;
    units: readonly WorkUnit[];
    unitId: string;
    quantity: string;
    binId: string;
    lotCode: string;
    expiryDay: string;
    serials: readonly string[];
    /** The document already names the lot or the unit, so the clerk does not. */
    fixed: boolean;
}

interface UnitParts {
    item: { unit: { id: string; unitCode: string; quantityDecimals: number } };
    conversions: readonly { active: boolean; unitId: string; numerator: number; denominator: number; unit: { unitCode: string; quantityDecimals: number } }[];
}

/** The units an item is counted in: its own first, then every conversion in use. */
export function workUnitsOf({ item, conversions }: UnitParts): WorkUnit[] {
    const { id, unitCode, quantityDecimals } = item.unit;
    return [
        { unitId: id, unitCode, quantityDecimals, numerator: 1, denominator: 1 },
        ...conversions.filter((c) => c.active && c.unitId !== id).map((c) => ({
            unitId: c.unitId, unitCode: c.unit.unitCode, quantityDecimals: c.unit.quantityDecimals, numerator: c.numerator, denominator: c.denominator,
        })),
    ];
}

export const entryUnit = (entry: WorkEntry): WorkUnit => entry.units.find((u) => u.unitId === entry.unitId) ?? entry.units[0];
export const entryTracking = (entry: WorkEntry): StockTracking => entry.item.stockRule.tracking;

/** The entry in the item's base unit, in millionths; null while it says no whole amount. */
export function entryBase(entry: WorkEntry): bigint | null {
    if (entryTracking(entry) === 'SERIAL') return entry.serials.length > 0 ? BigInt(entry.serials.length) * QUANTITY_SCALE : null;
    const unit = entryUnit(entry);
    const text = typedQuantity(entry.quantity, unit.quantityDecimals);
    if (text === null) return null;
    const base = toBaseQuantity(quantityOf(text), unit, entry.item.unit.quantityDecimals);
    return base.ok ? base.micro : null;
}

/** How much of a line the list already covers, in the base unit. */
export function countedOf(entries: readonly WorkEntry[], lineId: string): string {
    const zero = BigInt(0);
    return formatQuantity(entries.reduce((sum, e) => (e.lineId === lineId ? sum + (entryBase(e) ?? zero) : sum), zero));
}

export type WorkMissing = 'quantity' | 'whole' | 'bin' | 'lot' | 'expiry' | 'serials' | 'code';

/** What an entry still lacks before it can be sent, or null. */
export function entryMissing(entry: WorkEntry, mode: WorkMode): WorkMissing | null {
    const { tracking, expiryTracked } = entry.item.stockRule;
    if (tracking === 'SERIAL') {
        if (entry.serials.length === 0) return 'serials';
    } else {
        if (typedQuantity(entry.quantity, entryUnit(entry).quantityDecimals) === null) return 'quantity';
        if (entryBase(entry) === null) return 'whole';
        if (tracking === 'LOT') {
            if (!entry.lotCode.trim()) return 'lot';
            if (stockCodeOf(entry.lotCode) === null) return 'code';
            if (mode === 'ORDER_RECEIPT' && expiryTracked && !entry.expiryDay) return 'expiry';
        }
    }
    return isReceipt(mode) && !entry.binId ? 'bin' : null;
}

// ─── Reading a scanned code ─────────────────────────────────────────────────

/** The line whose lot or unit the code names. */
export function lineByCode(lines: readonly WorkLine[], raw: string): WorkLine | null {
    const code = stockCodeOf(raw);
    if (!code) return null;
    return lines.find((l) => l.serialCode === code) ?? lines.find((l) => l.lotCode === code) ?? null;
}

/** The line an item belongs to: the first one the list does not cover yet, else its last. */
export function lineForItem(lines: readonly WorkLine[], entries: readonly WorkEntry[], itemId: string): WorkLine | null {
    const mine = lines.filter((l) => l.itemId === itemId);
    return mine.find((l) => quantityOf(countedOf(entries, l.id)) < quantityOf(l.open)) ?? mine[mine.length - 1] ?? null;
}

export interface WorkScan {
    item: StockFormItem;
    units: readonly WorkUnit[];
    unitId: string;
    line: WorkLine | null;
    binId: string;
    /** 1 for a scan; blank when the line was only tapped, so the amount is typed. */
    quantity: string;
    /** The lot or the unit the scan itself named. */
    lotCode?: string | null;
    serialCode?: string | null;
}

/**
 * The list after one more scan. The same item, unit, line and bin again is
 * one more of it; anything else is a new entry, put first so it is under the
 * field that was just used. A unit with a serial number is never counted up.
 */
export function withScan(entries: readonly WorkEntry[], scan: WorkScan, key: string): WorkEntry[] {
    const { item, line } = scan;
    const lineId = line?.id ?? null;
    const serial = item.stockRule.tracking === 'SERIAL';
    const serialCode = scan.serialCode ?? line?.serialCode ?? null;
    const lotCode = scan.lotCode ?? line?.lotCode ?? null;
    const known = entries.find((e) => e.item.id === item.id && e.lineId === lineId && e.binId === scan.binId
        && (serial || (e.unitId === scan.unitId && (lotCode === null || stockCodeOf(e.lotCode) === lotCode))));
    if (known) {
        const others = entries.filter((e) => e !== known);
        if (serial) return [serialCode && !known.serials.includes(serialCode) ? { ...known, serials: [...known.serials, serialCode] } : known, ...others];
        if (scan.quantity === '') return [known, ...others];
        const typed = typedQuantity(known.quantity, entryUnit(known).quantityDecimals, true) ?? (known.quantity.trim() ? null : '0');
        // A quantity that cannot be read is left as typed, for the clerk to mend.
        const next = typed === null ? known : { ...known, quantity: addQuantities(typed, scan.quantity) };
        return [next, ...others];
    }
    return [{
        key, lineId, item, units: scan.units, unitId: scan.unitId, quantity: serial ? '' : scan.quantity, binId: scan.binId,
        lotCode: lotCode ?? '', expiryDay: '', serials: serialCode ? [serialCode] : [], fixed: Boolean(line?.lotCode || line?.serialCode),
    }, ...entries];
}

export type SerialRefusal = 'code' | 'twice';
/** The entry with one more serial number, or why not. */
export function withSerial(entry: WorkEntry, entries: readonly WorkEntry[], raw: string): { ok: true; entry: WorkEntry } | { ok: false; why: SerialRefusal } {
    const code = stockCodeOf(raw);
    if (!code) return { ok: false, why: 'code' };
    if (entries.some((e) => e.item.id === entry.item.id && e.serials.includes(code))) return { ok: false, why: 'twice' };
    return { ok: true, entry: { ...entry, serials: [...entry.serials, code] } };
}

/**
 * What the thing scanned last still lacks, when a code that names nothing
 * is most likely that: a serial number, or a lot no document named. A line
 * already full takes no more serial numbers, so a stray code there is said
 * to be unknown rather than counted.
 */
export function awaitedCode(entries: readonly WorkEntry[], lines: readonly WorkLine[] | null): { entry: WorkEntry; what: 'serial' | 'lot' } | null {
    const entry = entries[0];
    if (!entry || entry.fixed) return null;
    const tracking = entryTracking(entry);
    if (tracking === 'LOT') return entry.lotCode.trim() === '' ? { entry, what: 'lot' } : null;
    if (tracking !== 'SERIAL') return null;
    const line = lines?.find((l) => l.id === entry.lineId);
    return line && quantityOf(countedOf(entries, line.id)) >= quantityOf(line.open) ? null : { entry, what: 'serial' };
}

// ─── What is sent ───────────────────────────────────────────────────────────

type Body = Record<string, unknown>;

/** The amount of an entry as the API takes it: its text, and its unit when that is not the item's own. */
function amountBody(entry: WorkEntry): Body {
    if (entryTracking(entry) === 'SERIAL') return {};
    const unit = entryUnit(entry);
    const quantity = typedQuantity(entry.quantity, unit.quantityDecimals) ?? '';
    return { quantity, ...(unit.unitId === entry.item.unit.id ? {} : { unitId: unit.unitId }) };
}

function codesBody(entry: WorkEntry): Body {
    const tracking = entryTracking(entry);
    if (tracking === 'SERIAL') return { serialCodes: [...entry.serials] };
    return tracking === 'LOT' ? { lotCode: entry.lotCode.trim() } : {};
}

/** The lines of a receipt or a transfer. Every entry was checked with `entryMissing` first. */
export function workBodyLines(entries: readonly WorkEntry[], mode: Exclude<WorkMode, 'PICK'>): Body[] {
    return entries.map((e) => {
        switch (mode) {
            case 'ORDER_RECEIPT':
                return { orderLineId: e.lineId, binId: e.binId, ...amountBody(e), ...codesBody(e), ...(e.expiryDay && e.item.stockRule.expiryTracked ? { expiryDay: e.expiryDay } : {}) };
            case 'TRANSFER_RECEIPT':
                return { transferLineId: e.lineId, binId: e.binId, ...amountBody(e) };
            case 'TRANSFER':
                return { itemId: e.item.id, ...(e.binId ? { binId: e.binId } : {}), ...amountBody(e), ...codesBody(e) };
        }
    });
}

// ─── Picking an order ───────────────────────────────────────────────────────

/** Stock the order holds for one of its lines. */
export interface HeldStock {
    id: string;
    lineId: string | null;
    itemId: string;
    binId: string;
    binCode: string;
    lotCode: string | null;
    serialCode: string | null;
    open: string;
}

/** What the clerk picked and the order does not hold yet, as the reserve route takes it. */
export interface PickShortage {
    lineId: string;
    quantity?: string;
    binId?: string;
    lotCode?: string;
    serialCodes?: string[];
}

export interface PickPlan {
    uses: { reservationId: string; quantity: string }[];
    shortages: PickShortage[];
}

/**
 * Match what was picked to what the order holds: the same line, lot and unit,
 * and the same bin where one was named. An entry naming a bin goes first, so
 * one that takes any bin does not use up its stock. What nothing is held for
 * comes back as a shortage; the order holds that first, and only then can it go.
 */
export function planPick(entries: readonly WorkEntry[], held: readonly HeldStock[]): PickPlan {
    const zero = BigInt(0);
    const left = new Map(held.map((h) => [h.id, quantityOf(h.open)]));
    const used = new Map<string, bigint>();
    const shortages: PickShortage[] = [];
    const take = (match: (h: HeldStock) => boolean, asked: bigint): bigint => {
        const rows = held.filter(match).map((h) => ({ id: h.id, open: left.get(h.id) ?? zero, expiryDay: null }));
        const { uses, missing } = takeReserved(rows, asked);
        for (const u of uses) {
            const quantity = quantityOf(u.quantity);
            left.set(u.reservationId, (left.get(u.reservationId) ?? zero) - quantity);
            used.set(u.reservationId, (used.get(u.reservationId) ?? zero) + quantity);
        }
        return missing;
    };
    for (const e of [...entries].sort((a, b) => Number(Boolean(b.binId)) - Number(Boolean(a.binId)))) {
        const base = entryBase(e);
        if (!e.lineId || base === null) continue;
        const here = (h: HeldStock) => h.lineId === e.lineId && (!e.binId || h.binId === e.binId);
        const bin = e.binId ? { binId: e.binId } : {};
        if (entryTracking(e) === 'SERIAL') {
            const missing = e.serials.filter((serial) => take((h) => here(h) && h.serialCode === serial, QUANTITY_SCALE) > zero);
            if (missing.length > 0) shortages.push({ lineId: e.lineId, ...bin, serialCodes: missing });
            continue;
        }
        const lot = entryTracking(e) === 'LOT' ? stockCodeOf(e.lotCode) : null;
        const missing = take((h) => here(h) && h.lotCode === lot, base);
        if (missing > zero) shortages.push({ lineId: e.lineId, ...bin, quantity: formatQuantity(missing), ...(lot ? { lotCode: lot } : {}) });
    }
    return { uses: [...used].map(([reservationId, quantity]) => ({ reservationId, quantity: formatQuantity(quantity) })), shortages };
}

/** The held stock a scanned lot or serial number names, or null. */
export function heldByCode(held: readonly HeldStock[], raw: string): HeldStock | null {
    const code = stockCodeOf(raw);
    return code ? held.find((h) => h.serialCode === code) ?? held.find((h) => h.lotCode === code) ?? null : null;
}

// ─── A lot, as this warehouse holds it ──────────────────────────────────────

export interface LotBalance {
    binId: string;
    binUse: string;
    lotCode: string | null;
    expiryDay: string | null;
    expired: boolean;
    onHand: string;
    reserved: string;
}

export type LotStanding =
    | { kind: 'absent' }
    | { kind: 'expired'; day: string }
    | { kind: 'free'; quantity: string; day: string | null };

/** What the warehouse holds of a lot nobody was promised, or that it is past its last good day. */
export function lotStanding(balances: readonly LotBalance[], raw: string): LotStanding | null {
    const code = stockCodeOf(raw);
    if (!code) return null;
    const rows = balances.filter((b) => b.lotCode === code);
    if (rows.length === 0) return { kind: 'absent' };
    const { expired, expiryDay } = rows[0];
    if (expired && expiryDay) return { kind: 'expired', day: expiryDay };
    const free = rows.filter((b) => b.binUse !== 'QUARANTINE').reduce((sum, b) => sum + quantityOf(b.onHand) - quantityOf(b.reserved), BigInt(0));
    return { kind: 'free', quantity: formatQuantity(free), day: expiryDay };
}
