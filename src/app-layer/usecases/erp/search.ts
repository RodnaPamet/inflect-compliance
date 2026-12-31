/**
 * ERP's records as the command palette asks for them (#6957): items, sales
 * orders, purchase orders, ledger accounts and fixed assets, each with a page
 * to open.
 *
 * Two desks read ERP. The stockroom's key (`erp_inventory.view`) finds items
 * and orders, the books' key (`erp_accounting.view`) finds accounts and
 * assets, and a person who holds one gets its groups alone. Employees, pay,
 * the bank and payments are never searched. No price, amount or quantity is
 * read here, so somebody who may not see a price learns none.
 *
 * A customer or a supplier has no page in ERP, so its name finds its orders,
 * which the order lists name to the same readers.
 *
 * What is typed whole (a number, a code, a barcode) comes before what only
 * holds the text. Each group reads one past its limit, and a cut is said.
 */
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { forbidden } from '@/lib/errors/types';
import { assetNumberText } from '@/lib/erp/assets/register-ui';
import { parseBarcode } from '@/lib/erp/barcode';
import { erpNameKey } from '@/lib/erp/normalize';
import { purchaseOrderLabel } from '@/lib/erp/purchasing';
import { salesOrderLabel } from '@/lib/erp/sales-orders';
import type { ModuleSearchAnswer, ModuleSearchHit } from '@/lib/search/module-search';
import { erpGate, holdsErpInventoryKey, holdsErpKey, recordErpDenial } from './policy';

export const ERP_QUICK_SEARCH_PER_TYPE = 5;
/** As the palette: one letter finds nothing. */
const QUERY_MIN = 2;
const QUERY_MAX = 200;
const TAKE = ERP_QUICK_SEARCH_PER_TYPE + 1;

/** One group's hits, and whether more records match than it holds. */
interface Found {
    hits: ModuleSearchHit[];
    cut: boolean;
}

/** The first rows of `lists` in order, each record once, up to the limit. */
function firstOf<T extends { id: string }>(...lists: ReadonlyArray<readonly T[]>): { rows: T[]; cut: boolean } {
    const byId = new Map<string, T>();
    for (const row of lists.flat()) if (!byId.has(row.id)) byId.set(row.id, row);
    const rows = [...byId.values()];
    return { rows: rows.slice(0, ERP_QUICK_SEARCH_PER_TYPE), cut: rows.length > ERP_QUICK_SEARCH_PER_TYPE };
}

/** The number in `ES-0012`, `es12` or `12`; null when the text is not one. */
function numberOf(query: string, prefix: string): number | null {
    const found = new RegExp(`^(?:${prefix}[- ]?)?(\\d{1,9})$`, 'i').exec(query);
    const value = found ? Number(found[1]) : 0;
    return value > 0 ? value : null;
}

/** Prisma sends a text to LIKE as it is: `_` and `%` would match anything, and stock codes carry `_`. */
const literal = (text: string): string => text.replace(/[\\%_]/g, '\\$&');

const hit = (type: string, id: string, title: string, subtitle: string | null, href: string, matchedIn: string): ModuleSearchHit =>
    ({ type, id, title, subtitle, href, matchedIn, snippet: null });

async function findItems(db: PrismaTx, ctx: RequestContext, query: string, base: string): Promise<Found> {
    const select = { id: true, sku: true, itemLabel: true } as const;
    const own = { tenantId: ctx.tenantId, itemKind: 'GOODS' as const };
    const code = parseBarcode(query);
    const exact = await db.erpItem.findMany({
        where: {
            ...own,
            OR: [
                { sku: { equals: literal(query), mode: 'insensitive' } },
                ...(code.ok ? [{ barcodes: { some: { barcode: code.barcode, active: true } } }] : []),
            ],
        },
        orderBy: [{ sku: 'asc' }, { id: 'asc' }], take: TAKE, select,
    });
    const rest = await db.erpItem.findMany({
        where: { ...own, OR: [{ itemLabelKey: { contains: literal(erpNameKey(query)) } }, { sku: { contains: literal(query), mode: 'insensitive' } }] },
        orderBy: [{ sku: 'asc' }, { id: 'asc' }], take: TAKE, select,
    });
    const { rows, cut } = firstOf(exact, rest);
    return { hits: rows.map((r) => hit('item', r.id, r.itemLabel, r.sku, `${base}/inventory?open=${encodeURIComponent(r.id)}`, 'NAME')), cut };
}

interface OrderRow {
    id: string;
    orderNumber: number;
    party: string | null;
}

/**
 * Orders by their number, the buyer's own reference (whole), or the other
 * side's name. The name is joined, not read first: the newest orders of every
 * matching customer, however many customers match.
 */
async function findSalesOrders(db: PrismaTx, ctx: RequestContext, query: string, base: string): Promise<Found> {
    const read = (where: string, value: unknown) => db.$queryRawUnsafe<OrderRow[]>(
        `SELECT o."id", o."orderNumber", c."legalName" AS "party"
           FROM "ErpSalesOrder" o LEFT JOIN "ErpCustomer" c ON c."tenantId" = o."tenantId" AND c."id" = o."customerId"
          WHERE o."tenantId" = $1 AND ${where} ORDER BY o."orderNumber" DESC LIMIT ${TAKE}`,
        ctx.tenantId, value,
    );
    const number = numberOf(query, 'ES');
    const { rows, cut } = firstOf(
        number === null ? [] : await read('o."orderNumber" = $2::int', number),
        await read('o."customerOrderRef" = ANY($2::text[])', [query, query.toUpperCase()]),
        await read('position($2 IN c."legalNameKey") > 0', erpNameKey(query)),
    );
    return { hits: rows.map((r) => hit('salesOrder', r.id, salesOrderLabel(r.orderNumber), r.party, `${base}/sales-orders?order=${encodeURIComponent(r.id)}`, 'NAME')), cut };
}

async function findPurchaseOrders(db: PrismaTx, ctx: RequestContext, query: string, base: string): Promise<Found> {
    const read = (where: string, value: unknown) => db.$queryRawUnsafe<OrderRow[]>(
        `SELECT o."id", o."orderNumber", s."legalName" AS "party"
           FROM "ErpPurchaseOrder" o LEFT JOIN "ErpSupplier" s ON s."tenantId" = o."tenantId" AND s."id" = o."supplierId"
          WHERE o."tenantId" = $1 AND ${where} ORDER BY o."orderNumber" DESC LIMIT ${TAKE}`,
        ctx.tenantId, value,
    );
    const number = numberOf(query, 'PO');
    const { rows, cut } = firstOf(
        number === null ? [] : await read('o."orderNumber" = $2::int', number),
        await read('position($2 IN s."legalNameKey") > 0', erpNameKey(query)),
    );
    return { hits: rows.map((r) => hit('purchaseOrder', r.id, purchaseOrderLabel(r.orderNumber), r.party, `${base}/purchasing?order=${encodeURIComponent(r.id)}`, 'NAME')), cut };
}

async function findAccounts(db: PrismaTx, ctx: RequestContext, query: string, base: string): Promise<Found> {
    const select = { id: true, code: true, label: true, book: { select: { code: true } } } as const;
    const orderBy = [{ code: 'asc' as const }, { id: 'asc' as const }];
    const { rows, cut } = firstOf(
        await db.erpAccount.findMany({ where: { tenantId: ctx.tenantId, code: { startsWith: literal(query) } }, orderBy, take: TAKE, select }),
        await db.erpAccount.findMany({ where: { tenantId: ctx.tenantId, label: { contains: literal(query), mode: 'insensitive' } }, orderBy, take: TAKE, select }),
    );
    return { hits: rows.map((r) => hit('account', r.id, `${r.code} ${r.label}`, r.book.code, `${base}/ledger/accounts/${encodeURIComponent(r.id)}`, 'NAME')), cut };
}

async function findAssets(db: PrismaTx, ctx: RequestContext, query: string, base: string): Promise<Found> {
    const select = { id: true, bookId: true, assetNumber: true, label: true } as const;
    const orderBy = [{ assetNumber: 'desc' as const }, { id: 'desc' as const }];
    // `A-12` on screen, `FA-0012` in the SAF-T file.
    const number = numberOf(query, 'F?A');
    const { rows, cut } = firstOf(
        number === null ? [] : await db.fixedAsset.findMany({ where: { tenantId: ctx.tenantId, assetNumber: number }, orderBy, take: TAKE, select }),
        await db.fixedAsset.findMany({ where: { tenantId: ctx.tenantId, label: { contains: literal(query), mode: 'insensitive' } }, orderBy, take: TAKE, select }),
    );
    const bookIds = [...new Set(rows.map((r) => r.bookId))];
    const books = new Map((await db.erpBook.findMany({ where: { tenantId: ctx.tenantId, id: { in: bookIds } }, take: bookIds.length + 1, select: { id: true, code: true } })).map((b) => [b.id, b.code]));
    return {
        hits: rows.map((r) => hit(
            'asset', r.id, `${assetNumberText(r.assetNumber)} ${r.label}`, books.get(r.bookId) ?? null,
            `${base}/assets/${encodeURIComponent(r.id)}?book=${encodeURIComponent(r.bookId)}`, 'NAME',
        )),
        cut,
    };
}

/** The records of the desks the caller may read, for the command palette. */
export async function quickSearchErp(ctx: RequestContext, rawQuery: string): Promise<ModuleSearchAnswer> {
    await erpGate(ctx);
    const stockroom = holdsErpInventoryKey(ctx, 'view');
    const books = holdsErpKey(ctx, 'view');
    if (!stockroom && !books) {
        await recordErpDenial(ctx, 'ErpRecord', '-', 'ERP_VIEW_REQUIRED');
        throw forbidden('You do not have permission to do this in ERP.', { reason: 'ERP_VIEW_REQUIRED' });
    }
    // Postgres refuses a NUL in text; a pasted one is no part of a name.
    const query = rawQuery.replaceAll('\u0000', '').trim().slice(0, QUERY_MAX);
    if (query.length < QUERY_MIN || !erpNameKey(query)) return { hits: [], meta: {} };
    const base = `/t/${encodeURIComponent(ctx.tenantSlug ?? '')}/erp`;
    const desks = [...(stockroom ? [findItems, findSalesOrders, findPurchaseOrders] : []), ...(books ? [findAccounts, findAssets] : [])];
    const found = await runInTenantContext(ctx, async (db) => {
        const groups: Found[] = [];
        for (const find of desks) groups.push(await find(db, ctx, query, base));
        return groups;
    });
    return { hits: found.flatMap((g) => g.hits), meta: found.some((g) => g.cut) ? { cut: true } : {} };
}
