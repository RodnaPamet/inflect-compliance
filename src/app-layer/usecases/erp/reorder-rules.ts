/**
 * Reorder rules (Inflect Business P25.1c): when an item is running low in a
 * warehouse, how much to buy then, and from whom.
 *
 * One rule per warehouse and item, keeping both (trigger); changing it names
 * the version read, and a rule is taken out of use, never deleted. The
 * supplier is one with terms in use for the item, because the terms say in
 * which unit and from which quantity it can be bought. A rule orders nothing
 * and asks for nothing by itself: a person asks a warehouse for its proposals
 * (`reorder-proposals.ts`).
 */
import type { Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError, notFound } from '@/lib/errors/types';
import { formatQuantity, parseQuantity, quantityOf } from '@/lib/erp/quantity';
import { assertErpInventory, erpPageSize, erpStaleVersion, isErpRecordId } from './policy';
import { lockErpStockMaster } from './warehouses';

const ruleSelect = {
    id: true, warehouseId: true, itemId: true, supplierId: true, reorderPoint: true, reorderQuantity: true,
    active: true, version: true, createdAt: true, updatedAt: true,
    warehouse: { select: { warehouseCode: true, warehouseLabel: true } },
    item: { select: { sku: true, itemLabel: true, unit: { select: { unitCode: true, quantityDecimals: true } } } },
    supplier: { select: { supplierNumber: true, legalName: true } },
} satisfies Prisma.ErpReorderRuleSelect;
type RuleRow = Prisma.ErpReorderRuleGetPayload<{ select: typeof ruleSelect }>;

function ruleView(row: RuleRow) {
    return { ...row, reorderPoint: formatQuantity(quantityOf(row.reorderPoint)), reorderQuantity: formatQuantity(quantityOf(row.reorderQuantity)) };
}
export type ErpReorderRuleView = ReturnType<typeof ruleView>;

/** The quantities a caller named, in the item's base unit. */
function ruleQuantities(input: { reorderPoint?: string; reorderQuantity?: string }, decimals: number) {
    const data: { reorderPoint?: string; reorderQuantity?: string } = {};
    if (input.reorderPoint !== undefined) {
        const point = parseQuantity(input.reorderPoint, { decimals, allow: 'NOT_NEGATIVE' });
        if (!point.ok) {
            throw badRequest('A reorder point is zero or more, with no more decimals than the item’s own unit has.', { reason: 'ERP_FIELD_INVALID', field: 'reorderPoint' });
        }
        data.reorderPoint = point.text;
    }
    if (input.reorderQuantity !== undefined) {
        const quantity = parseQuantity(input.reorderQuantity, { decimals });
        if (!quantity.ok) {
            throw badRequest('A reorder quantity is above zero, with no more decimals than the item’s own unit has.', { reason: 'ERP_FIELD_INVALID', field: 'reorderQuantity' });
        }
        data.reorderQuantity = quantity.text;
    }
    return data;
}

/** The supplier is in use and sells the item under terms in use. */
async function assertSupplies(db: PrismaTx, ctx: RequestContext, supplierId: string, itemId: string): Promise<void> {
    const supplier = isErpRecordId(supplierId)
        ? await db.erpSupplier.findFirst({ where: { tenantId: ctx.tenantId, id: supplierId }, select: { status: true } })
        : null;
    if (!supplier) throw notFound('Supplier not found.');
    if (supplier.status !== 'ACTIVE') throw new ConflictError('This supplier is archived.', { reason: 'ERP_SUPPLIER_INACTIVE' });
    const term = await db.erpSupplierItemTerm.findFirst({
        where: { tenantId: ctx.tenantId, supplierId, itemId, active: true }, select: { id: true },
    });
    if (!term) {
        throw new ConflictError('This supplier has no terms in use for this item. Record them first.', { reason: 'ERP_REORDER_TERMS_REQUIRED' });
    }
}

export async function listErpReorderRules(
    ctx: RequestContext,
    query: { warehouseId?: string; itemId?: string; supplierId?: string; active?: boolean; cursor?: string; pageSize?: number } = {},
): Promise<{ items: ErpReorderRuleView[]; nextCursor: string | null }> {
    await assertErpInventory(ctx, 'view', 'ErpReorderRule');
    const take = erpPageSize(query.pageSize);
    return runInTenantContext(ctx, async (db) => {
        const rows = await db.erpReorderRule.findMany({
            where: {
                tenantId: ctx.tenantId,
                ...(query.warehouseId ? { warehouseId: query.warehouseId } : {}),
                ...(query.itemId ? { itemId: query.itemId } : {}),
                ...(query.supplierId ? { supplierId: query.supplierId } : {}),
                ...(query.active !== undefined ? { active: query.active } : {}),
            },
            orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
            ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
            take: take + 1,
            select: ruleSelect,
        });
        const page = rows.slice(0, take);
        return { items: page.map(ruleView), nextCursor: rows.length > take ? page[page.length - 1].id : null };
    });
}

export interface ErpReorderRuleInput {
    warehouseId: string;
    itemId: string;
    supplierId: string;
    /** Decimal text in the item's base unit. */
    reorderPoint: string;
    reorderQuantity: string;
}

export async function createErpReorderRule(ctx: RequestContext, input: ErpReorderRuleInput): Promise<ErpReorderRuleView> {
    await assertErpInventory(ctx, 'purchasing', 'ErpReorderRule');
    return runInTenantContext(ctx, async (db) => {
        await lockErpStockMaster(db, ctx.tenantId);
        const warehouse = isErpRecordId(input.warehouseId)
            ? await db.erpWarehouse.findFirst({ where: { tenantId: ctx.tenantId, id: input.warehouseId }, select: { status: true } })
            : null;
        if (!warehouse) throw notFound('Warehouse not found.');
        if (warehouse.status === 'ARCHIVED') throw new ConflictError('The warehouse is archived.', { reason: 'ERP_WAREHOUSE_ARCHIVED' });
        const item = isErpRecordId(input.itemId)
            ? await db.erpItem.findFirst({
                  where: { tenantId: ctx.tenantId, id: input.itemId },
                  select: { status: true, itemKind: true, unit: { select: { quantityDecimals: true } } },
              })
            : null;
        if (!item) throw notFound('Item not found.');
        if (item.status !== 'ACTIVE') throw new ConflictError('This item is archived.', { reason: 'ERP_ITEM_ARCHIVED' });
        if (item.itemKind !== 'GOODS') throw new ConflictError('Only goods are kept in stock.', { reason: 'ERP_ITEM_NOT_GOODS' });
        await assertSupplies(db, ctx, input.supplierId, input.itemId);
        const quantities = ruleQuantities(input, item.unit.quantityDecimals);
        const existing = await db.erpReorderRule.findFirst({
            where: { tenantId: ctx.tenantId, warehouseId: input.warehouseId, itemId: input.itemId }, select: { id: true },
        });
        if (existing) {
            throw new ConflictError('This warehouse already has a reorder rule for this item. Change that one.', { reason: 'ERP_REORDER_RULE_EXISTS', ruleId: existing.id });
        }
        const row = await db.erpReorderRule.create({
            data: {
                tenantId: ctx.tenantId, warehouseId: input.warehouseId, itemId: input.itemId, supplierId: input.supplierId,
                reorderPoint: quantities.reorderPoint as string, reorderQuantity: quantities.reorderQuantity as string,
                createdByUserId: ctx.userId ?? null,
            },
            select: ruleSelect,
        });
        const view = ruleView(row);
        await logEvent(db, ctx, {
            action: 'ERP_REORDER_RULE_CREATED', entityType: 'ErpReorderRule', entityId: row.id,
            detailsJson: {
                category: 'custom', event: 'erp_reorder_rule_created', warehouseId: row.warehouseId, itemId: row.itemId,
                supplierId: row.supplierId, reorderPoint: view.reorderPoint, reorderQuantity: view.reorderQuantity,
            },
        });
        return view;
    });
}

export interface ErpReorderRuleChange {
    expectedVersion: number;
    supplierId?: string;
    reorderPoint?: string;
    reorderQuantity?: string;
    active?: boolean;
}

export async function updateErpReorderRule(ctx: RequestContext, ruleId: string, change: ErpReorderRuleChange): Promise<ErpReorderRuleView> {
    await assertErpInventory(ctx, 'purchasing', 'ErpReorderRule', ruleId);
    if (!isErpRecordId(ruleId)) throw notFound('Reorder rule not found.');
    return runInTenantContext(ctx, async (db) => {
        await lockErpStockMaster(db, ctx.tenantId);
        const where = { tenantId: ctx.tenantId, id: ruleId };
        const current = await db.erpReorderRule.findFirst({ where, select: ruleSelect });
        if (!current) throw notFound('Reorder rule not found.');
        const active = change.active ?? current.active;
        // A new supplier, or a rule put back in use, needs a supplier it can be bought from.
        if (change.supplierId !== undefined || (active && !current.active)) {
            await assertSupplies(db, ctx, change.supplierId ?? current.supplierId, current.itemId);
        }
        const data = {
            ...ruleQuantities(change, current.item.unit.quantityDecimals),
            ...(change.supplierId !== undefined ? { supplierId: change.supplierId } : {}),
            ...(change.active !== undefined ? { active: change.active } : {}),
        };
        const updated = await db.erpReorderRule.updateMany({ where: { ...where, version: change.expectedVersion }, data: { ...data, version: { increment: 1 } } });
        const latest = ruleView(await db.erpReorderRule.findFirstOrThrow({ where, select: ruleSelect }));
        if (updated.count !== 1) throw erpStaleVersion('reorder rule', latest);
        await logEvent(db, ctx, {
            action: 'ERP_REORDER_RULE_UPDATED', entityType: 'ErpReorderRule', entityId: ruleId,
            detailsJson: {
                category: 'custom', event: 'erp_reorder_rule_updated', changed: Object.keys(data), supplierId: latest.supplierId,
                reorderPoint: latest.reorderPoint, reorderQuantity: latest.reorderQuantity, active: latest.active, version: latest.version,
            },
        });
        return latest;
    });
}
