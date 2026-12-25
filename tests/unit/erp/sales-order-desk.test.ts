/**
 * P25.3d2 — what a sales order's screen offers whom. The affordances ask the
 * keys and the steps the usecases ask: orders are the sales key's and a
 * person's, stock is the warehouse key's, and held stock is let go before an
 * order is cancelled or closed, and who confirms follows the workspace's rule. The desk's reads run in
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
import type { ErpSalesConfirmRule } from '@/lib/erp/sales-orders';
import { makeRequestContext } from '../../helpers/make-context';

function ctxWith(keys: { orders?: boolean; warehouse?: boolean; approve?: boolean; books?: boolean }, overrides: Partial<RequestContext> = {}): RequestContext {
    const base = makeRequestContext('EDITOR', { userId: 'u-1', tenantId: 't-1', ...overrides });
    return {
        ...base,
        appPermissions: {
            ...base.appPermissions,
            erp_accounting: { ...base.appPermissions.erp_accounting, view: keys.books !== false, accounting_manage: false },
            erp_inventory: { ...base.appPermissions.erp_inventory, view: true, warehouse: keys.warehouse === true, sales: keys.orders === true, approve: keys.approve === true },
        },
    };
}

const FIGURES = {
    orderedQuantity: '10', reservedQuantity: '0', unreservedQuantity: '10', dispatchedQuantity: '0', deliveredQuantity: '0',
    returnedQuantity: '0', undeliveredQuantity: '0', undispatchedQuantity: '10',
};

function order(status: ErpSalesOrderView['status'], figures: Partial<typeof FIGURES> = {}): ErpSalesOrderView {
    return { status, createdByUserId: 'u-1', revisedByUserId: null, lines: [{ ...FIGURES, ...figures }] } as unknown as ErpSalesOrderView;
}

const offered = (ctx: RequestContext, o: ErpSalesOrderView, rule: ErpSalesConfirmRule = 'AUTHOR_ALLOWED') =>
    Object.entries(salesOrderAffordances(ctx, o, rule)).filter(([, on]) => on === true).map(([act]) => act).sort();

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

    it('offers no edit to a seller who may not read the customers its form picks from', () => {
        expect(offered(ctxWith({ orders: true, books: false }), order('DRAFT'))).toEqual(['cancel', 'confirm']);
    });

    it('offers a confirmed order to the warehouse to hold, and to the seller to cancel or close', () => {
        expect(offered(seller, order('CONFIRMED'))).toEqual(['cancel', 'close']);
        expect(offered(keeper, order('CONFIRMED'))).toEqual(['recordOutcome', 'reserve']);
    });

    it('asks for held stock to be let go before the order is cancelled or closed', () => {
        const held = order('CONFIRMED', { reservedQuantity: '10', unreservedQuantity: '0' });
        expect(offered(seller, held)).toEqual(['releaseBeforeCancel', 'releaseBeforeClose']);
        expect(offered(keeper, held)).toEqual(['dispatch', 'recordOutcome', 'release']);
    });

    it('offers a confirmation as the workspace’s rule decides it, and says why not', () => {
        const other = ctxWith({ orders: true, approve: true }, { userId: 'u-2' });
        const draft = order('DRAFT');
        expect([seller, other].map((ctx) => salesOrderAffordances(ctx, draft, 'AUTHOR_ALLOWED').confirm)).toEqual([true, true]);
        const asked = [ctxWith({ orders: true, approve: true }), ctxWith({ orders: true }, { userId: 'u-2' }), other]
            .map((ctx) => salesOrderAffordances(ctx, draft, 'SECOND_PERSON'));
        expect(asked.map((c) => [c.confirm, c.confirmRefusal, c.confirmRule])).toEqual([
            [false, 'WROTE_IT', 'SECOND_PERSON'], [false, 'NOT_AN_APPROVER', 'SECOND_PERSON'], [true, null, 'SECOND_PERSON'],
        ]);
        expect(salesOrderAffordances(other, order('CONFIRMED'), 'SECOND_PERSON').confirmRule).toBeNull();
    });

    it('closes a partly sent order, and takes back from a closed one without holding or sending more', () => {
        const part = { unreservedQuantity: '4', dispatchedQuantity: '6', deliveredQuantity: '2' };
        expect(offered(seller, order('PARTIALLY_DISPATCHED', part))).toEqual(['close']);
        expect(offered(seller, order('CLOSED', { ...part, unreservedQuantity: '0' }))).toEqual([]);
        expect(offered(keeper, order('CLOSED', { ...part, unreservedQuantity: '0' }))).toEqual(['recordOutcome', 'returnFromCustomer', 'returnUndelivered']);
    });

    it('never offers a sent order to be edited, cancelled or closed', () => {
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
