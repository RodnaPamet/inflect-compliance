/**
 * Which CRM product is which item in the stock system (Inflect Business
 * P10.2). A stock manager links a product to an item of the connection in
 * use; the item is asked of the provider first, outside any transaction, and
 * the link records the provider's unit for it and the product's unit then, so
 * an order line counts a delivery only in that pair of units (a movement in
 * another unit is refused, never converted).
 *
 * One link is EFFECTIVE per product and per item on a connection (partial
 * uniques). A link is written under the connection's link lock, naming the
 * effective link it replaces (409 `CRM_STOCK_LINK_CHANGED` with the current
 * one); an item another product holds is 409 `CRM_STOCK_ITEM_TAKEN`. Linking
 * again retires the link it replaces (REPLACED), unlinking retires it
 * (UNLINKED); nothing is deleted or rewritten (trigger
 * `crm_stock_item_link_guard`). A command id replays the first answer.
 * Nothing links by itself.
 */
import type { Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError, notFound } from '@/lib/errors/types';
import type { StockFailure, StockItem } from '@/lib/crm/stock/contract';
import { STOCK_ITEM_ID, STOCK_UNIT_CODE } from '@/lib/crm/stock/movements';
import { stockAdapterFor } from '@/lib/crm/stock/resolve';
import { assertCrmStockManager, isRecordId } from './policy';
import { CRM_COMMAND_KEY } from './deals';
import { sha256Of } from './invoice-intents';
import {
    assertStockConnectionInUse,
    readStockConnection,
    syntheticStockSourceFor,
    type StockConnectionRow,
} from './stock-connections';

export const CRM_STOCK_LINK_PAGE_MAX = 100;
export const CRM_STOCK_ITEM_SEARCH_MAX = 80;

const linkSelect = {
    id: true,
    connectionId: true,
    productId: true,
    externalItemId: true,
    providerUnitCode: true,
    unitLabel: true,
    state: true,
    linkedByUserId: true,
    linkedAt: true,
    retiredByUserId: true,
    retiredAt: true,
    retireReasonCode: true,
    retiredCommandId: true,
    commandFingerprint: true,
    product: { select: { productName: true } },
} as const;

type LinkRow = Prisma.CrmStockItemLinkGetPayload<{ select: typeof linkSelect }>;

export interface CrmStockLinkView {
    id: string;
    connectionId: string;
    productId: string;
    productName: string;
    externalItemId: string;
    providerUnitCode: string;
    unitLabel: string;
    state: 'EFFECTIVE' | 'RETIRED';
    linkedByUserId: string;
    linkedAt: Date;
    retiredAt: Date | null;
    retireReasonCode: 'REPLACED' | 'UNLINKED' | null;
}

function toLinkView(row: LinkRow): CrmStockLinkView {
    return {
        id: row.id,
        connectionId: row.connectionId,
        productId: row.productId,
        productName: row.product.productName,
        externalItemId: row.externalItemId,
        providerUnitCode: row.providerUnitCode,
        unitLabel: row.unitLabel,
        state: row.state,
        linkedByUserId: row.linkedByUserId,
        linkedAt: row.linkedAt,
        retiredAt: row.retiredAt,
        retireReasonCode: row.retireReasonCode === 'REPLACED' || row.retireReasonCode === 'UNLINKED' ? row.retireReasonCode : null,
    };
}

function providerUnanswered(failure: StockFailure): ConflictError {
    return new ConflictError('The stock system did not answer about that item.', { reason: 'CRM_STOCK_PROVIDER_UNANSWERED', code: failure });
}

/**
 * The effective links of a connection, a page at a time, newest first; or,
 * with `productId`, that product's effective link (none, or one), which a
 * change then names as the link it replaces.
 */
export async function listCrmStockLinks(
    ctx: RequestContext,
    connectionId: string,
    input: { cursor?: string | null; limit?: number | null; productId?: string | null } = {},
): Promise<{ links: CrmStockLinkView[]; nextCursor: string | null }> {
    await assertCrmStockManager(ctx, 'CrmStockConnection', connectionId);
    const limit = Math.max(1, Math.min(input.limit ?? 50, CRM_STOCK_LINK_PAGE_MAX));
    if (input.cursor && !isRecordId(input.cursor)) {
        throw badRequest('That is not a page cursor.', { reason: 'CRM_CURSOR_INVALID', field: 'cursor' });
    }
    if (input.productId && !isRecordId(input.productId)) {
        throw badRequest('That is not a product id.', { reason: 'CRM_PRODUCT_ID_INVALID', field: 'productId' });
    }
    return runInTenantContext(ctx, async (db) => {
        await readStockConnection(db, ctx, connectionId);
        const rows = await db.crmStockItemLink.findMany({
            where: { tenantId: ctx.tenantId, connectionId, state: 'EFFECTIVE', ...(input.productId ? { productId: input.productId } : {}) },
            orderBy: [{ linkedAt: 'desc' }, { id: 'desc' }],
            ...(input.cursor ? { cursor: { id: input.cursor }, skip: 1 } : {}),
            take: limit + 1,
            select: linkSelect,
        });
        const page = rows.slice(0, limit);
        return { links: page.map(toLinkView), nextCursor: rows.length > limit ? page[page.length - 1].id : null };
    });
}

export interface CrmStockProviderItem extends StockItem {
    /** The product linked to it on this connection now, if any. */
    linkedProduct: { linkId: string; productId: string; productName: string } | null;
}

/** The provider's items, a page at a time, each with the product linked to it. */
export async function listCrmStockProviderItems(
    ctx: RequestContext,
    connectionId: string,
    input: { search?: string | null; cursor?: string | null } = {},
): Promise<{ items: CrmStockProviderItem[]; nextCursor: string | null }> {
    await assertCrmStockManager(ctx, 'CrmStockConnection', connectionId);
    const search = input.search ? input.search.trim().slice(0, CRM_STOCK_ITEM_SEARCH_MAX) : null;
    const connection = await runInTenantContext(ctx, (db) => readStockConnection(db, ctx, connectionId));
    assertStockConnectionInUse(connection);
    const answer = await stockAdapterFor(ctx, connection, syntheticStockSourceFor(ctx, connectionId))
        .listItems({ search: search || null, cursor: input.cursor ?? null, take: 50 });
    if (!answer.ok) throw providerUnanswered(answer.failure);
    const ids = answer.value.items.map((i) => i.externalItemId);
    const links = await runInTenantContext(ctx, (db) =>
        db.crmStockItemLink.findMany({
            where: { tenantId: ctx.tenantId, connectionId, state: 'EFFECTIVE', externalItemId: { in: ids } },
            take: ids.length,
            select: linkSelect,
        }));
    const byItem = new Map(links.map((l) => [l.externalItemId, l]));
    return {
        items: answer.value.items.map((item) => {
            const link = byItem.get(item.externalItemId);
            return { ...item, linkedProduct: link ? { linkId: link.id, productId: link.productId, productName: link.product.productName } : null };
        }),
        nextCursor: answer.value.nextCursor,
    };
}

export interface SetCrmStockLinkInput {
    productId: string;
    /** The provider's item id, or null to remove the product's link. */
    externalItemId: string | null;
    /** The effective link this replaces or removes, or null when there is none. */
    expectedLinkId: string | null;
    commandId: string;
}

export type CrmStockLinkOutcome = 'LINKED' | 'UNLINKED' | 'UNCHANGED';

export interface CrmStockLinkResult {
    outcome: CrmStockLinkOutcome;
    link: CrmStockLinkView | null;
    retired: CrmStockLinkView | null;
    replayed: boolean;
}

const COMMAND_REUSED = () => new ConflictError('That command id was used for another change.', { reason: 'CRM_STOCK_COMMAND_REUSED' });

async function lockConnectionLinks(db: PrismaTx, ctx: RequestContext, connectionId: string): Promise<void> {
    await db.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', `crm-stock-link:${ctx.tenantId}:${connectionId}`);
}

async function readLink(db: PrismaTx, ctx: RequestContext, linkId: string): Promise<LinkRow> {
    const row = await db.crmStockItemLink.findFirst({ where: { tenantId: ctx.tenantId, id: linkId }, select: linkSelect });
    if (!row) throw notFound('Link not found.', { reason: 'CRM_STOCK_LINK_NOT_FOUND' });
    return row;
}

/**
 * A stock manager links a product to an item, replaces its link, or removes
 * it (`externalItemId: null`). The provider is asked first; the link is then
 * written against the effective link named.
 */
export async function setCrmStockLink(ctx: RequestContext, connectionId: string, input: SetCrmStockLinkInput): Promise<CrmStockLinkResult> {
    await assertCrmStockManager(ctx, 'CrmStockConnection', connectionId);
    if (typeof input.commandId !== 'string' || !CRM_COMMAND_KEY.test(input.commandId)) {
        throw badRequest('A command key is 8 to 200 letters, digits or . _ : -', { reason: 'CRM_COMMAND_ID_INVALID', field: 'commandId' });
    }
    const commandId = input.commandId;
    if (!isRecordId(input.productId)) throw notFound('Product not found.', { reason: 'CRM_PRODUCT_NOT_FOUND' });
    const productId = input.productId;
    const externalItemId = input.externalItemId;
    if (externalItemId !== null && !STOCK_ITEM_ID.test(externalItemId)) {
        throw badRequest('That is not an item id.', { reason: 'CRM_STOCK_ITEM_ID_INVALID', field: 'externalItemId' });
    }
    const expectedLinkId = input.expectedLinkId;
    if (expectedLinkId !== null && !isRecordId(expectedLinkId)) {
        throw badRequest('That is not a link id.', { reason: 'CRM_STOCK_LINK_ID_INVALID', field: 'expectedLinkId' });
    }
    const fingerprint = sha256Of({ scope: 'stock-link', userId: ctx.userId ?? null, connectionId, productId, externalItemId, expectedLinkId });

    const replay = async (db: PrismaTx): Promise<CrmStockLinkResult | null> => {
        const linked = await db.crmStockItemLink.findFirst({ where: { tenantId: ctx.tenantId, commandId }, select: linkSelect });
        if (linked) {
            if (linked.commandFingerprint !== fingerprint || linked.linkedByUserId !== ctx.userId) throw COMMAND_REUSED();
            const retiredRow = expectedLinkId ? await readLink(db, ctx, expectedLinkId) : null;
            return {
                outcome: 'LINKED',
                link: toLinkView(linked),
                retired: retiredRow && retiredRow.retiredCommandId === commandId ? toLinkView(retiredRow) : null,
                replayed: true,
            };
        }
        const unlinked = await db.crmStockItemLink.findFirst({
            where: { tenantId: ctx.tenantId, retiredCommandId: commandId, retireReasonCode: 'UNLINKED' },
            select: linkSelect,
        });
        if (unlinked) {
            if (externalItemId !== null || unlinked.id !== expectedLinkId || unlinked.connectionId !== connectionId
                || unlinked.retiredByUserId !== ctx.userId) {
                throw COMMAND_REUSED();
            }
            return { outcome: 'UNLINKED', link: null, retired: toLinkView(unlinked), replayed: true };
        }
        return null;
    };

    const before = await runInTenantContext(ctx, async (db) => {
        const row = await readStockConnection(db, ctx, connectionId);
        const earlier = await replay(db);
        if (earlier) return { row, earlier };
        assertStockConnectionInUse(row);
        const product = await db.crmProduct.findFirst({ where: { tenantId: ctx.tenantId, id: productId }, select: { id: true } });
        if (!product) throw notFound('Product not found.', { reason: 'CRM_PRODUCT_NOT_FOUND' });
        return { row, earlier: null };
    });
    if (before.earlier) return before.earlier;
    const item = externalItemId === null ? null : await checkItem(ctx, before.row, externalItemId);

    return runInTenantContext(ctx, async (db): Promise<CrmStockLinkResult> => {
        await lockConnectionLinks(db, ctx, connectionId);
        const raced = await replay(db);
        if (raced) return raced;
        assertStockConnectionInUse(await readStockConnection(db, ctx, connectionId));
        const current = await db.crmStockItemLink.findFirst({
            where: { tenantId: ctx.tenantId, connectionId, productId, state: 'EFFECTIVE' },
            select: linkSelect,
        });
        if ((current?.id ?? null) !== expectedLinkId) {
            throw new ConflictError('The link was changed meanwhile. Reload it and try again.', {
                reason: 'CRM_STOCK_LINK_CHANGED',
                current: current ? toLinkView(current) : null,
            });
        }
        const now = new Date();
        const retire = async (link: LinkRow, reason: 'REPLACED' | 'UNLINKED') => {
            const moved = await db.crmStockItemLink.updateMany({
                where: { tenantId: ctx.tenantId, id: link.id, state: 'EFFECTIVE' },
                data: { state: 'RETIRED', retiredByUserId: ctx.userId as string, retiredAt: now, retireReasonCode: reason, retiredCommandId: commandId },
            });
            if (moved.count !== 1) throw new ConflictError('The link was changed meanwhile.', { reason: 'CRM_STOCK_LINK_CHANGED' });
        };
        if (item === null) {
            if (!current) return { outcome: 'UNCHANGED', link: null, retired: null, replayed: false };
            await retire(current, 'UNLINKED');
            await logEvent(db, ctx, {
                action: 'CRM_STOCK_LINK_REMOVED',
                entityType: 'CrmStockItemLink',
                entityId: current.id,
                details: 'Stock item link removed',
                detailsJson: { category: 'custom', event: 'crm_stock_link_removed', connectionId },
            });
            return { outcome: 'UNLINKED', link: null, retired: toLinkView(await readLink(db, ctx, current.id)), replayed: false };
        }
        const product = await db.crmProduct.findFirst({ where: { tenantId: ctx.tenantId, id: productId }, select: { unitLabel: true } });
        if (!product) throw notFound('Product not found.', { reason: 'CRM_PRODUCT_NOT_FOUND' });
        if (current && current.externalItemId === item.externalItemId && current.providerUnitCode === item.unitCode
            && current.unitLabel === product.unitLabel) {
            return { outcome: 'UNCHANGED', link: toLinkView(current), retired: null, replayed: false };
        }
        const holder = await db.crmStockItemLink.findFirst({
            where: { tenantId: ctx.tenantId, connectionId, externalItemId: item.externalItemId, state: 'EFFECTIVE', productId: { not: productId } },
            select: { id: true },
        });
        if (holder) {
            throw new ConflictError('Another product is linked to that item.', { reason: 'CRM_STOCK_ITEM_TAKEN', heldByLinkId: holder.id });
        }
        if (current) await retire(current, 'REPLACED');
        const created = await db.crmStockItemLink.create({
            data: {
                tenantId: ctx.tenantId,
                connectionId,
                productId,
                externalItemId: item.externalItemId,
                providerUnitCode: item.unitCode,
                unitLabel: product.unitLabel,
                linkedByUserId: ctx.userId as string,
                linkedAt: now,
                commandId,
                commandFingerprint: fingerprint,
            },
            select: linkSelect,
        });
        await logEvent(db, ctx, {
            action: 'CRM_STOCK_LINK_SET',
            entityType: 'CrmStockItemLink',
            entityId: created.id,
            details: current ? 'Stock item link replaced' : 'Stock item link added',
            detailsJson: { category: 'custom', event: 'crm_stock_link_set', connectionId, replaced: current !== null },
        });
        return {
            outcome: 'LINKED',
            link: toLinkView(created),
            retired: current ? toLinkView(await readLink(db, ctx, current.id)) : null,
            replayed: false,
        };
    });
}

/** The item as the provider answers it, or a refusal. */
async function checkItem(ctx: RequestContext, connection: StockConnectionRow, externalItemId: string): Promise<StockItem> {
    const answer = await stockAdapterFor(ctx, connection, syntheticStockSourceFor(ctx, connection.id)).readItem(externalItemId);
    if (answer.ok) {
        // An item answered under another id, or in a unit CRM cannot record, is not read as this one.
        if (answer.value.externalItemId !== externalItemId || !STOCK_UNIT_CODE.test(answer.value.unitCode)) {
            throw providerUnanswered('UNEXPECTED_SHAPE');
        }
        return answer.value;
    }
    if (answer.failure === 'NOT_FOUND') {
        throw new ConflictError('The stock system has no item with that id.', { reason: 'CRM_STOCK_ITEM_UNKNOWN' });
    }
    throw providerUnanswered(answer.failure);
}
