/**
 * P25.3f — when a supplier's bill waits for its purchase order, pure.
 */
import {
    billOrderNeed, ERP_BILL_ORDER_STATEMENT_CODES, openOrderReasons, statementNeedsSecondPerson, statementStands,
} from '@/lib/erp/bill-order-need';
import { ERP_PURCHASE_ORDER_STATUSES } from '@/lib/erp/purchasing';

const open = (goodsUnbilled: boolean) => ERP_PURCHASE_ORDER_STATUSES.filter((status) => openOrderReasons({ status, goodsUnbilled }).length > 0);

describe('an open order', () => {
    it('is one with goods still expected, or received and not billed', () => {
        expect(open(false)).toEqual(['APPROVED', 'PARTIALLY_RECEIVED']);
        expect(open(true)).toEqual(['APPROVED', 'PARTIALLY_RECEIVED', 'RECEIVED', 'CLOSED']);
    });

    it('says both reasons when both hold', () => {
        expect(openOrderReasons({ status: 'PARTIALLY_RECEIVED', goodsUnbilled: true })).toEqual(['EXPECTED', 'UNBILLED']);
        expect(openOrderReasons({ status: 'CLOSED', goodsUnbilled: true })).toEqual(['UNBILLED']);
    });
});

describe('a statement', () => {
    it('waits for a second person only for goods nobody ordered and for anything else', () => {
        expect(ERP_BILL_ORDER_STATEMENT_CODES.filter(statementNeedsSecondPerson)).toEqual(['GOODS_NOT_ORDERED', 'OTHER']);
        expect(statementStands({ reasonCode: 'SERVICE', confirmedByUserId: null })).toBe(true);
        expect(statementStands({ reasonCode: 'OTHER', confirmedByUserId: null })).toBe(false);
        expect(statementStands({ reasonCode: 'OTHER', confirmedByUserId: 'u-2' })).toBe(true);
    });
});

describe('what a bill waits for', () => {
    const need = (over: Partial<Parameters<typeof billOrderNeed>[0]> = {}) => billOrderNeed({ openOrders: 1, matchState: null, statement: null, ...over });

    it('is nothing without an open order', () => {
        expect(need({ openOrders: 0 })).toBe('NONE');
    });

    it('is a match or a statement, and then the second person where one is asked for', () => {
        expect(need()).toBe('MATCH_OR_STATE');
        expect(need({ statement: { reasonCode: 'SERVICE', confirmedByUserId: null } })).toBe('NONE');
        expect(need({ statement: { reasonCode: 'GOODS_NOT_ORDERED', confirmedByUserId: null } })).toBe('CONFIRM');
        expect(need({ statement: { reasonCode: 'GOODS_NOT_ORDERED', confirmedByUserId: 'u-2' } })).toBe('NONE');
    });

    it('is decided by the match once there is one, whatever was said', () => {
        const said = { reasonCode: 'SERVICE', confirmedByUserId: null };
        for (const matchState of ['MATCHED', 'WITHIN_TOLERANCE', 'ACCEPTED']) expect(need({ matchState })).toBe('NONE');
        for (const matchState of ['BLOCKED', 'DISPUTED']) expect(need({ matchState, statement: said })).toBe('MATCH_OR_STATE');
    });
});
