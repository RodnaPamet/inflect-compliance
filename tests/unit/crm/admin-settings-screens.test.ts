/**
 * CRM's product catalogue and quote settings pages (Inflect Business
 * P06.3d): what the screens send is what the routes take. Each body the
 * helpers build is parsed by the route's own strict schema, so a field the
 * route does not know, or a value it would refuse, fails here first.
 */
import {
    CrmProductCreateBody,
    CrmProductListQuery,
    CrmProductUpdateBody,
    CrmQuoteSettingsBody,
} from '@/app-layer/schemas/crm/quote.schemas';
import { CRM_PRODUCT_NAME_MAX, CRM_UNIT_LABEL_MAX } from '@/app-layer/usecases/crm/products';
import { CRM_SELLER_LIMITS } from '@/app-layer/usecases/crm/quote-settings';
import {
    formatUnitPrice,
    productBody,
    productDraftOf,
    productListPath,
    productListQuery,
    productRowOf,
    type ProductRow,
} from '@/app/t/[tenantSlug]/(app)/admin/crm/products/product-settings-ui';
import {
    SELLER_FIELD_MAX,
    VALIDITY_DAYS_MAX,
    VALIDITY_DAYS_MIN,
    quoteSettingsBody,
    quoteSettingsDraftOf,
    quoteSettingsOf,
    type QuoteSettings,
} from '@/app/t/[tenantSlug]/(app)/admin/crm/quote-settings/quote-settings-ui';

const product: ProductRow = productRowOf({
    id: 'prod_1',
    productName: 'Site survey',
    unitLabel: 'day',
    unitPrice: '2000',
    currency: 'EUR',
    taxRateBp: 2000,
    taxRatePercent: '20',
    active: true,
    version: 3,
    updatedAt: new Date('2026-12-01T10:00:00Z'),
});

const settings: QuoteSettings = quoteSettingsOf({
    seller: { legalName: 'Acme Ltd', address: '1 Main St', companyNumber: '123', vatNumber: null, contactEmail: null, contactPhone: null },
    sellerComplete: true,
    defaultValidityDays: 30,
    defaultTaxRatePercent: '20',
    approvalDiscountPercent: '10',
    approvalForCustomLines: true,
    version: 4,
    updatedAt: new Date('2026-12-01T10:00:00Z'),
});

describe('the product list query', () => {
    test('the search and the retired filter become the seller read, which its schema accepts', () => {
        const query = productListQuery({ retired: 'include', q: '  Survey ' });
        expect(query).toEqual({ includeRetired: true, q: 'Survey' });
        const path = productListPath(query, 'prod_9');
        expect(path).toBe('/crm/products?includeRetired=true&q=Survey&limit=100&cursor=prod_9');
        const params = Object.fromEntries(new URL(path, 'http://x').searchParams.entries());
        expect(CrmProductListQuery.parse(params)).toEqual({ includeRetired: 'true', q: 'Survey', limit: 100, cursor: 'prod_9' });
    });

    test('no filter lists the products offered now, and an unknown filter value is ignored', () => {
        expect(productListQuery({})).toEqual({});
        expect(productListQuery({ retired: 'all', q: '   ' })).toEqual({});
        expect(productListPath({})).toBe('/crm/products?limit=100');
    });
});

describe('the product form', () => {
    test('a new product starts in euros at the default tax rate, and its body is the create schema', () => {
        const draft = { ...productDraftOf(null, '9'), productName: ' Survey ', unitLabel: 'day', unitPrice: '1 250,50', currency: 'bgn' };
        expect(productDraftOf(null, '9')).toMatchObject({ currency: 'EUR', taxRatePercent: '9', active: true });
        const built = productBody(draft, null);
        expect(built).toEqual({
            ok: true,
            body: { productName: 'Survey', unitLabel: 'day', unitPrice: '1250.50', currency: 'BGN', taxRatePercent: '9' },
        });
        if (built.ok) expect(() => CrmProductCreateBody.parse(built.body)).not.toThrow();
    });

    test('an edit sends only what changed and the version read, which the update schema accepts', () => {
        const draft = { ...productDraftOf(product, '20'), unitPrice: '2100', active: false };
        const built = productBody(draft, product);
        expect(built).toEqual({ ok: true, body: { unitPrice: '2100', active: false, expectedVersion: 3 } });
        if (built.ok) expect(() => CrmProductUpdateBody.parse(built.body)).not.toThrow();
    });

    test('nothing incomplete or unchanged is sent', () => {
        const draft = productDraftOf(product, '20');
        expect(productBody(draft, product)).toEqual({ ok: false, missing: 'nothing' });
        expect(productBody({ ...draft, productName: ' ' }, product)).toEqual({ ok: false, missing: 'name' });
        expect(productBody({ ...draft, unitLabel: '' }, product)).toEqual({ ok: false, missing: 'unit' });
        expect(productBody({ ...draft, unitPrice: '' }, product)).toEqual({ ok: false, missing: 'price' });
        expect(productBody({ ...draft, currency: 'EURO' }, product)).toEqual({ ok: false, missing: 'currency' });
        expect(productBody({ ...draft, taxRatePercent: ' ' }, product)).toEqual({ ok: false, missing: 'tax' });
    });

    test('the form limits are the server limits', () => {
        // The modal's maxLength values (ProductFormModal) mirror these.
        expect(CRM_PRODUCT_NAME_MAX).toBe(200);
        expect(CRM_UNIT_LABEL_MAX).toBe(20);
    });

    test('a catalogue price keeps every digit it was given', () => {
        expect(formatUnitPrice('0.125', 'EUR', 'en')).toBe('€0.125');
        expect(formatUnitPrice('2000', 'EUR', 'en')).toBe('€2,000.00');
    });
});

describe('the quote settings form', () => {
    test('the seller limits are the server limits', () => {
        expect(SELLER_FIELD_MAX).toEqual(CRM_SELLER_LIMITS);
        expect([VALIDITY_DAYS_MIN, VALIDITY_DAYS_MAX]).toEqual([1, 365]);
    });

    test('a save sends only what changed and the version read, which the settings schema accepts', () => {
        const draft = quoteSettingsDraftOf(settings);
        draft.seller.vatNumber = ' BG123 ';
        draft.seller.address = '';
        draft.approvalDiscountPercent = '12,5';
        draft.approvalForCustomLines = false;
        const built = quoteSettingsBody(draft, settings);
        expect(built).toEqual({
            ok: true,
            body: {
                seller: { address: null, vatNumber: 'BG123' },
                approvalDiscountPercent: '12.5',
                approvalForCustomLines: false,
                expectedVersion: 4,
            },
        });
        if (built.ok) expect(() => CrmQuoteSettingsBody.parse(built.body)).not.toThrow();
    });

    test('the validity is a whole number of days within the server bounds', () => {
        const draft = quoteSettingsDraftOf(settings);
        for (const days of ['0', '366', '7.5', '', 'abc']) {
            expect(quoteSettingsBody({ ...draft, defaultValidityDays: days }, settings)).toEqual({ ok: false, missing: 'validity' });
        }
        const built = quoteSettingsBody({ ...draft, defaultValidityDays: ' 45 ' }, settings);
        expect(built).toEqual({ ok: true, body: { defaultValidityDays: 45, expectedVersion: 4 } });
        if (built.ok) expect(() => CrmQuoteSettingsBody.parse(built.body)).not.toThrow();
    });

    test('the legal name cannot be cleared, and nothing unchanged is sent', () => {
        const draft = quoteSettingsDraftOf(settings);
        expect(quoteSettingsBody(draft, settings)).toEqual({ ok: false, missing: 'nothing' });
        expect(quoteSettingsBody({ ...draft, seller: { ...draft.seller, legalName: '  ' } }, settings)).toEqual({
            ok: false,
            missing: 'legalName',
        });
        expect(quoteSettingsBody({ ...draft, defaultTaxRatePercent: '' }, settings)).toEqual({ ok: false, missing: 'tax' });
        expect(quoteSettingsBody({ ...draft, approvalDiscountPercent: ' ' }, settings)).toEqual({ ok: false, missing: 'discount' });
    });
});
