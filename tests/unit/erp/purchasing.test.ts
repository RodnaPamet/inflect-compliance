/**
 * Inflect Business P25.1b — purchase orders, pure: pricing a line from the
 * supplier's terms and the item's units, totals per VAT rate, the step graph,
 * the hash an approval names, and what a delivery may still bring.
 */
import {
    ERP_PURCHASE_ORDER_STATUSES,
    planPurchaseLine,
    planPurchaseReceipt,
    planSupplierReturn,
    purchaseContentHash,
    purchaseLineRemaining,
    purchaseOrderLabel,
    purchaseReceivingStatus,
    purchaseStepAllowed,
    purchaseTotals,
    type ErpPurchaseStep,
    type PurchaseContent,
    type PurchaseLineAsk,
    type PurchaseLineFacts,
    type PurchaseLineProgress,
} from '@/lib/erp/purchasing';
import { wrotePurchaseOrder } from '@/lib/erp/purchase-author';

const piece = { id: 'u-pc', unitCode: 'pc', quantityDecimals: 0, active: true };
const box = { id: 'u-box', unitCode: 'box', quantityDecimals: 1, active: true };
const facts = (over: Partial<PurchaseLineFacts> = {}): PurchaseLineFacts => ({
    currency: 'EUR', itemVatRateBp: 2000, baseUnit: piece, conversions: [{ unit: box, numerator: 12, denominator: 1 }],
    term: { supplierSku: 'S-1', purchaseUnitId: box.id, minQuantity: '2', unitPrice: '10.005', currency: 'EUR' },
    ...over,
});
const plan = (ask: Partial<PurchaseLineAsk> = {}, over: Partial<PurchaseLineFacts> = {}) => planPurchaseLine({ quantity: '3', ...ask }, facts(over));

describe('pricing a line', () => {
    it('takes the supplier’s unit, price and code, and counts the same goods in the base unit', () => {
        expect(plan()).toEqual({
            line: { supplierSku: 'S-1', unitCode: 'box', quantityText: '3', baseQuantity: '36', unitPrice: '10.005', netMinor: 3002, vatRateBp: 2000 },
        });
    });

    it('rounds a line half up to the minor unit, once', () => {
        // 0.5 of a cent rounds up, a hair less rounds down.
        expect(plan({ quantity: '1', unitId: piece.id, unitPrice: '0.005' }, { term: null })).toMatchObject({ line: { netMinor: 1 } });
        expect(plan({ quantity: '1', unitId: piece.id, unitPrice: '0.004999' }, { term: null })).toMatchObject({ line: { netMinor: 0 } });
        expect(plan({ quantity: '3', unitId: piece.id, unitPrice: '0.1' }, { term: null })).toMatchObject({ line: { netMinor: 30 } });
    });

    it('uses the item’s own unit and a typed price where the supplier has no terms', () => {
        expect(plan({ unitPrice: '1.50', vatRateBp: 900 }, { term: null })).toEqual({
            line: { supplierSku: null, unitCode: 'pc', quantityText: '3', baseQuantity: '3', unitPrice: '1.5', netMinor: 450, vatRateBp: 900 },
        });
    });

    it.each<[string, Partial<PurchaseLineAsk>, Partial<PurchaseLineFacts>]>([
        ['QUANTITY_INVALID', { quantity: '0' }, {}],
        ['QUANTITY_INVALID', { quantity: '-1' }, {}],
        ['QUANTITY_INVALID', { quantity: '1e3' }, {}],
        ['UNIT_NOT_ORDERABLE', { unitId: 'u-pallet' }, {}],
        ['UNIT_NOT_ORDERABLE', {}, { conversions: [] }],
        ['UNIT_NOT_ORDERABLE', {}, { conversions: [{ unit: { ...box, active: false }, numerator: 12, denominator: 1 }] }],
        ['QUANTITY_TOO_FINE', { quantity: '2.25' }, {}],
        // Half a box of five is two and a half pieces.
        ['QUANTITY_TOO_FINE', { quantity: '2.5' }, { conversions: [{ unit: box, numerator: 5, denominator: 1 }] }],
        ['BELOW_MINIMUM', { quantity: '1.5' }, {}],
        // The minimum of 2 boxes is 24 pieces, whatever unit is ordered.
        ['BELOW_MINIMUM', { quantity: '23', unitId: 'u-pc', unitPrice: '1' }, {}],
        // The supplier's price is per box and in EUR, and is used for neither pieces nor USD.
        ['PRICE_REQUIRED', { quantity: '24', unitId: 'u-pc' }, {}],
        ['PRICE_REQUIRED', {}, { currency: 'USD' }],
        ['PRICE_INVALID', { unitPrice: '-1' }, {}],
        ['PRICE_INVALID', { unitPrice: '1.1234567' }, {}],
        ['VAT_RATE_INVALID', { vatRateBp: 10001 }, {}],
        ['AMOUNT_TOO_LARGE', { unitPrice: '10000000' }, {}],
    ])('refuses %s (%j)', (code, ask, over) => {
        expect(plan(ask, over)).toEqual({ refusal: code });
    });

    it('takes a price of zero, which somebody typed', () => {
        expect(plan({ unitPrice: '0' })).toMatchObject({ line: { netMinor: 0, unitPrice: '0' } });
    });
});

describe('totals', () => {
    it('rounds VAT per line, as ERP’s sales do, and adds up per rate', () => {
        const t = purchaseTotals([{ netMinor: 1003, vatRateBp: 2000 }, { netMinor: 1004, vatRateBp: 2000 }, { netMinor: 500, vatRateBp: 900 }]);
        expect(t).toMatchObject({ netMinor: 2507, vatMinor: 447, grossMinor: 2954 });
        expect(t.byRate.map((r) => [r.vatRateBp, r.netMinor, r.vatMinor])).toEqual([[2000, 2007, 402], [900, 500, 45]]);
    });
});

describe('the steps', () => {
    const allowed: Record<ErpPurchaseStep, string[]> = {
        EDIT: ['DRAFT'], SUBMIT: ['DRAFT'], APPROVE: ['SUBMITTED'], RETURN: ['SUBMITTED'],
        CANCEL: ['DRAFT', 'SUBMITTED', 'APPROVED'], CLOSE: ['APPROVED', 'PARTIALLY_RECEIVED'],
    };
    it.each(Object.entries(allowed))('%s only from %j', (step, from) => {
        expect(ERP_PURCHASE_ORDER_STATUSES.filter((s) => purchaseStepAllowed(step as ErpPurchaseStep, s))).toEqual(from);
    });
    it('prints a number', () => {
        expect(purchaseOrderLabel(7)).toBe('PO-0007');
        expect(purchaseOrderLabel(12345)).toBe('PO-12345');
    });
});

describe('the content hash', () => {
    const line = { lineNo: 1, itemId: 'i1', supplierSku: null, unitCode: 'pc', quantityText: '3', baseQuantity: '3', unitPrice: '1.5', netMinor: 450, vatRateBp: 2000 };
    const base: PurchaseContent = {
        orderNumber: 1, supplierId: 's', warehouseId: 'w', currency: 'EUR', expectedDay: '2026-03-01', lines: [line, { ...line, lineNo: 2, itemId: 'i2' }],
    };
    it('is the same for the same content in any line order', () => {
        expect(purchaseContentHash({ ...base, lines: [...base.lines].reverse() })).toBe(purchaseContentHash(base));
        expect(purchaseContentHash(base)).toMatch(/^[0-9a-f]{64}$/);
    });
    it('moves with everything the order says', () => {
        const others: PurchaseContent[] = [
            { ...base, orderNumber: 2 }, { ...base, supplierId: 'x' }, { ...base, warehouseId: 'x' }, { ...base, currency: 'USD' },
            { ...base, expectedDay: '2026-03-02' }, { ...base, lines: [line] },
            ...(['itemId', 'supplierSku', 'unitCode', 'quantityText', 'baseQuantity', 'unitPrice'] as const).map((k) => ({ ...base, lines: [{ ...line, [k]: '9' }, base.lines[1]] })),
            ...(['netMinor', 'vatRateBp'] as const).map((k) => ({ ...base, lines: [{ ...line, [k]: 9 }, base.lines[1]] })),
        ];
        expect(new Set([base, ...others].map(purchaseContentHash)).size).toBe(others.length + 1);
    });
});

describe('receiving', () => {
    const line = (over: Partial<PurchaseLineProgress> = {}): PurchaseLineProgress => ({
        id: 'l1', lineNo: 1, itemId: 'i1', baseQuantity: '10', receivedQuantity: '0', returnedQuantity: '0', ...over,
    });
    const two = [line(), line({ id: 'l2', lineNo: 2, itemId: 'i2', baseQuantity: '2.5' })];

    it('counts what is still to come after goods went back', () => {
        expect(purchaseLineRemaining(line({ receivedQuantity: '8', returnedQuantity: '3' }))).toBe('5');
        expect(purchaseLineRemaining(line({ receivedQuantity: '11' }))).toBe('0');
    });

    it('derives the status from what was kept', () => {
        expect(purchaseReceivingStatus([])).toBe('APPROVED');
        expect(purchaseReceivingStatus(two)).toBe('APPROVED');
        expect(purchaseReceivingStatus([line({ receivedQuantity: '10' }), two[1]])).toBe('PARTIALLY_RECEIVED');
        expect(purchaseReceivingStatus([line({ receivedQuantity: '10' })])).toBe('RECEIVED');
        expect(purchaseReceivingStatus([line({ receivedQuantity: '10', returnedQuantity: '1' })])).toBe('PARTIALLY_RECEIVED');
    });

    it('plans a partial delivery, adding a line’s lots together', () => {
        const r = planPurchaseReceipt({ status: 'APPROVED', lines: two }, [{ lineId: 'l1', quantity: '4' }, { lineId: 'l1', quantity: '0.5' }], 0);
        expect(r).toEqual({
            lines: [{ lineId: 'l1', lineNo: 1, itemId: 'i1', quantity: '4.5', remainingBefore: '10', remainingAfter: '5.5', over: '0' }],
            statusAfter: 'PARTIALLY_RECEIVED',
        });
    });

    it('completes an order across deliveries', () => {
        const r = planPurchaseReceipt(
            { status: 'PARTIALLY_RECEIVED', lines: [line({ receivedQuantity: '4' }), two[1]] },
            [{ lineId: 'l2', quantity: '2.5' }, { lineId: 'l1', quantity: '6' }], 0,
        );
        expect(r).toMatchObject({ statusAfter: 'RECEIVED', lines: [{ lineNo: 1, remainingAfter: '0' }, { lineNo: 2, remainingAfter: '0' }] });
    });

    it('admits the tolerance and refuses anything beyond it, saying the most it takes', () => {
        const order = { status: 'APPROVED' as const, lines: [line({ receivedQuantity: '1' })] };
        expect(planPurchaseReceipt(order, [{ lineId: 'l1', quantity: '9.5' }], 500)).toMatchObject({ lines: [{ over: '0.5', remainingAfter: '0' }], statusAfter: 'RECEIVED' });
        expect(planPurchaseReceipt(order, [{ lineId: 'l1', quantity: '9.500001' }], 500)).toEqual({
            refusal: { code: 'OVER_RECEIPT', lineId: 'l1', lineNo: 1, remaining: '9', most: '9.5' },
        });
        expect(planPurchaseReceipt(order, [{ lineId: 'l1', quantity: '9' }, { lineId: 'l1', quantity: '0.000001' }], 0)).toMatchObject({ refusal: { code: 'OVER_RECEIPT', most: '9' } });
    });

    it('lets a replacement in for what went back', () => {
        const order = { status: 'PARTIALLY_RECEIVED' as const, lines: [line({ receivedQuantity: '10', returnedQuantity: '2' })] };
        expect(planPurchaseReceipt(order, [{ lineId: 'l1', quantity: '2' }], 0)).toMatchObject({ statusAfter: 'RECEIVED' });
    });

    it.each(['DRAFT', 'SUBMITTED', 'RECEIVED', 'CLOSED', 'CANCELLED'] as const)('receives nothing on an order that is %s', (status) => {
        expect(planPurchaseReceipt({ status, lines: two }, [{ lineId: 'l1', quantity: '1' }], 0)).toEqual({ refusal: { code: 'ORDER_NOT_RECEIVABLE' } });
    });

    it('refuses an empty delivery, an unknown line and a quantity that is not one', () => {
        const order = { status: 'APPROVED' as const, lines: two };
        expect(planPurchaseReceipt(order, [], 0)).toEqual({ refusal: { code: 'NOTHING_DELIVERED' } });
        expect(planPurchaseReceipt(order, [{ lineId: 'x', quantity: '1' }], 0)).toEqual({ refusal: { code: 'LINE_UNKNOWN', lineId: 'x' } });
        expect(planPurchaseReceipt(order, [{ lineId: 'l1', quantity: '0' }], 0)).toEqual({ refusal: { code: 'QUANTITY_INVALID', lineId: 'l1' } });
    });
});

describe('sending back to the supplier', () => {
    const line = (over: Partial<PurchaseLineProgress> = {}): PurchaseLineProgress => ({
        id: 'l1', lineNo: 1, itemId: 'i1', baseQuantity: '10', receivedQuantity: '8', returnedQuantity: '3', ...over,
    });

    it('takes up to what is kept, adding a line’s lots together', () => {
        expect(planSupplierReturn([line()], [{ lineId: 'l1', quantity: '2' }, { lineId: 'l1', quantity: '3' }])).toEqual({ lines: [{ lineId: 'l1', lineNo: 1, quantity: '5' }] });
        expect(planSupplierReturn([line()], [{ lineId: 'l1', quantity: '5' }, { lineId: 'l1', quantity: '0.000001' }])).toEqual({
            refusal: { code: 'OVER_RETURN', lineId: 'l1', lineNo: 1, most: '5' },
        });
    });

    it('refuses an empty return, an unknown line and a quantity that is not one', () => {
        expect(planSupplierReturn([line()], [])).toEqual({ refusal: { code: 'NOTHING_RETURNED' } });
        expect(planSupplierReturn([line()], [{ lineId: 'x', quantity: '1' }])).toEqual({ refusal: { code: 'LINE_UNKNOWN', lineId: 'x' } });
        expect(planSupplierReturn([line()], [{ lineId: 'l1', quantity: '-1' }])).toEqual({ refusal: { code: 'QUANTITY_INVALID', lineId: 'l1' } });
    });
});

describe('whose an order is', () => {
    const order = { createdByUserId: 'author', revision: 1, revisedByUserId: null };

    it('is its author’s, and whoever wrote its current revision’s too', () => {
        expect(wrotePurchaseOrder('author', order)).toBe(true);
        expect(wrotePurchaseOrder('editor', order)).toBe(false);
        const edited = { ...order, revision: 2, revisedByUserId: 'editor' };
        expect(['author', 'editor', 'other'].map((u) => wrotePurchaseOrder(u, edited))).toEqual([true, true, false]);
    });

    it('is anybody’s while an edited order does not say who edited it', () => {
        expect(wrotePurchaseOrder('other', { ...order, revision: 2 })).toBe(true);
    });
});
