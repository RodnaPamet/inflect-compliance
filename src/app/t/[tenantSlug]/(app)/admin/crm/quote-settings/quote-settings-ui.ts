/**
 * Pure helpers for CRM's quote settings (Inflect Business P06.3d): the wire
 * shape the settings read answers, the form as a sales manager types it, and
 * the body the settings route takes. No React, so each is unit-tested on its
 * own.
 */

export const SELLER_FIELDS = ['legalName', 'address', 'companyNumber', 'vatNumber', 'contactEmail', 'contactPhone'] as const;
export type SellerField = (typeof SELLER_FIELDS)[number];

/** The longest seller values the server takes (`CRM_SELLER_LIMITS` in `usecases/crm/quote-settings.ts`). */
export const SELLER_FIELD_MAX: Readonly<Record<SellerField, number>> = {
    legalName: 200,
    address: 500,
    companyNumber: 40,
    vatNumber: 40,
    contactEmail: 200,
    contactPhone: 60,
};

/** How long an offer may stand, as the server checks it. */
export const VALIDITY_DAYS_MIN = 1;
export const VALIDITY_DAYS_MAX = 365;

export interface QuoteSettings {
    seller: { legalName: string } & Record<Exclude<SellerField, 'legalName'>, string | null>;
    /** Whether a quote can be written: the seller has a legal name. */
    sellerComplete: boolean;
    defaultValidityDays: number;
    defaultTaxRatePercent: string;
    approvalDiscountPercent: string;
    approvalForCustomLines: boolean;
    /** The version every save names; a stale one is refused with 409. */
    version: number;
    updatedAt: string;
}

/** A server view (dates as `Date`) as the route answers it (dates as text). */
export function quoteSettingsOf(view: Omit<QuoteSettings, 'updatedAt'> & { updatedAt: Date | string }): QuoteSettings {
    return {
        seller: { ...view.seller },
        sellerComplete: view.sellerComplete,
        defaultValidityDays: view.defaultValidityDays,
        defaultTaxRatePercent: view.defaultTaxRatePercent,
        approvalDiscountPercent: view.approvalDiscountPercent,
        approvalForCustomLines: view.approvalForCustomLines,
        version: view.version,
        updatedAt: typeof view.updatedAt === 'string' ? view.updatedAt : view.updatedAt.toISOString(),
    };
}

/** The form as the person types it: every value is text, as it is typed. */
export interface QuoteSettingsDraft {
    seller: Record<SellerField, string>;
    defaultValidityDays: string;
    defaultTaxRatePercent: string;
    approvalDiscountPercent: string;
    approvalForCustomLines: boolean;
}

export function quoteSettingsDraftOf(settings: QuoteSettings): QuoteSettingsDraft {
    const seller = Object.fromEntries(SELLER_FIELDS.map((field) => [field, settings.seller[field] ?? ''])) as Record<SellerField, string>;
    return {
        seller,
        defaultValidityDays: String(settings.defaultValidityDays),
        defaultTaxRatePercent: settings.defaultTaxRatePercent,
        approvalDiscountPercent: settings.approvalDiscountPercent,
        approvalForCustomLines: settings.approvalForCustomLines,
    };
}

export type QuoteSettingsMissing = 'legalName' | 'validity' | 'tax' | 'discount' | 'nothing';

/** A typed number as the API reads it: a comma is a decimal point, spaces are dropped. */
function numberText(value: string): string {
    return value.replace(/\s+/g, '').replace(',', '.');
}

/**
 * The settings body: the fields that changed and the version read. A cleared
 * optional seller field is sent as null; the legal name cannot be cleared,
 * because no quote can be written without it. Names what is missing first,
 * so nothing incomplete is sent; the server checks every value again.
 */
export function quoteSettingsBody(
    draft: QuoteSettingsDraft,
    settings: QuoteSettings,
): { ok: true; body: Record<string, unknown> } | { ok: false; missing: QuoteSettingsMissing } {
    const legalName = draft.seller.legalName.trim();
    if (!legalName) return { ok: false, missing: 'legalName' };
    const validityText = draft.defaultValidityDays.trim();
    const validity = /^\d{1,3}$/.test(validityText) ? Number(validityText) : NaN;
    if (!(validity >= VALIDITY_DAYS_MIN && validity <= VALIDITY_DAYS_MAX)) return { ok: false, missing: 'validity' };
    const tax = numberText(draft.defaultTaxRatePercent);
    if (!tax) return { ok: false, missing: 'tax' };
    const discount = numberText(draft.approvalDiscountPercent);
    if (!discount) return { ok: false, missing: 'discount' };

    const body: Record<string, unknown> = {};
    const seller: Record<string, string | null> = {};
    for (const field of SELLER_FIELDS) {
        const typed = draft.seller[field].trim();
        const value = field === 'legalName' ? typed : typed || null;
        if (value !== settings.seller[field]) seller[field] = value;
    }
    if (Object.keys(seller).length > 0) body.seller = seller;
    if (validity !== settings.defaultValidityDays) body.defaultValidityDays = validity;
    if (tax !== settings.defaultTaxRatePercent) body.defaultTaxRatePercent = tax;
    if (discount !== settings.approvalDiscountPercent) body.approvalDiscountPercent = discount;
    if (draft.approvalForCustomLines !== settings.approvalForCustomLines) body.approvalForCustomLines = draft.approvalForCustomLines;
    if (Object.keys(body).length === 0) return { ok: false, missing: 'nothing' };
    return { ok: true, body: { ...body, expectedVersion: settings.version } };
}
