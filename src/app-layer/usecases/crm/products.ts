/**
 * CRM's product catalogue (Inflect Business P06.1): the items a quote line
 * may start from. Every CRM user reads it; a sales manager (`crm.team_manage`)
 * adds, edits and retires entries. A product is never deleted, because the
 * lines that started from it name it, and a line copies what it offers, so an
 * edit never moves a revision already written.
 *
 * A PRICE IS A PERSON'S TO SET (owner decision, 2026-12-23). A quote's discount
 * is measured against its product's price, and a quote within the workspace's
 * limits needs no approval, so the price decides what somebody approves just as
 * the limits do (`CRM_QUOTE_LIMITS_NEED_A_PERSON`, `quote-settings.ts`). An API
 * key adds no product and changes neither its price nor the currency the price
 * is in; it keeps the other fields.
 */
import type { Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, forbidden, notFound } from '@/lib/errors/types';
import { nameKey } from '@/lib/crm/normalize';
import { normaliseCurrency } from '@/lib/crm/money';
import { formatBpAsPercent } from '@/lib/crm/quote-pricing';
import { assertCrm, isRecordId, recordDenial } from './policy';
import { pageSize, staleVersion } from './records';
import { percentField, priceField, requiredQuoteText } from './quote-values';
import { escapeLike } from '@/lib/db/like-text';

export const CRM_PRODUCT_NAME_MAX = 200;
export const CRM_UNIT_LABEL_MAX = 20;

const productSelect = {
    id: true,
    productName: true,
    unitLabel: true,
    unitPrice: true,
    currency: true,
    taxRateBp: true,
    active: true,
    version: true,
    createdAt: true,
    updatedAt: true,
} as const;

type ProductRow = Prisma.CrmProductGetPayload<{ select: typeof productSelect }>;

export interface CrmProductView {
    id: string;
    productName: string;
    unitLabel: string;
    /** Decimal text in major units, as entered. */
    unitPrice: string;
    currency: string;
    taxRateBp: number;
    /** The same rate as percentage text (`"20"`). */
    taxRatePercent: string;
    active: boolean;
    version: number;
    createdAt: Date;
    updatedAt: Date;
}

function toView(row: ProductRow): CrmProductView {
    return { ...row, taxRatePercent: formatBpAsPercent(row.taxRateBp) };
}

function currencyField(value: string | null | undefined): string {
    const currency = normaliseCurrency(value ?? 'EUR');
    if (!currency) throw badRequest('That is not a currency code.', { reason: 'CRM_CURRENCY_INVALID' });
    return currency;
}

/** Refuses a key, or a context naming nobody, that would set a product's price. */
async function assertPersonSetsPrice(ctx: RequestContext, entityId: string): Promise<void> {
    if (!ctx.apiKeyId && ctx.userId) return;
    await recordDenial(ctx, 'CrmProduct', entityId, 'CRM_PRODUCT_PRICE_NEEDS_A_PERSON');
    throw forbidden('Product prices are set by a person, not a key.', { reason: 'CRM_PRODUCT_PRICE_NEEDS_A_PERSON' });
}

export interface CrmProductListInput {
    q?: string;
    /** Absent or false: active products only. */
    includeRetired?: boolean;
    currency?: string;
    limit?: number;
    cursor?: string;
}

/** The catalogue, by name. Active entries only unless asked. */
export async function listCrmProducts(
    ctx: RequestContext,
    input: CrmProductListInput = {},
): Promise<{ products: CrmProductView[]; nextCursor: string | null }> {
    await assertCrm(ctx, 'view', 'CrmProduct');
    const take = pageSize(input.limit);
    const q = nameKey(input.q ?? '');
    const currency = input.currency ? normaliseCurrency(input.currency) : null;
    return runInTenantContext(ctx, async (db) => {
        const rows = await db.crmProduct.findMany({
            where: {
                tenantId: ctx.tenantId,
                ...(input.includeRetired ? {} : { active: true }),
                ...(q ? { productNameKey: { contains: escapeLike(q) } } : {}),
                ...(currency ? { currency } : {}),
            },
            orderBy: [{ productNameKey: 'asc' }, { id: 'asc' }],
            take: take + 1,
            ...(input.cursor && isRecordId(input.cursor) ? { cursor: { id: input.cursor }, skip: 1 } : {}),
            select: productSelect,
        });
        const more = rows.length > take;
        const page = more ? rows.slice(0, take) : rows;
        return { products: page.map(toView), nextCursor: more ? page[page.length - 1].id : null };
    });
}

async function readProduct(db: PrismaTx, ctx: RequestContext, productId: string): Promise<ProductRow> {
    if (!isRecordId(productId)) throw notFound('Product not found.', { reason: 'CRM_PRODUCT_NOT_FOUND' });
    const row = await db.crmProduct.findFirst({ where: { id: productId, tenantId: ctx.tenantId }, select: productSelect });
    if (!row) throw notFound('Product not found.', { reason: 'CRM_PRODUCT_NOT_FOUND' });
    return row;
}

export interface CreateCrmProductInput {
    productName: string;
    unitLabel: string;
    /** Decimal text in major units. */
    unitPrice: string;
    currency?: string | null;
    /** Percentage text (`"20"`). */
    taxRatePercent: string;
}

/** A sales manager adds a catalogue entry. */
export async function createCrmProduct(ctx: RequestContext, input: CreateCrmProductInput): Promise<CrmProductView> {
    await assertCrm(ctx, 'team_manage', 'CrmProduct');
    await assertPersonSetsPrice(ctx, ctx.tenantId);
    const productName = requiredQuoteText(input.productName, CRM_PRODUCT_NAME_MAX, 'productName');
    const unitLabel = requiredQuoteText(input.unitLabel, CRM_UNIT_LABEL_MAX, 'unitLabel');
    const unitPrice = priceField(input.unitPrice, 'unitPrice');
    const currency = currencyField(input.currency);
    const taxRateBp = percentField(input.taxRatePercent, 'taxRatePercent');
    return runInTenantContext(ctx, async (db) => {
        const row = await db.crmProduct.create({
            data: {
                tenantId: ctx.tenantId,
                productName,
                productNameKey: nameKey(productName),
                unitLabel,
                unitPrice,
                currency,
                taxRateBp,
                createdByUserId: ctx.userId ?? null,
            },
            select: productSelect,
        });
        await logEvent(db, ctx, {
            action: 'CRM_PRODUCT_CREATED',
            entityType: 'CrmProduct',
            entityId: row.id,
            details: 'Product added to the catalogue',
            detailsJson: { category: 'custom', event: 'crm_product_created', currency, taxRateBp },
        });
        return toView(row);
    });
}

export interface UpdateCrmProductInput {
    expectedVersion: number;
    productName?: string;
    unitLabel?: string;
    unitPrice?: string;
    currency?: string;
    taxRatePercent?: string;
    /** false retires the product: it leaves the picker, and lines already written keep it. */
    active?: boolean;
}

/** A sales manager edits or retires a catalogue entry. Revisions already written never move. */
export async function updateCrmProduct(
    ctx: RequestContext,
    productId: string,
    input: UpdateCrmProductInput,
): Promise<CrmProductView> {
    await assertCrm(ctx, 'team_manage', 'CrmProduct', productId);
    if (input.unitPrice !== undefined || input.currency !== undefined) await assertPersonSetsPrice(ctx, productId);
    const data: Prisma.CrmProductUpdateManyMutationInput = {};
    if (input.productName !== undefined) {
        const productName = requiredQuoteText(input.productName, CRM_PRODUCT_NAME_MAX, 'productName');
        data.productName = productName;
        data.productNameKey = nameKey(productName);
    }
    if (input.unitLabel !== undefined) data.unitLabel = requiredQuoteText(input.unitLabel, CRM_UNIT_LABEL_MAX, 'unitLabel');
    if (input.unitPrice !== undefined) data.unitPrice = priceField(input.unitPrice, 'unitPrice');
    if (input.currency !== undefined) data.currency = currencyField(input.currency);
    if (input.taxRatePercent !== undefined) data.taxRateBp = percentField(input.taxRatePercent, 'taxRatePercent');
    if (input.active !== undefined) data.active = input.active;
    return runInTenantContext(ctx, async (db) => {
        const before = await readProduct(db, ctx, productId);
        const moved = await db.crmProduct.updateMany({
            where: { id: productId, tenantId: ctx.tenantId, version: input.expectedVersion },
            data: { ...data, version: { increment: 1 } },
        });
        if (moved.count === 0) throw staleVersion('CrmProduct', before.version);
        const after = await readProduct(db, ctx, productId);
        await logEvent(db, ctx, {
            action: 'CRM_PRODUCT_UPDATED',
            entityType: 'CrmProduct',
            entityId: productId,
            details: after.active ? 'Product updated' : 'Product retired',
            detailsJson: {
                category: 'custom',
                event: 'crm_product_updated',
                changedFields: Object.keys(data),
                active: after.active,
            },
        });
        return toView(after);
    });
}
