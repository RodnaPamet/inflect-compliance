/**
 * P25.1a — barcodes as stored and looked up, who writes a warehouse's stock at
 * a moment, and what the request bodies refuse. Pure.
 */
import { gs1CheckDigit, parseBarcode } from '@/lib/erp/barcode';
import { erpWritesStockAt, stockAuthorityAt, type StockAuthorityWindow } from '@/lib/erp/stock-authority';
import {
    ErpItemConversionBody,
    ErpPurchasingPolicyBody,
    ErpSupplierTermCreateBody,
    ErpWarehouseCreateBody,
    ErpWarehouseUpdateBody,
} from '@/app-layer/schemas/erp/inventory.schemas';

describe('barcodes', () => {
    it.each([
        ['4006381333931', '4006381333931'],
        ['73513537', '73513537'],
        // A UPC-A is the EAN-13 with a leading zero: one label, one stored code.
        ['036000291452', '0036000291452'],
        ['0036000291452', '0036000291452'],
        ['  4006381333931\n', '4006381333931'],
        // Not a retail length, or not digits: an internal code, kept as typed.
        ['1234567', '1234567'],
        ['BOX-12/a', 'BOX-12/a'],
        ['x'.repeat(64), 'x'.repeat(64)],
    ])('stores %j as %j', (typed, stored) => {
        expect(parseBarcode(typed)).toEqual({ ok: true, barcode: stored });
    });

    it.each(['4006381333932', '73513538', '036000291453'])('refuses %s, whose check digit is wrong', (typed) => {
        expect(parseBarcode(typed)).toEqual({ ok: false, failure: 'CHECK_DIGIT' });
    });

    it.each([['nothing', ''], ['spaces', '   '], ['Cyrillic', 'КОД1'], ['a control character', 'a\u0007b'], ['65 characters', 'x'.repeat(65)], ['a number', 123], ['null', null]])(
        'refuses %s', (_name, typed) => {
            expect(parseBarcode(typed)).toEqual({ ok: false, failure: 'INVALID' });
        },
    );

    it('computes the GS1 check digit from the right, whatever the length', () => {
        expect(gs1CheckDigit('400638133393')).toBe(1);
        expect(gs1CheckDigit('7351353')).toBe(7);
        expect(gs1CheckDigit('0')).toBe(0);
    });
});

describe('who writes the stock at a moment', () => {
    const at = (day: number) => new Date(Date.UTC(2026, 0, day));
    const windows: StockAuthorityWindow[] = [
        { writer: 'EXTERNAL', validFrom: at(1), validTo: at(10) },
        { writer: 'ERP', validFrom: at(10), validTo: at(20) },
        { writer: 'EXTERNAL', validFrom: at(21), validTo: null },
    ];

    it('has one writer at the instant one window ends and the next begins', () => {
        expect(stockAuthorityAt(windows, new Date(at(10).getTime() - 1))?.writer).toBe('EXTERNAL');
        expect(stockAuthorityAt(windows, at(10))?.writer).toBe('ERP');
        expect(erpWritesStockAt(windows, at(10))).toBe(true);
        expect(erpWritesStockAt(windows, at(20))).toBe(false);
    });

    it('has no writer in a gap, before the first window or with none, and never ERP by default', () => {
        for (const moment of [at(20), new Date(at(1).getTime() - 1)]) {
            expect(stockAuthorityAt(windows, moment)).toBeNull();
            expect(erpWritesStockAt(windows, moment)).toBe(false);
        }
        expect(erpWritesStockAt([], at(5))).toBe(false);
        expect(stockAuthorityAt(windows, at(300))?.writer).toBe('EXTERNAL');
    });
});

describe('request bodies', () => {
    it('refuses what a caller may not say, rather than ignoring it', () => {
        const warehouse = { warehouseCode: 'MAIN', warehouseLabel: 'Main' };
        expect(ErpWarehouseCreateBody.safeParse(warehouse).success).toBe(true);
        for (const extra of [{ tenantId: 't' }, { writer: 'ERP' }, { status: 'ACTIVE' }]) {
            expect(ErpWarehouseCreateBody.safeParse({ ...warehouse, ...extra }).success).toBe(false);
        }
        expect(ErpWarehouseUpdateBody.safeParse({ expectedVersion: 1, status: 'FROZEN' }).success).toBe(false);
        expect(ErpWarehouseUpdateBody.safeParse({ status: 'ARCHIVED' }).success).toBe(false);
    });

    it('takes quantities and prices as text and bounds what is a count', () => {
        const term = { supplierId: 's', itemId: 'i', unitPrice: '1.25' };
        expect(ErpSupplierTermCreateBody.safeParse(term).success).toBe(true);
        expect(ErpSupplierTermCreateBody.safeParse({ ...term, unitPrice: 1.25 }).success).toBe(false);
        expect(ErpSupplierTermCreateBody.safeParse({ ...term, minQuantity: 5 }).success).toBe(false);
        expect(ErpSupplierTermCreateBody.safeParse({ ...term, leadTimeDays: 731 }).success).toBe(false);
        expect(ErpItemConversionBody.safeParse({ unitId: 'u', numerator: 0 }).success).toBe(false);
        expect(ErpItemConversionBody.safeParse({ unitId: 'u', numerator: 1.5 }).success).toBe(false);
        const policy = { expectedVersion: 0, quantityToleranceBp: 0, priceToleranceBp: 200, amountToleranceMinor: 500 };
        expect(ErpPurchasingPolicyBody.safeParse(policy).success).toBe(true);
        expect(ErpPurchasingPolicyBody.safeParse({ ...policy, priceToleranceBp: 10_001 }).success).toBe(false);
        expect(ErpPurchasingPolicyBody.safeParse({ ...policy, quantityToleranceBp: -1 }).success).toBe(false);
    });
});
