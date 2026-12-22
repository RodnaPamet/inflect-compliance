/**
 * Inflect Business P25.3a — sales orders, pure: the steps an order takes, what
 * a line still has to send, which reservations go out first, and which days of
 * a month an outlet's alternative regime covers.
 */
import { ErpDeliveryOutcomeKind, ErpSalesOrderStatus } from '@prisma/client';
import { quantityOf } from '@/lib/erp/quantity';
import {
    ERP_DELIVERY_OUTCOMES, ERP_OUTLET_REF, ERP_SALES_ORDER_OPEN, ERP_SALES_ORDER_STATUSES, ERP_SHOP_ID, byExpiry, regimeDaysInMonth,
    salesLineFigures, salesLineOutstanding, salesLineReturnable, salesOrderLabel, salesStepAllowed, takeReserved, type HeldReservation,
} from '@/lib/erp/sales-orders';

const q = quantityOf;
const held = (id: string, open: string, expiryDay: string | null = null): HeldReservation => ({ id, open: q(open), expiryDay });
const taken = (rows: HeldReservation[], asked: string) => {
    const { uses, missing } = takeReserved(rows, q(asked));
    return [uses.map((u) => `${u.reservationId}:${u.quantity}`).join(' '), missing === BigInt(0)];
};

describe('an order', () => {
    it('spells its statuses and outcomes as the database does', () => {
        expect([...ERP_SALES_ORDER_STATUSES].sort()).toEqual(Object.values(ErpSalesOrderStatus).sort());
        expect([...ERP_DELIVERY_OUTCOMES].sort()).toEqual(Object.values(ErpDeliveryOutcomeKind).sort());
    });

    it('is confirmed from a draft, and cancelled only before anything went out', () => {
        const from = (step: 'CONFIRM' | 'CANCEL') => ERP_SALES_ORDER_STATUSES.filter((s) => salesStepAllowed(step, s));
        expect(from('CONFIRM')).toEqual(['DRAFT']);
        expect(from('CANCEL')).toEqual(['DRAFT', 'CONFIRMED']);
        expect(ERP_SALES_ORDER_STATUSES.filter((s) => !ERP_SALES_ORDER_OPEN.includes(s))).toEqual(['DRAFT', 'CANCELLED']);
    });

    it('is rewritten only while it is a draft', () => {
        expect(ERP_SALES_ORDER_STATUSES.filter((s) => salesStepAllowed('EDIT', s))).toEqual(['DRAFT']);
    });

    it('is named by its number', () => {
        expect([salesOrderLabel(7), salesOrderLabel(12345)]).toEqual(['ES-0007', 'ES-12345']);
    });
});

describe('what a line still has to send', () => {
    it('is what was ordered, less what went out and did not come back undelivered', () => {
        const line = (dispatchedQuantity: string, undeliveredQuantity: string) => ({ baseQuantity: '6', dispatchedQuantity, undeliveredQuantity });
        expect([line('0', '0'), line('6', '0'), line('6', '2'), line('8', '2')].map((l) => salesLineOutstanding(l))).toEqual([q('6'), q('0'), q('2'), q('0')]);
        expect(salesLineFigures(line('1.5', '0'), q('0.000001'))).toEqual({ outstandingQuantity: '4.5', reservedQuantity: '0.000001', unreservedQuantity: '4.499999' });
    });
});

describe('what of a line may still come back', () => {
    const line = (dispatched: string, delivered: string, returned: string, undelivered: string) =>
        salesLineReturnable({ dispatchedQuantity: dispatched, deliveredQuantity: delivered, returnedQuantity: returned, undeliveredQuantity: undelivered });

    it('is from the customer what was delivered, and undelivered what nobody confirmed', () => {
        expect(line('10', '6', '1', '3')).toEqual({ fromCustomer: q('5'), undelivered: q('1') });
    });

    it('is nothing before anything went out, and nothing once all of it is accounted for', () => {
        expect(line('0', '0', '0', '0')).toEqual({ fromCustomer: q('0'), undelivered: q('0') });
        expect(line('4', '3', '3', '1')).toEqual({ fromCustomer: q('0'), undelivered: q('0') });
    });
});

describe('taking a part of what is held', () => {
    const rows = [held('none', '5'), held('late', '4', '2027-12-31'), held('b', '2', '2027-01-31'), held('a', '1', '2027-01-31')];

    it('takes the soonest expiry first, what has none last, and splits the last one', () => {
        expect([...rows].sort(byExpiry).map((r) => r.id)).toEqual(['a', 'b', 'late', 'none']);
        expect(taken(rows, '4.5')).toEqual(['a:1 b:2 late:1.5', true]);
        expect(taken(rows, '12')).toEqual(['a:1 b:2 late:4 none:5', true]);
    });

    it('says what is missing, and never uses a spent one', () => {
        expect(takeReserved([held('spent', '0'), held('x', '1')], q('3'))).toEqual({ uses: [{ reservationId: 'x', quantity: '1' }], missing: q('2') });
        expect(takeReserved([], q('1')).uses).toEqual([]);
    });
});

describe('the days of a month a regime covers', () => {
    const december = { from: '2026-12-01', to: '2026-12-31' };
    it.each([
        ['none', null, null, null],
        ['before and still', '2026-01-01', null, december],
        ['from inside it', '2026-12-10', null, { from: '2026-12-10', to: '2026-12-31' }],
        ['until inside it', '2026-01-01', '2026-12-10', { from: '2026-12-01', to: '2026-12-10' }],
        ['one day of it', '2026-12-31', '2026-12-31', { from: '2026-12-31', to: '2026-12-31' }],
        ['ended before', '2026-01-01', '2026-11-30', null],
        ['starts after', '2027-01-01', null, null],
    ])('%s', (_name, from, to, days) => {
        expect(regimeDaysInMonth({ from, to }, december)).toEqual(days);
    });
});

describe('a reference', () => {
    it('is short and plain', () => {
        expect(['WEB-1', 'shop.bg/2', 'a:b'].every((v) => ERP_OUTLET_REF.test(v))).toBe(true);
        expect(['', 'две', 'a b', 'x'.repeat(61)].some((v) => ERP_OUTLET_REF.test(v))).toBe(false);
        expect([ERP_SHOP_ID.test('RF0000001'), ERP_SHOP_ID.test('RF 1')]).toEqual([true, false]);
    });
});
