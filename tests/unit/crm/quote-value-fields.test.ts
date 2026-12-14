/**
 * How CRM's quote usecases read a value a caller typed (Inflect Business
 * P06.1). Text is sanitised, trimmed and bounded; a percentage becomes basis
 * points; a price stays decimal text; a date is a real calendar day. Every
 * refusal is a 400 naming its field, so a form can put the message beside it.
 */
import {
    dayField,
    dayText,
    percentField,
    priceField,
    quoteText,
    requiredQuoteText,
    utcToday,
} from '@/app-layer/usecases/crm/quote-values';

function refusal(fn: () => unknown): { status?: number; reason?: string; field?: string } {
    try {
        fn();
    } catch (err) {
        const e = err as { status?: number; details?: { reason?: string; field?: string } };
        return { status: e.status, reason: e.details?.reason, field: e.details?.field };
    }
    throw new Error('expected a refusal');
}

describe('quote text', () => {
    it('trims, collapses inner spaces and reads nothing as null', () => {
        expect(quoteText('  Two   units  ', 50, 'description')).toBe('Two units');
        expect(quoteText('   ', 50, 'description')).toBeNull();
        expect(quoteText(null, 50, 'description')).toBeNull();
        expect(quoteText(undefined, 50, 'description')).toBeNull();
    });

    it('refuses text past its limit, naming the field', () => {
        expect(refusal(() => quoteText('abcdef', 5, 'description'))).toEqual({
            status: 400,
            reason: 'CRM_TEXT_TOO_LONG',
            field: 'description',
        });
    });

    it('a required text refuses nothing', () => {
        expect(requiredQuoteText(' Seller Ltd ', 50, 'legalName')).toBe('Seller Ltd');
        expect(refusal(() => requiredQuoteText('  ', 50, 'legalName'))).toEqual({
            status: 400,
            reason: 'CRM_FIELD_REQUIRED',
            field: 'legalName',
        });
    });
});

describe('percentages and prices', () => {
    it('reads a percentage as basis points', () => {
        expect(percentField('20', 'taxRatePercent')).toBe(2000);
        expect(percentField('12.5', 'taxRatePercent')).toBe(1250);
        expect(percentField('0', 'taxRatePercent')).toBe(0);
        expect(percentField('100', 'taxRatePercent')).toBe(10000);
    });

    it('refuses a percentage outside 0 to 100 or with three decimals', () => {
        for (const value of ['100.01', '-1', '7.125', 'twenty', '']) {
            expect(refusal(() => percentField(value, 'discountPercent'))).toEqual({
                status: 400,
                reason: 'CRM_PERCENT_INVALID',
                field: 'discountPercent',
            });
        }
    });

    it('keeps a price as decimal text, leading zeros dropped', () => {
        expect(priceField('2000', 'unitPrice')).toBe('2000');
        expect(priceField('0099.50', 'unitPrice')).toBe('99.50');
    });

    it('refuses a price that is not a plain decimal', () => {
        for (const value of ['2,000', '1e3', 'abc', '']) {
            expect(refusal(() => priceField(value, 'unitPrice'))).toEqual({
                status: 400,
                reason: 'CRM_PRICE_INVALID',
                field: 'unitPrice',
            });
        }
    });
});

describe('dates', () => {
    it('reads a calendar day as UTC midnight and writes it back', () => {
        const d = dayField('2026-12-31', 'validUntil');
        expect(d.toISOString()).toBe('2026-12-31T00:00:00.000Z');
        expect(dayText(d)).toBe('2026-12-31');
    });

    it('refuses a day that does not exist', () => {
        for (const value of ['2026-02-30', '2026-13-01', '31.12.2026', '']) {
            expect(refusal(() => dayField(value, 'validUntil'))).toEqual({
                status: 400,
                reason: 'CRM_DATE_INVALID',
                field: 'validUntil',
            });
        }
    });

    it('today is the UTC date at midnight', () => {
        expect(utcToday(new Date('2026-12-14T23:30:00.000+02:00')).toISOString()).toBe('2026-12-14T00:00:00.000Z');
    });
});
