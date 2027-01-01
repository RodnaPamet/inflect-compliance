/**
 * Loading a signed migration pack (Inflect Business P27.1), one kind at a time.
 *
 * Every record is made by ERP's own command for it, so it passes the same
 * checks as one typed by hand. A kind is loaded in chunks. Each row ends LOADED
 * with the record it became, or HELD with the code it was refused with, and a
 * load that stopped anywhere goes on from there and makes nothing twice.
 */
import type { RequestContext } from '@/app-layer/types';
import { logEvent } from '@/app-layer/events/audit';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { badRequest, ConflictError, notFound } from '@/lib/errors/types';
import { MIGRATION_KINDS, SET_ASIDE_CODES, isOpeningKind, needsApproval, type MigrationKind, type StockContent } from '@/lib/erp/cutover/migration';
import { assertErpHr, assertPayrollView } from '../hr/policy';
import { assertErpBankPerson, assertErpInventoryPerson, assertErpPerson, erpStaleVersion, isErpRecordId } from '../policy';
import { lockTaxBook, oneOf } from '../tax-support';
import { assetCommandId, loadAssets } from './migration-kinds/assets';
import { loadBankCutoffs, loadHistory } from './migration-kinds/history';
import { MASTER_TARGETS, loadCustomers, loadItems, loadSuppliers } from './migration-kinds/masters';
import { loadOpening } from './migration-kinds/opening';
import { loadLeave, loadPayrollHistory } from './migration-kinds/people';
import { loadStock, readPackActivations, readWarehouses, stateStockCosts } from './migration-kinds/stock';
import { refreshPack } from './migration-refresh';
import { PACK_TX, assertPackSignedInTx, markRowsInTx, movePart, packStatusRefusal, partSelect, readPack, readStagedRows, settlePartInTx, type KindLoader, type PackRow, type PartRow } from './migration-support';
import { packView } from './migration-view';

type ChunkKind = Exclude<MigrationKind, 'OPENING_BALANCES' | 'OPEN_RECEIVABLES' | 'OPEN_PAYABLES' | 'STOCK_LAYERS'>;

const LOADERS: { readonly [K in ChunkKind]: { readonly take: number; readonly load: KindLoader<K> } } = {
    CUSTOMERS: { take: 250, load: loadCustomers }, SUPPLIERS: { take: 250, load: loadSuppliers }, ITEMS: { take: 250, load: loadItems },
    JOURNAL_LINES: { take: 2_000, load: loadHistory }, ASSETS: { take: 25, load: loadAssets }, BANK_CUTOFFS: { take: 200, load: loadBankCutoffs },
    LEAVE_BALANCES: { take: 100, load: loadLeave }, PAYROLL_YTD: { take: 500, load: loadPayrollHistory },
};

/** One call loads for about this long. What is left is loaded by the next one. */
const LOAD_FOR_MS = 20_000;

/** Whose records these become: the same key as typing one of them. */
async function assertMayLoad(ctx: RequestContext, kind: MigrationKind, packId: string): Promise<void> {
    if (kind === 'CUSTOMERS' || kind === 'SUPPLIERS' || kind === 'ITEMS') await assertErpPerson(ctx, 'records_manage', 'ErpMigrationPack', packId);
    if (kind === 'BANK_CUTOFFS') await assertErpBankPerson(ctx, 'accounting_manage', 'ErpMigrationPack', packId);
    if (kind === 'LEAVE_BALANCES') await assertErpHr(ctx, 'manage', 'ErpMigrationPack', packId);
    if (kind === 'PAYROLL_YTD') await assertPayrollView(ctx, 'ErpMigrationPack', packId);
    if (kind === 'STOCK_LAYERS') await assertErpInventoryPerson(ctx, 'manage', 'ErpMigrationPack', packId);
}

const readPart = (db: PrismaTx, ctx: RequestContext, packId: string, rowKind: MigrationKind): Promise<PartRow | null> =>
    db.erpMigrationPart.findFirst({ where: { tenantId: ctx.tenantId, packId, rowKind, rowCount: { gt: 0 } }, select: partSelect });

/** The pack and the kind to load now, or null when the kind is loaded already. */
async function readOpen(ctx: RequestContext, packId: string, rowKind: MigrationKind): Promise<{ pack: PackRow; part: PartRow } | null> {
    return runInTenantContext(ctx, async (db) => {
        const pack = await readPack(db, ctx, packId);
        const part = await readPart(db, ctx, packId, rowKind);
        if (part?.partStatus === 'LOADED' || part?.partStatus === 'APPROVED') return null;
        if (pack.packStatus !== 'SIGNED') throw packStatusRefusal(pack, 'SIGNED');
        if (!part) throw new ConflictError('This pack brings no rows of this kind.', { reason: 'ERP_MIGRATION_KIND_EMPTY', rowKind });
        return { pack, part };
    });
}

export interface LoadMigrationPartInput {
    rowKind: string;
    /** Try the held rows again too, after their cause was put right. */
    retryHeld?: boolean;
    maxChunks?: number;
}

export async function loadErpMigrationPart(ctx: RequestContext, packId: string, input: LoadMigrationPartInput) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpMigrationPack', packId);
    const rowKind = oneOf(input.rowKind, MIGRATION_KINDS, 'rowKind');
    await assertMayLoad(ctx, rowKind, packId);
    if (needsApproval(rowKind)) await refreshPack(ctx, packId);
    const open = await readOpen(ctx, packId, rowKind);
    if (open) {
        if (isOpeningKind(rowKind)) {
            await loadOpening(ctx, packId);
            await recordLoad(ctx, open.pack, rowKind, 1);
        } else if (rowKind === 'STOCK_LAYERS') {
            const rows = await runInTenantContext(ctx, (db) => readStagedRows(db, ctx, 'STOCK_LAYERS', { partId: open.part.id, rowStatus: { in: ['WAITING', 'HELD'] } }), PACK_TX);
            await loadStock(ctx, { ...open, rows }, input.retryHeld === true);
            await runInTenantContext(ctx, async (db) => {
                await lockTaxBook(db, open.pack.bookId);
                const part = await readPart(db, ctx, packId, rowKind);
                if (part) await settlePartInTx(db, ctx, part);
            });
            await recordLoad(ctx, open.pack, rowKind, 1);
        } else {
            await recordLoad(ctx, open.pack, rowKind, await loadChunks(ctx, open.pack, open.part, rowKind as ChunkKind, input));
        }
        if (needsApproval(rowKind)) await refreshPack(ctx, packId);
    }
    return runInTenantContext(ctx, async (db) => {
        const view = await packView(db, ctx, await readPack(db, ctx, packId));
        const part = view.parts.find((p) => p.rowKind === rowKind);
        return { ...view, part, more: (part?.waiting ?? 0) > 0 && !needsApproval(rowKind), replayed: open === null };
    }, PACK_TX);
}

const recordLoad = (ctx: RequestContext, pack: PackRow, rowKind: MigrationKind, chunks: number): Promise<void> => runInTenantContext(ctx, async (db) => {
    if (chunks === 0) return;
    const part = (await packView(db, ctx, pack)).parts.find((p) => p.rowKind === rowKind);
    await logEvent(db, ctx, {
        action: 'ERP_MIGRATION_ROWS_LOADED', entityType: 'ErpMigrationPack', entityId: pack.id,
        detailsJson: {
            category: 'custom', event: 'erp_migration_rows_loaded', bookId: pack.bookId, packNo: pack.packNo, rowKind,
            loaded: part?.loaded ?? 0, held: part?.held ?? 0, waiting: part?.waiting ?? 0, setAside: part?.setAside ?? 0,
        },
    });
}, PACK_TX);

/** Chunk after chunk: read, bring over by ERP's own commands, write down what became of each row. */
/** The answers of one chunk, and where its part stands after them, in one transaction. */
const settleChunk = (ctx: RequestContext, pack: PackRow, partId: string, outcomes: Parameters<typeof markRowsInTx>[3], through: number): Promise<PartRow> => runInTenantContext(ctx, async (db) => {
    await lockTaxBook(db, pack.bookId);
    await markRowsInTx(db, ctx, partId, outcomes);
    const now = await db.erpMigrationPart.findFirstOrThrow({ where: { id: partId, tenantId: ctx.tenantId }, select: partSelect });
    return settlePartInTx(db, ctx, now, { through });
}, PACK_TX);

async function loadChunks<K extends ChunkKind>(ctx: RequestContext, pack: PackRow, first: PartRow, rowKind: K, input: LoadMigrationPartInput): Promise<number> {
    const { take, load } = LOADERS[rowKind];
    const until = Date.now() + LOAD_FOR_MS;
    let chunks = 0;
    let part = first;
    // Held rows first: one held again in this call is then not tried twice.
    for (const rowStatus of input.retryHeld === true ? (['HELD', 'WAITING'] as const) : (['WAITING'] as const)) {
        let after = 0;
        for (;;) {
            if (chunks >= (input.maxChunks ?? Infinity) || Date.now() > until) return chunks;
            const rows = await readChunk(ctx, part.id, rowKind, rowStatus, after, take);
            if (rows.length === 0) break;
            after = rows[rows.length - 1].lineNo;
            if (part.partStatus === 'STAGED') part = await beginPart(ctx, pack, part.id);
            const outcomes = await load(ctx, { pack, part, rows });
            part = await settleChunk(ctx, pack, part.id, outcomes, rowStatus === 'WAITING' ? after : 0);
            chunks += 1;
            // Withdrawn in the meantime: the rows of this chunk still name what they became.
            if (part.partStatus === 'WITHDRAWN') throw packStatusRefusal({ packStatus: 'WITHDRAWN' }, 'SIGNED');
        }
    }
    return chunks;
}

/** The kind reads as loading before its first record is written, so a withdrawal in that moment looks for one. */
const beginPart = (ctx: RequestContext, pack: PackRow, partId: string): Promise<PartRow> => runInTenantContext(ctx, async (db) => {
    await lockTaxBook(db, pack.bookId);
    await assertPackSignedInTx(db, ctx, pack.id);
    const part = await db.erpMigrationPart.findFirstOrThrow({ where: { id: partId, tenantId: ctx.tenantId }, select: partSelect });
    return part.partStatus === 'STAGED' ? movePart(db, ctx, part, { partStatus: 'LOADING' }) : part;
}, PACK_TX);

const readChunk = <K extends ChunkKind>(ctx: RequestContext, partId: string, rowKind: K, rowStatus: 'WAITING' | 'HELD', after: number, take: number) =>
    runInTenantContext(ctx, (db) => readStagedRows(db, ctx, rowKind, { partId, rowStatus, lineNo: { gt: after } }, take));

// ─── Stock value ─────────────────────────────────────────────────────────

/** State what the migrated stock cost, once it is in ERP and the opening is posted. A second person approves it. */
export async function prepareErpMigrationStockCosts(ctx: RequestContext, packId: string) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpMigrationPack', packId);
    await refreshPack(ctx, packId);
    const { prepared } = await stateStockCosts(ctx, packId);
    return runInTenantContext(ctx, async (db) => {
        const pack = await readPack(db, ctx, packId);
        if (prepared > 0) {
            await logEvent(db, ctx, {
                action: 'ERP_MIGRATION_STOCK_COSTS_STATED', entityType: 'ErpMigrationPack', entityId: pack.id,
                detailsJson: { category: 'custom', event: 'erp_migration_stock_costs_stated', bookId: pack.bookId, packNo: pack.packNo, adjustments: prepared },
            });
        }
        return { ...(await packView(db, ctx, pack)), prepared };
    }, PACK_TX);
}

// ─── Set a row aside ─────────────────────────────────────────────────────

export interface SetAsideMigrationRowInput {
    code: string;
    /** For a customer, a supplier or an item: the record already in ERP that stands for it. */
    targetId?: string | null;
}

/**
 * Leave one row out, by a person and with a closed code. Acceptance shows every
 * such row and what it comes to. The opening balances have none: they balance
 * only whole.
 */
export async function setAsideErpMigrationRow(ctx: RequestContext, packId: string, rowId: string, input: SetAsideMigrationRowInput) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpMigrationPack', packId);
    const setAsideCode = oneOf(input.code, SET_ASIDE_CODES, 'code');
    const targetId = input.targetId ?? null;
    await refreshPack(ctx, packId);
    const head = await runInTenantContext(ctx, async (db) => {
        const pack = await readPack(db, ctx, packId);
        const row = isErpRecordId(rowId) ? await db.erpMigrationRow.findFirst({ where: { id: rowId, tenantId: ctx.tenantId, part: { packId } }, select: { rowKind: true } }) : null;
        if (!row) throw notFound('Migration row not found.');
        return { bookId: pack.bookId, rowKind: oneOf(row.rowKind, MIGRATION_KINDS, 'rowKind') };
    });
    const { rowKind } = head;
    if (rowKind === 'PAYROLL_YTD') await assertPayrollView(ctx, 'ErpMigrationPack', packId);
    if (isOpeningKind(rowKind)) {
        throw new ConflictError('The opening balances come over whole. Withdraw the pack and stage it again.', { reason: 'ERP_MIGRATION_OPENING_WHOLE' });
    }
    const targetType = targetId === null ? null : rowKind in MASTER_TARGETS ? MASTER_TARGETS[rowKind as keyof typeof MASTER_TARGETS] : undefined;
    if (targetType === undefined || (targetId !== null && !isErpRecordId(targetId))) {
        throw badRequest('Only a customer, a supplier or an item may name the record that stands for it.', { reason: 'ERP_FIELD_INVALID', field: 'targetId' });
    }
    return runInTenantContext(ctx, async (db) => {
        await lockTaxBook(db, head.bookId);
        const pack = await readPack(db, ctx, packId);
        const row = await db.erpMigrationRow.findFirstOrThrow({
            where: { id: rowId, tenantId: ctx.tenantId }, select: { id: true, partId: true, rowStatus: true, setAsideCode: true, targetId: true, version: true, migrationContent: rowKind === 'STOCK_LAYERS' },
        });
        const answer = (replayed: boolean) => ({ rowId, rowStatus: 'SET_ASIDE' as const, setAsideCode, replayed });
        if (row.rowStatus === 'SET_ASIDE' && row.setAsideCode === setAsideCode && (targetId === null || row.targetId === targetId)) return answer(true);
        if (pack.packStatus !== 'SIGNED' && pack.packStatus !== 'WITHDRAWN') throw packStatusRefusal(pack, 'SIGNED');
        if (row.rowStatus !== 'HELD' && !(rowKind === 'ASSETS' && row.rowStatus === 'LOADED')) {
            throw new ConflictError('Only a row that is held, or whose asset was given up, is set aside.', { reason: 'ERP_MIGRATION_ROW_NOT_HELD', rowStatus: row.rowStatus });
        }
        if (rowKind === 'ASSETS') {
            const asset = await db.fixedAsset.findFirst({ where: { tenantId: ctx.tenantId, commandId: assetCommandId(row.id) }, select: { assetStatus: true } });
            if (asset && asset.assetStatus !== 'REJECTED' && asset.assetStatus !== 'WITHDRAWN') {
                throw new ConflictError('The asset this row became still stands. Withdraw or reject it first.', { reason: 'ERP_MIGRATION_ASSET_STANDS', assetStatus: asset.assetStatus });
            }
        }
        if (rowKind === 'STOCK_LAYERS') {
            const { warehouseCode } = JSON.parse(row.migrationContent) as StockContent;
            const warehouseId = (await readWarehouses(db, ctx, [warehouseCode])).get(warehouseCode);
            const activation = warehouseId ? (await readPackActivations(db, ctx, packId)).get(warehouseId) : undefined;
            if (activation && activation.status !== 'REJECTED') {
                throw new ConflictError('This warehouse waits for its approval, or has it. Its rows stay as they are.', { reason: 'ERP_MIGRATION_ROW_LOADING' });
            }
        }
        if (targetId !== null && !(await recordExists(db, ctx, rowKind, targetId))) throw notFound('The record that stands for this row was not found.');
        const done = await db.erpMigrationRow.updateMany({
            where: { id: row.id, tenantId: ctx.tenantId, version: row.version },
            data: {
                rowStatus: 'SET_ASIDE', outcomeCode: null, setAsideCode, setAsideByUserId: ctx.userId, setAsideAt: new Date(), version: row.version + 1,
                ...(targetId !== null && row.targetId === null ? { targetType, targetId } : {}),
            },
        });
        if (done.count !== 1) throw erpStaleVersion('migration row', { id: row.id });
        const part = await db.erpMigrationPart.findFirstOrThrow({ where: { id: row.partId, tenantId: ctx.tenantId }, select: partSelect });
        await settlePartInTx(db, ctx, part);
        await logEvent(db, ctx, {
            action: 'ERP_MIGRATION_ROW_SET_ASIDE', entityType: 'ErpMigrationPack', entityId: pack.id,
            detailsJson: { category: 'custom', event: 'erp_migration_row_set_aside', bookId: pack.bookId, packNo: pack.packNo, rowKind, rowId, setAsideCode, ...(targetId === null ? {} : { targetId }) },
        });
        return answer(false);
    }, PACK_TX);
}

async function recordExists(db: PrismaTx, ctx: RequestContext, rowKind: MigrationKind, id: string): Promise<boolean> {
    const where = { id, tenantId: ctx.tenantId };
    if (rowKind === 'CUSTOMERS') return (await db.erpCustomer.count({ where })) === 1;
    if (rowKind === 'SUPPLIERS') return (await db.erpSupplier.count({ where })) === 1;
    return (await db.erpItem.count({ where })) === 1;
}
