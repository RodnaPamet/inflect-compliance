/**
 * What a supplier sells an item for, and the workspace's purchasing policy
 * (Inflect Business P25.1a).
 *
 * Rules a careless edit undoes:
 * - One row of terms per supplier and item, keeping both (trigger); changing
 *   it names the version read. Terms are a default the buyer starts from: a
 *   purchase order copies its price (P25.1b), so changing terms never changes
 *   an order already written.
 * - The purchase unit is the item's own or one it has a conversion for, held
 *   here and by the trigger, so an order can always be received in base units.
 * - The policy's tolerances are how far a supplier's bill may differ from what
 *   was ordered and received before a person reviews it (P25.3b). With no
 *   policy written they are zero: nothing passes unreviewed by default.
 */
import type { Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError, notFound } from '@/lib/errors/types';
import { erpCurrency, erpDecimal } from '@/lib/erp/normalize';
import { parseQuantity } from '@/lib/erp/quantity';
import { assertErpInventory, assertErpInventoryPerson, erpPageSize, erpStaleVersion, isErpRecordId, seesPurchasePrices } from './policy';
import { readErpUnitRatioInTx } from './stock-items';
import { erpInventoryText, lockErpStockMaster } from './warehouses';

const termSelect = {
    id: true, supplierId: true, itemId: true, supplierSku: true, purchaseUnitId: true, minQuantity: true,
    leadTimeDays: true, unitPrice: true, currency: true, active: true, version: true, createdAt: true, updatedAt: true,
    supplier: { select: { supplierNumber: true, legalName: true } },
    item: { select: { sku: true, itemLabel: true } },
    purchaseUnit: { select: { unitCode: true, unitLabel: true, quantityDecimals: true } },
} satisfies Prisma.ErpSupplierItemTermSelect;

/** Terms as every answer gives them; the price is null, and `pricesShown` false, for somebody who reads no purchase price. */
function termView(row: Prisma.ErpSupplierItemTermGetPayload<{ select: typeof termSelect }>, pricesShown: boolean) {
    return { ...row, pricesShown, unitPrice: pricesShown ? row.unitPrice : null };
}
export type ErpSupplierItemTermView = ReturnType<typeof termView>;

/** The longest lead time that can be recorded: two years. */
const LEAD_TIME_MAX_DAYS = 730;

export interface ErpSupplierItemTermValues {
    supplierSku?: string | null;
    purchaseUnitId?: string;
    minQuantity?: string;
    leadTimeDays?: number;
    unitPrice?: string;
    currency?: string;
}

/** The values a caller named, normalised; the unit and its decimals are checked in the transaction. */
function termFields(values: ErpSupplierItemTermValues): Prisma.ErpSupplierItemTermUncheckedUpdateManyInput {
    const data: Prisma.ErpSupplierItemTermUncheckedUpdateManyInput = {};
    if (values.supplierSku !== undefined) data.supplierSku = values.supplierSku ? erpInventoryText(values.supplierSku, 'supplierSku', 60) : null;
    if (values.leadTimeDays !== undefined) {
        if (!Number.isInteger(values.leadTimeDays) || values.leadTimeDays < 0 || values.leadTimeDays > LEAD_TIME_MAX_DAYS) {
            throw badRequest('A lead time is 0 to 730 days.', { reason: 'ERP_FIELD_INVALID', field: 'leadTimeDays' });
        }
        data.leadTimeDays = values.leadTimeDays;
    }
    if (values.unitPrice !== undefined) {
        const price = erpDecimal(values.unitPrice);
        if (price === null) throw badRequest('A price is decimal text with up to six decimals.', { reason: 'ERP_FIELD_INVALID', field: 'unitPrice' });
        data.unitPrice = price;
    }
    if (values.currency !== undefined) {
        const code = erpCurrency(values.currency);
        if (!code) throw badRequest('A three-letter currency code is required.', { reason: 'ERP_FIELD_INVALID', field: 'currency' });
        data.currency = code;
    }
    return data;
}

/** The purchase unit is one the item is counted in, and the smallest order fits its decimals. */
async function checkedUnitAndMinimum(
    db: PrismaTx, ctx: RequestContext, item: { id: string; unitId: string }, purchaseUnitId: string, minQuantity: string,
): Promise<{ purchaseUnitId: string; minQuantity: string }> {
    const ratio = isErpRecordId(purchaseUnitId)
        ? await readErpUnitRatioInTx(db, ctx.tenantId, { id: item.id, unit: { id: item.unitId } }, purchaseUnitId)
        : null;
    if (!ratio) throw badRequest('This item is not counted in that unit. Add the unit to the item first.', { reason: 'ERP_ITEM_UNIT_UNKNOWN' });
    const unit = await db.erpUnit.findFirst({ where: { tenantId: ctx.tenantId, id: purchaseUnitId }, select: { quantityDecimals: true } });
    const quantity = parseQuantity(minQuantity, { decimals: unit?.quantityDecimals ?? 0 });
    if (!quantity.ok) {
        throw badRequest('The smallest order is a quantity above zero, with no more decimals than its unit has.', { reason: 'ERP_FIELD_INVALID', field: 'minQuantity' });
    }
    return { purchaseUnitId, minQuantity: quantity.text };
}

export async function listErpSupplierItemTerms(
    ctx: RequestContext,
    query: { supplierId?: string; itemId?: string; active?: boolean; cursor?: string; pageSize?: number } = {},
): Promise<{ items: ErpSupplierItemTermView[]; nextCursor: string | null }> {
    await assertErpInventory(ctx, 'view', 'ErpSupplierItemTerm');
    const take = erpPageSize(query.pageSize);
    return runInTenantContext(ctx, async (db) => {
        const rows = await db.erpSupplierItemTerm.findMany({
            where: {
                tenantId: ctx.tenantId,
                ...(query.supplierId ? { supplierId: query.supplierId } : {}),
                ...(query.itemId ? { itemId: query.itemId } : {}),
                ...(query.active !== undefined ? { active: query.active } : {}),
            },
            orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
            ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
            take: take + 1,
            select: termSelect,
        });
        const page = rows.slice(0, take);
        const pricesShown = seesPurchasePrices(ctx);
        return { items: page.map((row) => termView(row, pricesShown)), nextCursor: rows.length > take ? page[page.length - 1].id : null };
    });
}

export interface ErpSupplierItemTermInput extends ErpSupplierItemTermValues {
    supplierId: string;
    itemId: string;
    unitPrice: string;
}

/** Record what a supplier sells an item for. The unit defaults to the item's, the currency to the supplier's. */
export async function createErpSupplierItemTerm(ctx: RequestContext, input: ErpSupplierItemTermInput): Promise<ErpSupplierItemTermView> {
    await assertErpInventory(ctx, 'purchasing', 'ErpSupplierItemTerm');
    const fields = termFields(input);
    return runInTenantContext(ctx, async (db) => {
        await lockErpStockMaster(db, ctx.tenantId);
        const supplier = isErpRecordId(input.supplierId)
            ? await db.erpSupplier.findFirst({ where: { tenantId: ctx.tenantId, id: input.supplierId }, select: { status: true, currency: true } })
            : null;
        if (!supplier) throw notFound('Supplier not found.');
        if (supplier.status !== 'ACTIVE') throw new ConflictError('This supplier is archived.', { reason: 'ERP_SUPPLIER_INACTIVE' });
        const item = isErpRecordId(input.itemId)
            ? await db.erpItem.findFirst({ where: { tenantId: ctx.tenantId, id: input.itemId }, select: { id: true, unitId: true, status: true } })
            : null;
        if (!item) throw notFound('Item not found.');
        if (item.status !== 'ACTIVE') throw new ConflictError('This item is archived.', { reason: 'ERP_ITEM_ARCHIVED' });
        const existing = await db.erpSupplierItemTerm.findFirst({
            where: { tenantId: ctx.tenantId, supplierId: input.supplierId, itemId: input.itemId }, select: { id: true },
        });
        if (existing) {
            throw new ConflictError('This supplier already has terms for this item. Change those.', { reason: 'ERP_SUPPLIER_TERM_EXISTS', termId: existing.id });
        }
        const counted = await checkedUnitAndMinimum(db, ctx, item, input.purchaseUnitId ?? item.unitId, input.minQuantity ?? '1');
        const term = await db.erpSupplierItemTerm.create({
            data: {
                tenantId: ctx.tenantId, supplierId: input.supplierId, itemId: input.itemId,
                supplierSku: (fields.supplierSku as string | null | undefined) ?? null,
                ...counted,
                leadTimeDays: input.leadTimeDays ?? 0,
                unitPrice: fields.unitPrice as string,
                currency: (fields.currency as string | undefined) ?? supplier.currency,
                createdByUserId: ctx.userId ?? null,
            },
            select: termSelect,
        });
        await logEvent(db, ctx, {
            action: 'ERP_SUPPLIER_TERM_CREATED', entityType: 'ErpSupplierItemTerm', entityId: term.id,
            detailsJson: { category: 'custom', event: 'erp_supplier_term_created', supplierId: input.supplierId, itemId: input.itemId, unitPrice: term.unitPrice, currency: term.currency },
        });
        return termView(term, seesPurchasePrices(ctx));
    });
}

export async function updateErpSupplierItemTerm(
    ctx: RequestContext, termId: string, change: ErpSupplierItemTermValues & { expectedVersion: number; active?: boolean },
): Promise<ErpSupplierItemTermView> {
    await assertErpInventory(ctx, 'purchasing', 'ErpSupplierItemTerm', termId);
    if (!isErpRecordId(termId)) throw notFound('Supplier terms not found.');
    const data = termFields(change);
    if (change.active !== undefined) data.active = change.active;
    return runInTenantContext(ctx, async (db) => {
        // The lock a unit's retirement takes: terms never start counting in a
        // unit that is being taken out of use.
        await lockErpStockMaster(db, ctx.tenantId);
        const where = { tenantId: ctx.tenantId, id: termId };
        const current = await db.erpSupplierItemTerm.findFirst({ where, select: { ...termSelect, item: { select: { id: true, unitId: true } } } });
        if (!current) throw notFound('Supplier terms not found.');
        const active = change.active ?? current.active;
        if (change.purchaseUnitId !== undefined || change.minQuantity !== undefined || (active && !current.active)) {
            Object.assign(data, await checkedUnitAndMinimum(
                db, ctx, current.item, change.purchaseUnitId ?? current.purchaseUnitId, change.minQuantity ?? current.minQuantity,
            ));
        }
        const updated = await db.erpSupplierItemTerm.updateMany({ where: { ...where, version: change.expectedVersion }, data: { ...data, version: { increment: 1 } } });
        const latest = await db.erpSupplierItemTerm.findFirstOrThrow({ where, select: termSelect });
        if (updated.count !== 1) throw erpStaleVersion('supplier term', termView(latest, seesPurchasePrices(ctx)));
        await logEvent(db, ctx, {
            action: 'ERP_SUPPLIER_TERM_UPDATED', entityType: 'ErpSupplierItemTerm', entityId: termId,
            detailsJson: { category: 'custom', event: 'erp_supplier_term_updated', changed: Object.keys(data), unitPrice: latest.unitPrice, currency: latest.currency, version: latest.version },
        });
        return termView(latest, seesPurchasePrices(ctx));
    });
}

// ─── The purchasing policy ──────────────────────────────────────────────────

const policySelect = {
    quantityToleranceBp: true, priceToleranceBp: true, amountToleranceMinor: true, salesOrderSecondPerson: true, version: true, updatedAt: true,
} satisfies Prisma.ErpPurchasingPolicySelect;

export interface ErpPurchasingPolicyView {
    quantityToleranceBp: number;
    priceToleranceBp: number;
    amountToleranceMinor: number;
    /** While true, a sales order is confirmed by an approver who did not write it (P25.3e). */
    salesOrderSecondPerson: boolean;
    /** 0 while no policy was written: every tolerance is zero, and whoever writes a sales order may confirm it. */
    version: number;
    updatedAt: Date | null;
}

/** The policy in force, inside the caller's transaction. */
export async function readErpPurchasingPolicyInTx(db: PrismaTx, tenantId: string): Promise<ErpPurchasingPolicyView> {
    const row = await db.erpPurchasingPolicy.findFirst({ where: { tenantId }, select: policySelect });
    return row ?? { quantityToleranceBp: 0, priceToleranceBp: 0, amountToleranceMinor: 0, salesOrderSecondPerson: false, version: 0, updatedAt: null };
}

export async function getErpPurchasingPolicy(ctx: RequestContext): Promise<ErpPurchasingPolicyView> {
    await assertErpInventory(ctx, 'view', 'ErpPurchasingPolicy');
    return runInTenantContext(ctx, (db) => readErpPurchasingPolicyInTx(db, ctx.tenantId));
}

/**
 * Set the tolerances and who confirms a sales order. `expectedVersion` 0 says
 * none was written yet. The rule is kept as it is where it is left out, and
 * naming it takes a person: a key must not lift a second pair of eyes.
 */
export async function setErpPurchasingPolicy(
    ctx: RequestContext,
    input: { expectedVersion: number; quantityToleranceBp: number; priceToleranceBp: number; amountToleranceMinor: number; salesOrderSecondPerson?: boolean },
): Promise<ErpPurchasingPolicyView> {
    if (input.salesOrderSecondPerson === undefined) await assertErpInventory(ctx, 'manage', 'ErpPurchasingPolicy');
    else await assertErpInventoryPerson(ctx, 'manage', 'ErpPurchasingPolicy');
    const within = (value: number, max: number) => Number.isInteger(value) && value >= 0 && value <= max;
    if (!within(input.quantityToleranceBp, 10_000)) throw badRequest('A tolerance is 0 to 10000 basis points.', { reason: 'ERP_FIELD_INVALID', field: 'quantityToleranceBp' });
    if (!within(input.priceToleranceBp, 10_000)) throw badRequest('A tolerance is 0 to 10000 basis points.', { reason: 'ERP_FIELD_INVALID', field: 'priceToleranceBp' });
    if (!within(input.amountToleranceMinor, 2_000_000_000)) throw badRequest('An amount tolerance is 0 or more, in cents.', { reason: 'ERP_FIELD_INVALID', field: 'amountToleranceMinor' });
    const tolerances = {
        quantityToleranceBp: input.quantityToleranceBp, priceToleranceBp: input.priceToleranceBp, amountToleranceMinor: input.amountToleranceMinor,
    };
    return runInTenantContext(ctx, async (db) => {
        await lockErpStockMaster(db, ctx.tenantId);
        const before = await readErpPurchasingPolicyInTx(db, ctx.tenantId);
        if (before.version !== input.expectedVersion) throw erpStaleVersion('purchasing policy', before);
        const values = { ...tolerances, salesOrderSecondPerson: input.salesOrderSecondPerson ?? before.salesOrderSecondPerson };
        if (before.version === 0) {
            await db.erpPurchasingPolicy.create({ data: { tenantId: ctx.tenantId, ...values, updatedByUserId: ctx.userId ?? null } });
        } else {
            await db.erpPurchasingPolicy.updateMany({
                where: { tenantId: ctx.tenantId, version: input.expectedVersion },
                data: { ...values, version: { increment: 1 }, updatedByUserId: ctx.userId ?? null },
            });
        }
        const latest = await readErpPurchasingPolicyInTx(db, ctx.tenantId);
        await logEvent(db, ctx, {
            action: 'ERP_PURCHASING_POLICY_SET', entityType: 'ErpPurchasingPolicy', entityId: ctx.tenantId,
            detailsJson: {
                category: 'custom', event: 'erp_purchasing_policy_set',
                before: { quantityToleranceBp: before.quantityToleranceBp, priceToleranceBp: before.priceToleranceBp, amountToleranceMinor: before.amountToleranceMinor, salesOrderSecondPerson: before.salesOrderSecondPerson },
                after: values, version: latest.version,
            },
        });
        return latest;
    });
}
