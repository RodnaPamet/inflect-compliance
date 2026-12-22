/**
 * Inflect Business P25.3d2 — what the sales order screens work out without
 * the server: the request an order form builds, where goods may come back
 * from, which months an outlet is read for, and how a figure is spelled.
 */
import {
    amountWithin, awaitsOutcome, basisPointsToPercent, blankSalesLine, decimalText, hasRegime, occurredAtOf, outletChange, outletFormOf,
    outletMissing, percentToBasisPoints, regimeMonths, returnPlaces, salesFormOf, salesOrderContent, salesOrderListPath, salesOrderStatusOf,
    typedCodes, typedDecimal, type OutletRow, type SalesOrderDetail, type SalesOrderForm,
} from '@/app/t/[tenantSlug]/(app)/erp/sales-orders/sales-orders-ui';

const FORM: SalesOrderForm = {
    customer: { value: 'c1', label: 'Acme' }, warehouseId: 'w1', outletId: null, customerOrderRef: '  PO-7 ', orderedDay: '2026-12-01',
    lines: [{ ...blankSalesLine('a'), item: { value: 'i1', label: 'BOLT' }, quantity: '2,50' }],
};
const line = (over: Partial<SalesOrderForm['lines'][number]>): SalesOrderForm => ({ ...FORM, lines: [{ ...FORM.lines[0], ...over }] });

describe('the order form', () => {
    it('sends the quantity as plain decimal text and leaves out what the item decides', () => {
        expect(salesOrderContent(FORM)).toEqual({
            ok: true,
            content: { customerId: 'c1', warehouseId: 'w1', outletId: null, customerOrderRef: 'PO-7', orderedDay: '2026-12-01', lines: [{ itemId: 'i1', quantity: '2.5' }] },
        });
    });

    it('sends the unit, the price and the rate somebody chose, a zero price included', () => {
        const built = salesOrderContent(line({ unitId: 'u2', unitPrice: '0', vatPercent: '9' }));
        expect(built.ok && built.content.lines).toEqual([{ itemId: 'i1', quantity: '2.5', unitId: 'u2', unitPrice: '0', vatRateBp: 900 }]);
    });

    it.each([
        ['customer', { ...FORM, customer: null }, 0],
        ['warehouse', { ...FORM, warehouseId: null }, 0],
        ['orderedDay', { ...FORM, orderedDay: '' }, 0],
        ['lines', { ...FORM, lines: [] }, 0],
        ['item', line({ item: null }), 1],
        ['quantity', line({ quantity: '0' }), 1],
        ['unitPrice', line({ unitPrice: '-1' }), 1],
        ['vatPercent', line({ vatPercent: '101' }), 1],
    ])('says what is missing: %s', (missing, form, at) => {
        expect(salesOrderContent(form as SalesOrderForm)).toEqual({ ok: false, missing, line: at });
    });

    it('opens on a draft as it was agreed, and builds the same order back', () => {
        const detail = {
            order: {
                customerId: 'c1', warehouseId: 'w1', outletId: 'o1', customerOrderRef: null, orderedDay: '2026-12-01',
                lines: [{ id: 'l1', itemId: 'i1', itemSku: 'BOLT', quantityText: '2.5', unitCode: 'box', unitPrice: '1.25', vatRateBp: 950 }],
            },
            desk: { customer: { legalName: 'Acme' }, items: [{ id: 'i1', itemLabel: 'Bolt' }], units: [{ id: 'u2', unitCode: 'box' }] },
        } as unknown as SalesOrderDetail;
        const form = salesFormOf(detail, 'bg');
        expect(form.lines[0]).toMatchObject({ quantity: '2,5', unitPrice: '1,25', vatPercent: '9,5', unitId: 'u2' });
        const built = salesOrderContent(form);
        expect(built.ok && built.content.lines).toEqual([{ itemId: 'i1', quantity: '2.5', unitId: 'u2', unitPrice: '1.25', vatRateBp: 950 }]);
    });
});

describe('where goods may come back from', () => {
    const detail = (out: unknown[]) => ({
        order: { lines: [{ id: 'l1', dispatchedQuantity: '10', deliveredQuantity: '6', returnedQuantity: '1', undeliveredQuantity: '0' }] },
        desk: { out },
    }) as unknown as SalesOrderDetail;
    const lots = [{ lineId: 'l1', lotCode: 'A', serialCode: null, quantity: '3' }, { lineId: 'l1', lotCode: 'B', serialCode: null, quantity: '8' }];

    it('is one place for an untracked line, up to what may come back that way', () => {
        const places = (act: 'CUSTOMER' | 'UNDELIVERED') => returnPlaces(detail([]), act).map((p) => p.most);
        expect([places('CUSTOMER'), places('UNDELIVERED')]).toEqual([['5'], ['4']]);
    });

    it('is each lot still out, never more than the lot holds or the line has left', () => {
        expect(returnPlaces(detail(lots), 'CUSTOMER').map((p) => [p.lotCode, p.most])).toEqual([['A', '3'], ['B', '5']]);
    });

    it('is nowhere once nothing may come back', () => {
        const done = { order: { lines: [{ id: 'l1', dispatchedQuantity: '2', deliveredQuantity: '2', returnedQuantity: '2', undeliveredQuantity: '0' }] }, desk: { out: [] } } as unknown as SalesOrderDetail;
        expect([returnPlaces(done, 'CUSTOMER'), returnPlaces(done, 'UNDELIVERED')]).toEqual([[], []]);
    });
});

describe('a figure somebody typed', () => {
    it('takes a decimal comma and drops spaces', () => {
        expect([typedDecimal('1 250,5'), decimalText('1.5', 'bg'), decimalText('1.5', 'en')]).toEqual(['1250.5', '1,5', '1.5']);
    });

    it('is held to the most there is', () => {
        expect([amountWithin('2,5', '2.5'), amountWithin('3', '2.5'), amountWithin('', '2.5')]).toEqual([
            { ok: true, quantity: '2.5' }, { ok: false, why: 'TOO_MUCH' }, { ok: false, why: 'INVALID' },
        ]);
    });

    it('is a VAT rate in percent, from none to all of it', () => {
        expect(['20', '9,5', '0', '100', '100.01', 'x'].map(percentToBasisPoints)).toEqual([2000, 950, 0, 10000, null, null]);
        expect([2000, 950, 0].map(basisPointsToPercent)).toEqual(['20', '9.5', '0']);
    });

    it('reads serial numbers one per line or with commas', () => {
        expect(typedCodes(' A1\nA2, A3;\n\n')).toEqual(['A1', 'A2', 'A3']);
    });
});

describe('days and months', () => {
    it('sends no time for today and midday of an earlier day', () => {
        const now = new Date('2026-12-22T09:00:00Z');
        expect([occurredAtOf('2026-12-22', now), occurredAtOf('2026-12-20', now)]).toEqual([undefined, '2026-12-20T12:00:00+02:00']);
    });

    it('offers the months the regime covers, newest first, across a year', () => {
        expect(regimeMonths({ alternativeRegimeFrom: '2025-11-15', alternativeRegimeTo: null }, '2026-01')).toEqual(['2026-01', '2025-12', '2025-11']);
        expect(regimeMonths({ alternativeRegimeFrom: '2025-11-15', alternativeRegimeTo: '2025-12-02' }, '2026-01')).toEqual(['2025-12', '2025-11']);
        expect(regimeMonths({ alternativeRegimeFrom: '2026-02-01', alternativeRegimeTo: null }, '2026-01')).toEqual([]);
        expect([hasRegime({ shopId: null, alternativeRegimeFrom: '2026-01-01' }), hasRegime({ shopId: '1', alternativeRegimeFrom: '2026-01-01' })]).toEqual([false, true]);
    });

    it('asks what became of a dispatch once, and never of a reversed one', () => {
        const m = { kind: 'DISPATCH', outcome: null, reversedByMovementId: null } as const;
        const outcome = { id: 'x', movementId: 'm', outcome: 'DELIVERED', outcomeDay: '2026-12-01', recordedByUserId: 'u', recordedAt: '' } as never;
        expect([awaitsOutcome(m), awaitsOutcome({ ...m, outcome }), awaitsOutcome({ ...m, reversedByMovementId: 'r' }), awaitsOutcome({ ...m, kind: 'RETURN' as never })])
            .toEqual([true, false, false, false]);
    });
});

describe('the list path', () => {
    it('carries a status the module knows and ignores any other', () => {
        expect([salesOrderStatusOf('CONFIRMED'), salesOrderStatusOf('NOPE')]).toEqual(['CONFIRMED', undefined]);
        expect(salesOrderListPath('CONFIRMED', 'c')).toBe('/erp/sales-orders?status=CONFIRMED&limit=50&cursor=c');
        expect(salesOrderListPath('NOPE')).toBe('/erp/sales-orders?limit=50');
    });
});

describe('the outlet form', () => {
    const saved = {
        id: 'o1', outletRef: 'web', outletLabel: 'Web shop', shopId: '1234567', alternativeRegimeFrom: '2026-01-01', alternativeRegimeTo: null, status: 'ACTIVE', version: 4,
    } as unknown as OutletRow;
    const form = outletFormOf(saved);

    it('sends an edit as its changes and the version read, and nothing when nothing changed', () => {
        expect(outletChange(saved, form)).toBeNull();
        expect(outletChange(saved, { ...form, to: '2026-06-30' })).toEqual({ alternativeRegimeTo: '2026-06-30', expectedVersion: 4 });
    });

    it('sends a new outlet whole', () => {
        expect(outletChange(null, { ...outletFormOf(null), outletRef: ' web ', outletLabel: 'Web shop' })).toEqual({
            outletRef: 'web', outletLabel: 'Web shop', shopId: null, alternativeRegimeFrom: null, alternativeRegimeTo: null,
        });
    });

    it('needs a shop number for a regime, and its days in order', () => {
        expect(outletMissing(form)).toBeNull();
        expect(outletMissing({ ...form, outletLabel: ' ' })).toBe('label');
        expect(outletMissing({ ...form, outletRef: '' })).toBe('ref');
        expect(outletMissing({ ...form, shopId: '' })).toBe('shopForRegime');
        expect(outletMissing({ ...form, to: '2025-12-31' })).toBe('regimeOrder');
    });
});
