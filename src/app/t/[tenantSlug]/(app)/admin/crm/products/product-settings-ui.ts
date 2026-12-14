/**
 * Pure helpers for CRM's product catalogue settings (Inflect Business
 * P06.3d): the wire shape the product routes answer, the list query the
 * search and the retired filter name, and the create and edit bodies as the
 * routes take them. No React, so each is unit-tested on its own.
 */

export interface ProductRow {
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
    /** The version every edit names; a stale one is refused with 409. */
    version: number;
    updatedAt: string;
}

/** A server view (dates as `Date`) as the routes answer it (dates as text). */
export function productRowOf(view: Omit<ProductRow, 'updatedAt'> & { updatedAt: Date | string }): ProductRow {
    return {
        id: view.id,
        productName: view.productName,
        unitLabel: view.unitLabel,
        unitPrice: view.unitPrice,
        currency: view.currency,
        taxRateBp: view.taxRateBp,
        taxRatePercent: view.taxRatePercent,
        active: view.active,
        version: view.version,
        updatedAt: typeof view.updatedAt === 'string' ? view.updatedAt : view.updatedAt.toISOString(),
    };
}

export interface ProductPage {
    products: ProductRow[];
    nextCursor: string | null;
}

/** One page of the catalogue: the API's ceiling, so a catalogue of up to a hundred reads at once. */
export const PRODUCT_PAGE_SIZE = 100;
/** The API caps a list query at this many characters. */
const QUERY_MAX = 200;
/** The retired filter's one option. */
export const PRODUCT_RETIRED_OPTION = 'include' as const;

/** The list query the search and the retired filter name, read the same way on the server and in the browser. */
export function productListQuery(raw: { retired?: string | null; q?: string | null }): { includeRetired?: true; q?: string } {
    const q = raw.q?.trim().slice(0, QUERY_MAX) || undefined;
    return { ...(raw.retired === PRODUCT_RETIRED_OPTION ? { includeRetired: true as const } : {}), ...(q ? { q } : {}) };
}

/** The API path of one page of the catalogue (the seller read, which a settings holder may use). */
export function productListPath(query: ReturnType<typeof productListQuery>, cursor?: string | null): string {
    const params = new URLSearchParams();
    if (query.includeRetired) params.set('includeRetired', 'true');
    if (query.q) params.set('q', query.q);
    params.set('limit', String(PRODUCT_PAGE_SIZE));
    if (cursor) params.set('cursor', cursor);
    return `/crm/products?${params.toString()}`;
}

/** The product form as the person types it: every number is text, as the API takes it. */
export interface ProductDraft {
    productName: string;
    unitLabel: string;
    unitPrice: string;
    currency: string;
    taxRatePercent: string;
    active: boolean;
}

/** A new product's form starts in euros at the workspace's default tax rate; an edit starts from the product. */
export function productDraftOf(product: ProductRow | null, defaultTaxRatePercent: string): ProductDraft {
    if (!product) {
        return { productName: '', unitLabel: '', unitPrice: '', currency: 'EUR', taxRatePercent: defaultTaxRatePercent, active: true };
    }
    return {
        productName: product.productName,
        unitLabel: product.unitLabel,
        unitPrice: product.unitPrice,
        currency: product.currency,
        taxRatePercent: product.taxRatePercent,
        active: product.active,
    };
}

export type ProductDraftMissing = 'name' | 'unit' | 'price' | 'currency' | 'tax' | 'nothing';

/** A typed number as the API reads it: a comma is a decimal point, spaces are dropped. */
function numberText(value: string): string {
    return value.replace(/\s+/g, '').replace(',', '.');
}

/**
 * The create body, or for an edit the fields that changed and the version
 * read. Names what is missing first, so nothing incomplete is sent; the
 * server checks every value again.
 */
export function productBody(
    draft: ProductDraft,
    product: ProductRow | null,
): { ok: true; body: Record<string, unknown> } | { ok: false; missing: ProductDraftMissing } {
    const fields = {
        productName: draft.productName.trim(),
        unitLabel: draft.unitLabel.trim(),
        unitPrice: numberText(draft.unitPrice),
        currency: draft.currency.trim().toUpperCase(),
        taxRatePercent: numberText(draft.taxRatePercent),
    };
    if (!fields.productName) return { ok: false, missing: 'name' };
    if (!fields.unitLabel) return { ok: false, missing: 'unit' };
    if (!fields.unitPrice) return { ok: false, missing: 'price' };
    if (!/^[A-Z]{3}$/.test(fields.currency)) return { ok: false, missing: 'currency' };
    if (!fields.taxRatePercent) return { ok: false, missing: 'tax' };
    if (!product) return { ok: true, body: fields };

    const changed: Record<string, unknown> = {};
    for (const key of Object.keys(fields) as Array<keyof typeof fields>) {
        if (fields[key] !== product[key]) changed[key] = fields[key];
    }
    if (draft.active !== product.active) changed.active = draft.active;
    if (Object.keys(changed).length === 0) return { ok: false, missing: 'nothing' };
    return { ok: true, body: { ...changed, expectedVersion: product.version } };
}

/**
 * A unit price in the reader's locale with its currency. A catalogue price
 * may carry more digits than the currency's own (`0.125`), so up to six are
 * shown, never rounded away.
 */
export function formatUnitPrice(amount: string, currency: string, locale: string): string {
    const text = /^-?\d+(\.\d+)?$/.test(amount) ? (amount as `${number}`) : ('0' as `${number}`);
    try {
        return new Intl.NumberFormat(locale, { style: 'currency', currency, maximumFractionDigits: 6 }).format(text);
    } catch {
        return `${amount} ${currency}`;
    }
}
