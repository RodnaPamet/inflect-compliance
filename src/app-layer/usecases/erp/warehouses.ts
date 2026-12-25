/**
 * Warehouses, their bins, and which system writes their stock (Inflect
 * Business P25.1a).
 *
 * Rules a careless edit undoes:
 * - A new warehouse opens an EXTERNAL writer window in the same transaction
 *   (decision U15): ERP reads it as somebody else's stock until an approved
 *   activation says otherwise (`stock-activations.ts`). Nothing here opens an
 *   ERP window, and the trigger `erp_stock_authority_guard` admits one only
 *   for an approved activation, from any writer.
 * - A warehouse keeps its code, and a bin its warehouse, code and use
 *   (triggers): moving goods between bins is a movement, never a relabelled
 *   bin.
 * - Freezing and unfreezing are P25.2b's own acts with their own approval, so
 *   a status change here refuses a FROZEN warehouse rather than thawing it.
 */
import type { ErpBinUse, ErpWarehouseStatus, Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError, notFound } from '@/lib/errors/types';
import { sanitizePlainText } from '@/lib/security/sanitize';
import { stockAuthorityAt } from '@/lib/erp/stock-authority';
import { runStockTx } from './stock-journal';
import { assertErpInventory, erpPageSize, erpStaleVersion, isErpRecordId } from './policy';

const warehouseSelect = {
    id: true, warehouseCode: true, warehouseLabel: true, status: true, frozenAt: true, frozenByUserId: true, freezeCode: true,
    lastUnfrozenAt: true, lastUnfrozenByUserId: true,
    version: true, createdAt: true, updatedAt: true,
} satisfies Prisma.ErpWarehouseSelect;

const binSelect = {
    id: true, warehouseId: true, binCode: true, binUse: true, active: true, version: true,
} satisfies Prisma.ErpBinSelect;

const authoritySelect = {
    id: true, warehouseId: true, writer: true, externalSystem: true, validFrom: true, validTo: true,
} satisfies Prisma.ErpStockAuthoritySelect;

type WarehouseRow = Prisma.ErpWarehouseGetPayload<{ select: typeof warehouseSelect }>;
export type ErpBinView = Prisma.ErpBinGetPayload<{ select: typeof binSelect }>;
export type ErpStockAuthorityView = Prisma.ErpStockAuthorityGetPayload<{ select: typeof authoritySelect }>;
/** A warehouse and who writes its stock now; `stockAuthority` null means nobody does. */
export type ErpWarehouseView = WarehouseRow & { stockAuthority: ErpStockAuthorityView | null };

const BINS_MAX = 2000;
const WINDOWS_MAX = 100;

// ─── Validation ─────────────────────────────────────────────────────────────

/** One line of text, sanitised, 1 to `max` characters. */
export function erpInventoryText(value: unknown, field: string, max: number): string {
    const text = typeof value === 'string' ? sanitizePlainText(value).replace(/\s+/g, ' ').trim() : '';
    if (text.length < 1 || text.length > max) {
        throw badRequest(`${field} must be 1 to ${max} characters.`, { reason: 'ERP_FIELD_INVALID', field });
    }
    return text;
}

/** A place's code as stored: upper case, so `a-1` and `A-1` are one bin. */
function placeCode(value: unknown, field: string, max: number): string {
    const code = typeof value === 'string' ? value.trim().toUpperCase() : '';
    if (code.length > max || !/^[A-Z0-9][A-Z0-9._/-]*$/.test(code)) {
        throw badRequest(`A code is 1 to ${max} Latin letters, digits, dots, dashes, slashes or underscores.`, { reason: 'ERP_FIELD_INVALID', field });
    }
    return code;
}

/**
 * The lock every write of stock master data takes first: warehouses, units,
 * barcodes and supplier terms of one workspace take turns, so "read, decide,
 * write" is one step and a race answers with a sentence rather than a unique
 * violation. These are rare, small writes.
 */
export async function lockErpStockMaster(db: PrismaTx, tenantId: string): Promise<void> {
    await db.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', `erp-stock-master:${tenantId}`);
}

/** The windows in force at `at` for these warehouses, in one read. */
async function withAuthority(db: PrismaTx, tenantId: string, warehouses: WarehouseRow[], at: Date): Promise<ErpWarehouseView[]> {
    if (warehouses.length === 0) return [];
    const windows = await db.erpStockAuthority.findMany({
        where: {
            tenantId,
            warehouseId: { in: warehouses.map((w) => w.id) },
            validFrom: { lte: at },
            OR: [{ validTo: null }, { validTo: { gt: at } }],
        },
        select: authoritySelect,
        // The windows of a warehouse never overlap (trigger), so one each.
        take: warehouses.length,
    });
    return warehouses.map((warehouse) => ({
        ...warehouse,
        stockAuthority: stockAuthorityAt(windows.filter((w) => w.warehouseId === warehouse.id), at),
    }));
}

export async function readWarehouse(db: PrismaTx, ctx: RequestContext, warehouseId: string): Promise<ErpWarehouseView> {
    const row = isErpRecordId(warehouseId)
        ? await db.erpWarehouse.findFirst({ where: { tenantId: ctx.tenantId, id: warehouseId }, select: warehouseSelect })
        : null;
    if (!row) throw notFound('Warehouse not found.');
    return (await withAuthority(db, ctx.tenantId, [row], new Date()))[0];
}

// ─── Warehouses ─────────────────────────────────────────────────────────────

export interface ErpWarehouseInput {
    warehouseCode: string;
    warehouseLabel: string;
    /** The system that writes its stock today, for people to read; never an address or a secret. */
    externalSystem?: string | null;
}

export async function listErpWarehouses(
    ctx: RequestContext, query: { status?: ErpWarehouseStatus; cursor?: string; pageSize?: number } = {},
): Promise<{ items: ErpWarehouseView[]; nextCursor: string | null }> {
    await assertErpInventory(ctx, 'view', 'ErpWarehouse');
    const take = erpPageSize(query.pageSize);
    return runInTenantContext(ctx, async (db) => {
        const rows = await db.erpWarehouse.findMany({
            where: { tenantId: ctx.tenantId, ...(query.status ? { status: query.status } : {}) },
            orderBy: [{ warehouseCode: 'asc' }, { id: 'asc' }],
            ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
            take: take + 1,
            select: warehouseSelect,
        });
        const page = rows.slice(0, take);
        return {
            items: await withAuthority(db, ctx.tenantId, page, new Date()),
            nextCursor: rows.length > take ? page[page.length - 1].id : null,
        };
    });
}

/** A warehouse, its bins and every window of who wrote its stock, newest first. */
export async function getErpWarehouse(ctx: RequestContext, warehouseId: string) {
    await assertErpInventory(ctx, 'view', 'ErpWarehouse', warehouseId);
    return runInTenantContext(ctx, async (db) => {
        const warehouse = await readWarehouse(db, ctx, warehouseId);
        const bins = await db.erpBin.findMany({
            where: { tenantId: ctx.tenantId, warehouseId },
            orderBy: [{ binCode: 'asc' }],
            take: BINS_MAX,
            select: binSelect,
        });
        const authorities = await db.erpStockAuthority.findMany({
            where: { tenantId: ctx.tenantId, warehouseId },
            orderBy: [{ validFrom: 'desc' }, { id: 'asc' }],
            take: WINDOWS_MAX,
            select: authoritySelect,
        });
        return { warehouse, bins, authorities };
    });
}

export async function createErpWarehouse(ctx: RequestContext, input: ErpWarehouseInput): Promise<ErpWarehouseView> {
    await assertErpInventory(ctx, 'manage', 'ErpWarehouse');
    const warehouseCode = placeCode(input.warehouseCode, 'warehouseCode', 20);
    const warehouseLabel = erpInventoryText(input.warehouseLabel, 'warehouseLabel', 120);
    const externalSystem = input.externalSystem ? erpInventoryText(input.externalSystem, 'externalSystem', 80) : null;
    return runInTenantContext(ctx, async (db) => {
        await lockErpStockMaster(db, ctx.tenantId);
        const existing = await db.erpWarehouse.findFirst({ where: { tenantId: ctx.tenantId, warehouseCode }, select: { id: true } });
        if (existing) throw new ConflictError('A warehouse with this code exists.', { reason: 'ERP_WAREHOUSE_CODE_TAKEN', warehouseId: existing.id });
        const warehouse = await db.erpWarehouse.create({
            data: { tenantId: ctx.tenantId, warehouseCode, warehouseLabel, createdByUserId: ctx.userId ?? null },
            select: warehouseSelect,
        });
        const stockAuthority = await db.erpStockAuthority.create({
            data: {
                tenantId: ctx.tenantId, warehouseId: warehouse.id, writer: 'EXTERNAL', externalSystem,
                validFrom: warehouse.createdAt, createdByUserId: ctx.userId ?? null,
            },
            select: authoritySelect,
        });
        await logEvent(db, ctx, {
            action: 'ERP_WAREHOUSE_CREATED', entityType: 'ErpWarehouse', entityId: warehouse.id,
            detailsJson: { category: 'custom', event: 'erp_warehouse_created', warehouseCode, stockWriter: 'EXTERNAL', stockAuthorityId: stockAuthority.id },
        });
        return { ...warehouse, stockAuthority };
    });
}

export interface ErpWarehouseChange {
    expectedVersion: number;
    warehouseLabel?: string;
    status?: 'ACTIVE' | 'ARCHIVED';
}

/** Relabel, archive or bring back a warehouse. */
export async function updateErpWarehouse(ctx: RequestContext, warehouseId: string, change: ErpWarehouseChange): Promise<ErpWarehouseView> {
    await assertErpInventory(ctx, 'manage', 'ErpWarehouse', warehouseId);
    const data: Prisma.ErpWarehouseUpdateManyMutationInput = {};
    if (change.warehouseLabel !== undefined) data.warehouseLabel = erpInventoryText(change.warehouseLabel, 'warehouseLabel', 120);
    if (change.status !== undefined) data.status = change.status;
    return runInTenantContext(ctx, async (db) => {
        await lockErpStockMaster(db, ctx.tenantId);
        const current = await readWarehouse(db, ctx, warehouseId);
        if (current.version !== change.expectedVersion) throw erpStaleVersion('warehouse', current);
        if (change.status !== undefined && current.status === 'FROZEN') {
            throw new ConflictError('This warehouse is frozen. Its freeze is lifted first, by somebody who approves it.', { reason: 'ERP_WAREHOUSE_FROZEN' });
        }
        if (change.status === 'ARCHIVED' && current.stockAuthority?.writer === 'ERP') {
            throw new ConflictError('ERP writes this warehouse’s stock. Hand its stock back first.', { reason: 'ERP_WAREHOUSE_WRITTEN_BY_ERP' });
        }
        const updated = await db.erpWarehouse.updateMany({
            where: { tenantId: ctx.tenantId, id: warehouseId, version: change.expectedVersion },
            data: { ...data, version: { increment: 1 } },
        });
        const latest = await readWarehouse(db, ctx, warehouseId);
        if (updated.count !== 1) throw erpStaleVersion('warehouse', latest);
        await logEvent(db, ctx, {
            action: 'ERP_WAREHOUSE_UPDATED', entityType: 'ErpWarehouse', entityId: warehouseId,
            detailsJson: { category: 'custom', event: 'erp_warehouse_updated', changed: Object.keys(data), status: latest.status, version: latest.version },
        });
        return latest;
    });
}

// ─── Bins ───────────────────────────────────────────────────────────────────

/** Add a bin. A QUARANTINE bin's stock is on hand and never available. */
export async function addErpBin(ctx: RequestContext, warehouseId: string, input: { binCode: string; binUse?: ErpBinUse }): Promise<ErpBinView> {
    await assertErpInventory(ctx, 'manage', 'ErpBin');
    const binCode = placeCode(input.binCode, 'binCode', 30);
    const binUse = input.binUse ?? 'STORAGE';
    return runInTenantContext(ctx, async (db) => {
        await lockErpStockMaster(db, ctx.tenantId);
        const warehouse = await readWarehouse(db, ctx, warehouseId);
        if (warehouse.status === 'ARCHIVED') throw new ConflictError('This warehouse is archived.', { reason: 'ERP_WAREHOUSE_ARCHIVED' });
        const existing = await db.erpBin.findFirst({ where: { tenantId: ctx.tenantId, warehouseId, binCode }, select: { id: true } });
        if (existing) throw new ConflictError('This warehouse has a bin with this code.', { reason: 'ERP_BIN_CODE_TAKEN', binId: existing.id });
        const count = await db.erpBin.count({ where: { tenantId: ctx.tenantId, warehouseId } });
        if (count >= BINS_MAX) throw new ConflictError('A warehouse has at most 2000 bins.', { reason: 'ERP_BIN_LIMIT' });
        const bin = await db.erpBin.create({
            data: { tenantId: ctx.tenantId, warehouseId, binCode, binUse, createdByUserId: ctx.userId ?? null },
            select: binSelect,
        });
        await logEvent(db, ctx, {
            action: 'ERP_BIN_CREATED', entityType: 'ErpBin', entityId: bin.id,
            detailsJson: { category: 'custom', event: 'erp_bin_created', warehouseId, binCode, binUse },
        });
        return bin;
    });
}

/** Take a bin out of use, or bring it back. A bin holding stock ERP keeps stays in use (trigger). */
export async function updateErpBin(ctx: RequestContext, binId: string, change: { expectedVersion: number; active: boolean }): Promise<ErpBinView> {
    await assertErpInventory(ctx, 'manage', 'ErpBin', binId);
    if (!isErpRecordId(binId)) throw notFound('Bin not found.');
    return runStockTx(ctx, async (db) => {
        const updated = await db.erpBin.updateMany({
            where: { tenantId: ctx.tenantId, id: binId, version: change.expectedVersion },
            data: { active: change.active, version: { increment: 1 } },
        });
        const latest = await db.erpBin.findFirst({ where: { tenantId: ctx.tenantId, id: binId }, select: binSelect });
        if (!latest) throw notFound('Bin not found.');
        if (updated.count !== 1) throw erpStaleVersion('bin', latest);
        await logEvent(db, ctx, {
            action: 'ERP_BIN_UPDATED', entityType: 'ErpBin', entityId: binId,
            detailsJson: { category: 'custom', event: 'erp_bin_updated', active: latest.active, version: latest.version },
        });
        return latest;
    });
}
