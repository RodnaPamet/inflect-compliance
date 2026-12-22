/**
 * P25.3d2 — what a sales order's screen offers whom. The affordances ask the
 * keys and the steps the usecases ask: orders are the accounting key's and a
 * person's, stock is the warehouse key's, and held stock is let go before an
 * order is cancelled. The desk's reads run in
 * `tests/integration/erp-sales-order-edits.test.ts`.
 */
let stockWritesActive = true;
jest.mock('@/lib/erp/stock-brake', () => ({
    get ERP_STOCK_WRITES_ACTIVE() {
        return stockWritesActive;
    },
}));

import type { RequestContext } from '@/app-layer/types';
import { salesOrderAffordances } from '@/app-layer/usecases/erp/sales-order-desk';
import type { ErpSalesOrderView } from '@/app-layer/usecases/erp/sales-orders';
import { makeRequestContext } from '../../helpers/make-context';

function ctxWith(keys: { orders?: boolean; warehouse?: boolean }, overrides: Partial<RequestContext> = {}): RequestContext {
    const base = makeRequestContext('EDITOR', { userId: 'u-1', tenantId: 't-1', ...overrides });
    return {
        ...base,
        appPermissions: {
            ...base.appPermissions,
            erp_accounting: { ...base.appPermissions.erp_accounting, view: true, accounting_manage: keys.orders === true },
            erp_inventory: { ...base.appPermissions.erp_inventory, view: true, warehouse: keys.warehouse === true },
        },
    };
}

const FIGURES = {
    orderedQuantity: '10', reservedQuantity: '0', unreservedQuantity: '10', dispatchedQuantity: '0', deliveredQuantity: '0',
    returnedQuantity: '0', undeliveredQuantity: '0', undispatchedQuantity: '10',
};

function order(status: ErpSalesOrderView['status'], figures: Partial<typeof FIGURES> = {}): ErpSalesOrderView {
    return { status, lines: [{ ...FIGURES, ...figures }] } as unknown as ErpSalesOrderView;
}

const offered = (ctx: RequestContext, o: ErpSalesOrderView) =>
    Object.entries(salesOrderAffordances(ctx, o)).filter(([, on]) => on).map(([act]) => act).sort();

const seller = ctxWith({ orders: true });
const keeper = ctxWith({ warehouse: true });

beforeEach(() => {
    stockWritesActive = true;
});

describe('salesOrderAffordances', () => {
    it('offers a draft to whoever writes orders, and no stock act to anybody', () => {
        expect(offered(seller, order('DRAFT'))).toEqual(['cancel', 'confirm', 'edit']);
        expect(offered(keeper, order('DRAFT')).filter((a) => a !== 'recordOutcome')).toEqual([]);
    });

    it('offers a confirmed order to the warehouse to hold, and to the seller to cancel', () => {
        expect(offered(seller, order('CONFIRMED'))).toEqual(['cancel']);
        expect(offered(keeper, order('CONFIRMED'))).toEqual(['recordOutcome', 'reserve']);
    });

    it('asks for held stock to be let go before the order is cancelled', () => {
        const held = order('CONFIRMED', { reservedQuantity: '10', unreservedQuantity: '0' });
        expect(offered(seller, held)).toEqual(['releaseBeforeCancel']);
        expect(offered(keeper, held)).toEqual(['dispatch', 'recordOutcome', 'release']);
    });

    it('never offers a sent order to be edited or cancelled', () => {
        const sent = order('DISPATCHED', { unreservedQuantity: '0', dispatchedQuantity: '10', undispatchedQuantity: '0' });
        expect(offered(seller, sent)).toEqual([]);
    });

    it('offers a reader, an API key and an agent no order act', () => {
        expect(offered(ctxWith({}), order('DRAFT'))).toEqual([]);
        expect(offered(ctxWith({ orders: true }, { apiKeyId: 'key-1' }), order('DRAFT'))).toEqual([]);
        expect(offered(ctxWith({ orders: true }, { agentId: 'agent-1' }), order('DRAFT'))).toEqual([]);
    });

    it('offers no movement while stock is stopped', () => {
        stockWritesActive = false;
        expect(offered(keeper, order('CONFIRMED', { reservedQuantity: '4', unreservedQuantity: '6' }))).toEqual(['recordOutcome']);
    });
});
