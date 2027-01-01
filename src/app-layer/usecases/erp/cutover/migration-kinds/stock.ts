/**
 * Counted stock of a migration pack: one activation per warehouse, which a
 * second person decides, and then what the stock cost, stated once (Inflect
 * Business P27.1).
 *
 * A warehouse comes over whole or not at all: ERP keeps its stock from one
 * instant, so a row that cannot be read stops its warehouse and says why.
 */
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { escapeLike } from '@/lib/db/like-text';
import { ConflictError } from '@/lib/errors/types';
import { dateAsDay } from '@/lib/erp/books';
import { ERP_ADJUSTMENT_LINES_MAX } from '@/lib/erp/costing/contract';
import { MIGRATION_ROWS_MAX, sourceMinor, type MigrationManifest, type StockContent } from '@/lib/erp/cutover/migration';
import { ERP_MAX_MINOR, minorAsText } from '@/lib/erp/ledger';
import { QUANTITY_SCALE, formatQuantity, quantityOf } from '@/lib/erp/quantity';
import { startOfLocalDay } from '@/lib/tasks/deadline';
import { prepareErpCostAdjustment } from '../../costing/adjustments';
import { assignErpWarehouseBook } from '../../costing/setup';
import { erpFingerprint } from '../../policy';
import { prepareStockActivation } from '../../stock-activations';
import { ERP_STOCK_LINES_MAX } from '../../stock-journal';
import { lockTaxBook } from '../../tax-support';
import {
    PACK_TX, WAITS_FOR_APPROVAL, heldFor, journalByAccount, markRowsInTx, readPack, readPostedOpening, readStagedRows, readTargets, refusalCode, settingsOf, toEuroFrom,
    type LoadChunk, type PackRow, type PartRow, type RowOutcome, type StagedRow,
} from '../migration-support';

const ZERO = BigInt(0);
type StockRow = StagedRow<'STOCK_LAYERS'>;

export const stockCommandPrefix = (packId: string): string => `mig:${packId}:`;

/** Every activation the pack prepared, by warehouse, the latest try of each. */
export async function readPackActivations(db: PrismaTx, ctx: RequestContext, packId: string) {
    const rows = await db.erpStockActivation.findMany({
        where: { tenantId: ctx.tenantId, commandId: { startsWith: escapeLike(stockCommandPrefix(packId)) } },
        select: { id: true, warehouseId: true, status: true, movementId: true, decidedByUserId: true, decidedAt: true, preparedAt: true }, orderBy: { preparedAt: 'asc' }, take: 5_000,
    });
    const latest = new Map<string, (typeof rows)[number] & { tries: number }>();
    for (const r of rows) latest.set(r.warehouseId, { ...r, tries: (latest.get(r.warehouseId)?.tries ?? 0) + 1 });
    return latest;
}

export async function readWarehouses(db: PrismaTx, ctx: RequestContext, codes: readonly string[]): Promise<Map<string, string>> {
    const rows = await db.erpWarehouse.findMany({ where: { tenantId: ctx.tenantId, warehouseCode: { in: [...new Set(codes)] } }, select: { id: true, warehouseCode: true }, take: 5_000 });
    return new Map(rows.map((w) => [w.warehouseCode, w.id]));
}

// ─── The count ───────────────────────────────────────────────────────────

const placeOf = (itemId: string, binId: string, c: StockContent) => [itemId, binId, c.lotCode ?? '', c.serialCode ?? ''].join('|');

/** What is wrong with single rows of a warehouse, by row. */
function wrongRows(rows: readonly StockRow[], itemOf: ReadonlyMap<string, string>, binOf: ReadonlyMap<string, string>): Map<string, string> {
    const wrong = new Map<string, string>();
    const serials = new Set<string>();
    const expiry = new Map<string, string | null>();
    const account = new Map<string, string>();
    for (const { id, content: c } of rows) {
        const itemId = itemOf.get(c.itemSourceId);
        const binId = binOf.get(c.binCode);
        if (!itemId) { wrong.set(id, 'ERP_MIGRATION_ITEM_NOT_LOADED'); continue; }
        if (!binId) { wrong.set(id, 'ERP_MIGRATION_BIN_UNKNOWN'); continue; }
        if (c.serialCode !== undefined) {
            const serial = `${itemId}|${c.serialCode}`;
            if (quantityOf(c.quantity) !== QUANTITY_SCALE) { wrong.set(id, 'ERP_MIGRATION_SERIAL_QUANTITY'); continue; }
            if (serials.has(serial)) { wrong.set(id, 'ERP_MIGRATION_SERIAL_TWICE'); continue; }
            serials.add(serial);
        }
        const place = placeOf(itemId, binId, c);
        const until = c.expiryDay ?? null;
        if (expiry.has(place) && expiry.get(place) !== until) { wrong.set(id, 'ERP_MIGRATION_LOT_EXPIRY_DIFFERS'); continue; }
        expiry.set(place, until);
        // Two former items may have been joined into one. Its value still comes from one account.
        if ((account.get(itemId) ?? c.accountCode) !== c.accountCode) { wrong.set(id, 'ERP_MIGRATION_STOCK_ACCOUNT_TWICE'); continue; }
        account.set(itemId, c.accountCode);
    }
    return wrong;
}

/** The layers of one place counted together, in the order the rows came. */
function countedPlaces(rows: readonly StockRow[], itemOf: ReadonlyMap<string, string>, binOf: ReadonlyMap<string, string>) {
    const places = new Map<string, { itemId: string; binId: string; c: StockContent; micro: bigint }>();
    for (const { content: c } of rows) {
        const itemId = itemOf.get(c.itemSourceId) ?? '';
        const binId = binOf.get(c.binCode) ?? '';
        const key = placeOf(itemId, binId, c);
        const at = places.get(key);
        if (at) at.micro += quantityOf(c.quantity);
        else places.set(key, { itemId, binId, c, micro: quantityOf(c.quantity) });
    }
    return [...places.values()].map(({ itemId, binId, c, micro }) => ({
        itemId, binId, ...(c.serialCode === undefined ? { quantity: formatQuantity(micro) } : { serialCode: c.serialCode }),
        ...(c.lotCode === undefined ? {} : { lotCode: c.lotCode }), ...(c.expiryDay === undefined ? {} : { expiryDay: c.expiryDay }),
    }));
}

/**
 * Prepare the takeover of each warehouse with rows left to bring. The rows stay
 * as they are until a second person approves it; one that waited under a code
 * says instead that it waits for that person.
 */
export async function loadStock(ctx: RequestContext, chunk: LoadChunk<'STOCK_LAYERS'>, retryHeld: boolean): Promise<void> {
    const { pack, part, rows } = chunk;
    const read = await runInTenantContext(ctx, async (db) => {
        const [warehouses, itemOf, book, activations] = await Promise.all([
            readWarehouses(db, ctx, rows.map((r) => r.content.warehouseCode)), readTargets(db, ctx, pack.bookId, 'ITEMS', rows.map((r) => r.content.itemSourceId)),
            db.erpBook.findFirstOrThrow({ where: { id: pack.bookId, tenantId: ctx.tenantId }, select: { timeZone: true } }), readPackActivations(db, ctx, pack.id),
        ]);
        const ids = [...warehouses.values()];
        const [bins, windows, valued] = await Promise.all([
            db.erpBin.findMany({ where: { tenantId: ctx.tenantId, warehouseId: { in: ids }, binCode: { in: [...new Set(rows.map((r) => r.content.binCode))] } }, select: { id: true, warehouseId: true, binCode: true }, take: MIGRATION_ROWS_MAX }),
            db.erpStockAuthority.findMany({ where: { tenantId: ctx.tenantId, warehouseId: { in: ids }, validTo: null }, select: { warehouseId: true, validFrom: true }, take: 5_000 }),
            db.erpWarehouseBook.findMany({ where: { tenantId: ctx.tenantId, warehouseId: { in: ids } }, select: { warehouseId: true }, take: 5_000 }),
        ]);
        return { warehouses, itemOf, activations, bins, from: startOfLocalDay(dateAsDay(pack.cutoverDay), book.timeZone), windowOf: new Map(windows.map((w) => [w.warehouseId, w.validFrom])), valued: new Set(valued.map((v) => v.warehouseId)) };
    }, PACK_TX);

    const groups = new Map<string, StockRow[]>();
    for (const r of rows) {
        const group = groups.get(r.content.warehouseCode);
        if (group) group.push(r);
        else groups.set(r.content.warehouseCode, [r]);
    }
    for (const [code, mine] of [...groups.entries()].sort(([a], [b]) => (a < b ? -1 : 1))) {
        if (!retryHeld && !mine.some((r) => r.rowStatus === 'WAITING')) continue;
        const warehouseId = read.warehouses.get(code);
        const before = warehouseId ? read.activations.get(warehouseId) : undefined;
        if (before && before.status !== 'REJECTED') continue;
        const holdAll = (why: string) => mine.map((r) => heldFor(r, why));
        let outcomes: RowOutcome[];
        if (!warehouseId) outcomes = holdAll('ERP_MIGRATION_WAREHOUSE_UNKNOWN');
        // The goods would come in as an ordinary movement with a cost to find, not as an opening to state.
        else if (read.valued.has(warehouseId)) outcomes = holdAll('ERP_MIGRATION_WAREHOUSE_VALUED');
        else {
            const binOf = new Map(read.bins.filter((b) => b.warehouseId === warehouseId).map((b) => [b.binCode, b.id]));
            const wrong = wrongRows(mine, read.itemOf, binOf);
            const lines = wrong.size > 0 ? [] : countedPlaces(mine, read.itemOf, binOf);
            if (wrong.size > 0) outcomes = mine.map((r) => heldFor(r, wrong.get(r.id) ?? 'ERP_MIGRATION_WAREHOUSE_WAITS'));
            else if (lines.length > ERP_STOCK_LINES_MAX) outcomes = holdAll('ERP_MIGRATION_WAREHOUSE_TOO_LARGE');
            else {
                // Another system may have begun to keep this stock on the same day: ERP takes over just after.
                const since = read.windowOf.get(warehouseId);
                const cutoverAt = since && since >= read.from ? new Date(since.getTime() + 1) : read.from;
                try {
                    await prepareStockActivation(ctx, {
                        warehouseId, cutoverAt: cutoverAt.toISOString(), lines, commandId: `${stockCommandPrefix(pack.id)}${warehouseId}:${(before?.tries ?? 0) + 1}`,
                    });
                    outcomes = mine.filter((r) => r.rowStatus === 'HELD').map((r) => heldFor(r, WAITS_FOR_APPROVAL));
                } catch (err) { outcomes = holdAll(refusalCode(err)); }
            }
        }
        await runInTenantContext(ctx, async (db) => {
            await lockTaxBook(db, pack.bookId);
            await markRowsInTx(db, ctx, part.id, outcomes);
        }, PACK_TX);
    }
}

// ─── What it cost ────────────────────────────────────────────────────────

/** What the pack brought of one item into one warehouse. */
export interface StockHeld { readonly warehouseId: string; readonly itemId: string; readonly accountCode: string; micro: bigint; euro: bigint }

export const stockKey = (warehouseId: string, itemId: string): string => `${warehouseId}|${itemId}`;

export async function stockBrought(db: PrismaTx, ctx: RequestContext, pack: PackRow, rows: readonly StockRow[]): Promise<Map<string, StockHeld>> {
    const toEuro = toEuroFrom(pack.sourceCurrency);
    const warehouses = await readWarehouses(db, ctx, rows.map((r) => r.content.warehouseCode));
    const itemOf = await readTargets(db, ctx, pack.bookId, 'ITEMS', rows.map((r) => r.content.itemSourceId));
    const out = new Map<string, StockHeld>();
    for (const { content: c } of rows) {
        const warehouseId = warehouses.get(c.warehouseCode) ?? '';
        const itemId = itemOf.get(c.itemSourceId) ?? '';
        const key = stockKey(warehouseId, itemId);
        const at = out.get(key) ?? { warehouseId, itemId, accountCode: c.accountCode, micro: ZERO, euro: ZERO };
        at.micro += quantityOf(c.quantity);
        at.euro += toEuro(sourceMinor(c.layerValue) ?? ZERO);
        out.set(key, at);
    }
    return out;
}

export interface OpeningCost {
    readonly holdId: string; readonly micro: bigint;
    /** The adjustment that names it and still stands, if there is one. */
    readonly status: 'NONE' | 'PREPARED' | 'APPROVED'; readonly amountMinor: number; readonly decidedByUserId: string | null; readonly decidedAt: Date | null;
}

/** The opening costs a book waits for in these warehouses, and who has stated them, by warehouse and item. */
export async function readOpeningCosts(db: PrismaTx, ctx: RequestContext, bookId: string, warehouseIds: readonly string[]): Promise<Map<string, OpeningCost>> {
    const holds = await db.erpCostHold.findMany({
        where: { tenantId: ctx.tenantId, bookId, warehouseId: { in: [...new Set(warehouseIds)] }, holdCode: 'OPENING_COST', movementLineId: null },
        select: { id: true, warehouseId: true, itemId: true, quantity: true }, take: 2 * MIGRATION_ROWS_MAX,
    });
    const stated = await db.erpCostAdjustmentLine.findMany({
        where: { tenantId: ctx.tenantId, targetKind: 'HOLD', targetId: { in: holds.map((h) => h.id) }, adjustment: { adjustmentStatus: { in: ['PREPARED', 'APPROVED'] } } },
        select: { targetId: true, amountMinor: true, adjustment: { select: { adjustmentStatus: true, decidedByUserId: true, decidedAt: true } } }, take: 4 * MIGRATION_ROWS_MAX,
    });
    const byHold = new Map<string, (typeof stated)[number]>();
    // An approved statement stands over one still waiting beside it.
    for (const s of stated) if (byHold.get(s.targetId)?.adjustment.adjustmentStatus !== 'APPROVED') byHold.set(s.targetId, s);
    return new Map(holds.map((h) => {
        const s = byHold.get(h.id);
        return [stockKey(h.warehouseId, h.itemId), {
            holdId: h.id, micro: quantityOf(h.quantity), status: s ? (s.adjustment.adjustmentStatus as 'PREPARED' | 'APPROVED') : 'NONE',
            amountMinor: s?.amountMinor ?? 0, decidedByUserId: s?.adjustment.decidedByUserId ?? null, decidedAt: s?.adjustment.decidedAt ?? null,
        }];
    }));
}

/** The value of every stock row of the part on each account, in euro, set-aside rows with it. */
export function layersByAccount(pack: PackRow, rows: readonly StockRow[]): Map<string, bigint> {
    const toEuro = toEuroFrom(pack.sourceCurrency);
    const out = new Map<string, bigint>();
    for (const { content: c } of rows) out.set(c.accountCode, (out.get(c.accountCode) ?? ZERO) + toEuro(sourceMinor(c.layerValue) ?? ZERO));
    return out;
}

const signedCents = (pack: PackRow): Readonly<Record<string, string>> => (pack.manifestJson as Partial<MigrationManifest> | null)?.standingCents ?? {};

/**
 * What the pack brought, with the cents the signer saw beside an opening posted
 * earlier. They go to the largest value of the account, so that the stock
 * comes to the cent the ledger holds.
 */
export function withStandingCents(pack: PackRow, brought: Map<string, StockHeld>): Map<string, StockHeld> {
    for (const [code, text] of Object.entries(signedCents(pack))) {
        const largest = [...brought].filter(([, b]) => b.accountCode === code).sort(([a, x], [b, y]) => (x.euro === y.euro ? (a < b ? -1 : 1) : x.euro > y.euro ? -1 : 1))[0];
        if (largest) largest[1].euro += sourceMinor(text) ?? ZERO;
    }
    return brought;
}

/**
 * State what the stock cost, for a second person to approve. The value enters
 * the books once: where the opening already holds it on the stock account, the
 * cost is stated against that same account and moves nothing; where it holds
 * none, it comes from the account the signed pack names.
 */
export async function stateStockCosts(ctx: RequestContext, packId: string): Promise<{ prepared: number }> {
    const plan = await runInTenantContext(ctx, async (db) => {
        const pack = await readPack(db, ctx, packId);
        const part = await db.erpMigrationPart.findFirst({ where: { tenantId: ctx.tenantId, packId, rowKind: 'STOCK_LAYERS' }, select: { id: true, partStatus: true } });
        if (part?.partStatus === 'APPROVED') return null;
        if (part?.partStatus !== 'LOADED') {
            throw new ConflictError('The stock is not in ERP yet. Every warehouse is approved first.', { reason: 'ERP_MIGRATION_STOCK_WAITS', partStatus: part?.partStatus ?? null });
        }
        const opening = await db.erpMigrationPart.findFirst({ where: { tenantId: ctx.tenantId, bookId: pack.bookId, rowKind: 'OPENING_BALANCES', partStatus: { not: 'WITHDRAWN' } }, select: { partStatus: true, targetId: true } });
        const posted = await readPostedOpening(db, ctx, pack.bookId);
        // Another pack learns that its opening was posted only when that pack is next read.
        if (opening && opening.partStatus !== 'APPROVED' && (!posted || posted.id !== opening.targetId)) {
            throw new ConflictError('The opening balances are posted before the stock is given its cost.', { reason: 'ERP_MIGRATION_OPENING_NOT_POSTED' });
        }
        const rows = await readStagedRows(db, ctx, 'STOCK_LAYERS', { partId: part.id });
        const opened = posted ? await journalByAccount(db, ctx, posted.id) : new Map<string, bigint>();
        const counter = settingsOf(pack).stockCounterAccountCode;
        const otherOf = new Map([...layersByAccount(pack, rows)].map(([code, euro]) => {
            const held = opened.get(code) ?? ZERO;
            if (held === euro + (sourceMinor(signedCents(pack)[code] ?? '0') ?? ZERO)) return [code, code] as const;
            if (held === ZERO && counter !== null) return [code, counter] as const;
            throw new ConflictError('The opening holds another stock value than these layers.', {
                reason: 'ERP_MIGRATION_STOCK_VALUE_DIFFERS', accountCode: code, opening: minorAsText(held), layers: minorAsText(euro),
            });
        }));
        return { pack, otherOf, brought: withStandingCents(pack, await stockBrought(db, ctx, pack, rows.filter((r) => r.rowStatus === 'LOADED'))) };
    }, PACK_TX);
    if (plan === null) return { prepared: 0 };
    const { pack, otherOf, brought } = plan;

    let day = '';
    const warehouseIds = [...new Set([...brought.values()].map((b) => b.warehouseId))].sort();
    for (const warehouseId of warehouseIds) {
        const { openingDay } = await assignErpWarehouseBook(ctx, pack.bookId, { warehouseId });
        if (openingDay > day) day = openingDay;
    }
    const costs = await runInTenantContext(ctx, (db) => readOpeningCosts(db, ctx, pack.bookId, warehouseIds), PACK_TX);
    const moved = [...brought].filter(([key, b]) => costs.get(key)?.micro !== b.micro);
    if (moved.length > 0) {
        throw new ConflictError('Stock moved between the takeover and its first cost. State these opening costs by hand.', { reason: 'ERP_MIGRATION_STOCK_MOVED', count: moved.length });
    }
    const wanted = [...brought].flatMap(([key, b]) => {
        const cost = costs.get(key);
        return cost && cost.status === 'NONE' ? [{ holdId: cost.holdId, euro: b.euro, otherAccount: otherOf.get(b.accountCode) ?? b.accountCode }] : [];
    });
    const chunks: Array<{ otherAccount: string; lines: Array<{ targetId: string; amount: string }>; total: bigint }> = [];
    for (const w of wanted.sort((a, b) => (a.otherAccount === b.otherAccount ? (a.holdId < b.holdId ? -1 : 1) : a.otherAccount < b.otherAccount ? -1 : 1))) {
        let last = chunks[chunks.length - 1];
        if (!last || last.otherAccount !== w.otherAccount || last.lines.length >= ERP_ADJUSTMENT_LINES_MAX || last.total + w.euro > BigInt(ERP_MAX_MINOR)) {
            last = { otherAccount: w.otherAccount, lines: [], total: ZERO };
            chunks.push(last);
        }
        last.lines.push({ targetId: w.holdId, amount: minorAsText(w.euro) });
        last.total += w.euro;
    }
    const prefix = `mig:${pack.id}:cost:`;
    // A rejected statement is made again under a new command.
    const tries = await runInTenantContext(ctx, (db) => db.erpCostAdjustment.count({ where: { tenantId: ctx.tenantId, commandId: { startsWith: escapeLike(prefix) }, adjustmentStatus: 'REJECTED' } }));
    for (const c of chunks) {
        await prepareErpCostAdjustment(ctx, pack.bookId, {
            commandId: `${prefix}${tries}:${erpFingerprint([c.otherAccount, c.lines]).slice(0, 24)}`, kind: 'STATED_COST', causeCode: 'OPENING_BALANCE', day, otherAccount: c.otherAccount,
            evidenceReference: `Migration pack ${pack.packNo}`, evidenceSha256: pack.manifestHash, lines: c.lines,
        });
    }
    return { prepared: chunks.length };
}

// ─── What became of it ───────────────────────────────────────────────────

/** Move the rows of each decided warehouse on, and the part when every cost is approved. */
export async function refreshStockInTx(db: PrismaTx, ctx: RequestContext, pack: PackRow, part: PartRow, settle: (part: PartRow) => Promise<PartRow>): Promise<{ part: PartRow; approver: { by: string; at: Date } | null }> {
    let now = part;
    const rows = await readStagedRows(db, ctx, 'STOCK_LAYERS', { partId: part.id });
    const activations = await readPackActivations(db, ctx, pack.id);
    if (activations.size === 0) return { part: now, approver: null };
    const warehouses = await readWarehouses(db, ctx, rows.map((r) => r.content.warehouseCode));
    const outcomes: RowOutcome[] = rows.flatMap((row): RowOutcome[] => {
        const a = activations.get(warehouses.get(row.content.warehouseCode) ?? '');
        if (!a || (row.rowStatus !== 'WAITING' && row.rowStatus !== 'HELD')) return [];
        if (a.status === 'APPROVED') return [{ row, to: 'LOADED', targetType: 'ErpStockActivation', targetId: a.id }];
        const waits = row.rowStatus === 'WAITING' || row.outcomeCode === WAITS_FOR_APPROVAL;
        return a.status === 'REJECTED' && waits ? [heldFor(row, 'ERP_MIGRATION_STOCK_REJECTED')] : [];
    });
    if (outcomes.length > 0) {
        await markRowsInTx(db, ctx, part.id, outcomes);
        now = await settle(now);
    }
    if (now.partStatus !== 'LOADED') return { part: now, approver: null };
    const brought = await stockBrought(db, ctx, pack, (await readStagedRows(db, ctx, 'STOCK_LAYERS', { partId: part.id, rowStatus: 'LOADED' })));
    if (brought.size === 0) return { part: now, approver: null };
    const costs = await readOpeningCosts(db, ctx, pack.bookId, [...brought.values()].map((b) => b.warehouseId));
    let approver: { by: string; at: Date } | null = null;
    for (const key of brought.keys()) {
        const cost = costs.get(key);
        if (cost?.status !== 'APPROVED' || !cost.decidedByUserId || !cost.decidedAt) return { part: now, approver: null };
        if (!approver || cost.decidedAt > approver.at) approver = { by: cost.decidedByUserId, at: cost.decidedAt };
    }
    return { part: now, approver };
}

