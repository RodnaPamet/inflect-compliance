/**
 * What each stock movement does to the value of stock and to which accounts:
 * receipts, sales, returns, moves between warehouses, counts, undoing, late
 * costs, holds and the day of the entry (P26.1).
 */
import { emptyPool } from '@/lib/erp/costing/engine';
import {
    NoOpenMonth, StockValuing, policyFor, poolKey, type CostingFacts, type OrderLineFact, type PolicyFact, type PoolFact, type StockLine, type WaitingLine,
} from '@/lib/erp/costing/run';

const u = (units: number) => BigInt(Math.round(units * 1_000_000));
const ACCOUNTS = { INVENTORY: '304', RECEIVED: '401G', COST_OF_SALES: '702', GAIN: '799', LOSS: '699', WRITE_DOWN: '698' };
const policy = (over: Partial<PolicyFact> = {}): PolicyFact => ({
    id: 'p1', revision: 1, costClassId: null, effectiveFrom: '2026-01-01', method: 'WEIGHTED_AVERAGE', accounts: ACCOUNTS, ...over,
});
const month = (m: string, open = true) => ({ startsOn: `2026-${m}-01`, endsOn: `2026-${m}-31`, open });
const order = (over: Partial<OrderLineFact> = {}): OrderLineFact => ({
    currency: 'EUR', netMinor: 60_000, baseQuantity: u(10), journal: [], accruedQuantity: BigInt(0), accruedMinor: 0, ...over,
});

function facts(over: Partial<CostingFacts> = {}): CostingFacts {
    let n = 0;
    return {
        lastEntryNo: 0, policies: [policy()], classOfItem: new Map(), periods: [month('07'), month('08')], pools: [], tails: new Map(), waitingPools: new Set(),
        waitingSources: new Map(), orders: new Map(), sales: new Map(), transfers: new Map(), originals: new Map(), newId: () => `id${(n += 1)}`, ...over,
    };
}
const line = (movementNumber: number, kind: StockLine['kind'], quantity: number, over: Partial<StockLine> = {}): StockLine => ({
    lineId: `m${movementNumber}`, movementNumber, lineNo: 1, kind, quantity: u(quantity), warehouseId: 'w', itemId: 'i', occurredDay: '2026-07-10',
    sourceKind: { RECEIPT: 'PURCHASE_ORDER', SUPPLIER_RETURN: 'PURCHASE_ORDER', CORRECTION: 'CORRECTION', TRANSFER_OUT: 'TRANSFER', TRANSFER_IN: 'TRANSFER' }[kind as string] as StockLine['sourceKind'] ?? 'SALES_ORDER',
    sourceLineId: { RECEIPT: 'po', SUPPLIER_RETURN: 'po', CORRECTION: null, TRANSFER_OUT: 't', TRANSFER_IN: 't' }[kind as string] ?? (kind === 'CORRECTION' ? null : 'so'),
    reversesLineId: null, ...over,
});
/** The journal of the order lines the given lines answer. */
function withOrder(lines: StockLine[], over: Partial<OrderLineFact> = {}, source = 'po') {
    return new Map([[source, order({ journal: lines.filter((l) => l.sourceLineId === source).map((l) => ({ movementNumber: l.movementNumber, lineNo: l.lineNo, quantity: l.quantity })), ...over })]]);
}
const held = (over: Partial<PoolFact> = {}): PoolFact => ({
    ...emptyPool('WEIGHTED_AVERAGE'), id: 'pool', warehouseId: 'w', itemId: 'i', policyId: 'p1', quantity: u(10), valueMinor: 60_000, ...over,
});
const accounts = (e: { lines: { accountCode: string; amountMinor: number }[] }) => Object.fromEntries(e.lines.map((l) => [l.accountCode, l.amountMinor]));
const state = (v: StockValuing, w = 'w') => [v.poolOf(w, 'i')?.quantity, v.poolOf(w, 'i')?.valueMinor];

describe('a policy', () => {
    const all = [policy(), policy({ id: 'p2', revision: 2, effectiveFrom: '2026-08-01' }), policy({ id: 'c1', revision: 3, costClassId: 'c', effectiveFrom: '2026-06-01' })];
    it('is its class\'s own before the general one, by day', () => {
        expect(policyFor(all, null, '2026-07-31')?.id).toBe('p1');
        expect(policyFor(all, null, '2026-08-01')?.id).toBe('p2');
        expect(policyFor(all, 'c', '2026-09-01')?.id).toBe('c1');
        expect(policyFor(all, 'other', '2026-08-01')?.id).toBe('p2');
        expect(policyFor(all, null, '2025-01-01')?.id).toBe('p1');
        expect(policyFor([], null, '2026-08-01')).toBeNull();
        // Until a class's own policy starts, the general one holds.
        const later = policy({ id: 'c2', revision: 3, costClassId: 'c', method: 'FIFO', effectiveFrom: '2026-07-15' });
        expect(policyFor([policy(), later], 'c', '2026-07-14')?.id).toBe('p1');
        expect(policyFor([later], 'c', '2026-07-14')?.id).toBe('c2');
        // Valued stock never changes its account, so goods kept in another one start there.
        expect(policyFor([policy(), { ...later, accounts: { ...ACCOUNTS, INVENTORY: '302' } }], 'c', '2026-07-14')?.id).toBe('c2');
    });
});

describe('the release gate', () => {
    it('ten received at 60.00 and four sent: 240.00 in cost of sales and 360.00 on the stock', () => {
        const lines = [line(1, 'RECEIPT', 10), line(2, 'DISPATCH', -4)];
        const v = new StockValuing(facts({ orders: withOrder(lines) }));
        v.valueFresh(lines);
        expect(v.entries.map(accounts)).toEqual([{ '304': 60_000, '401G': -60_000 }, { '304': -24_000, '702': 24_000 }]);
        expect(state(v)).toEqual([u(6), 36_000]);
        expect(v.entries.map((e) => [e.entryNo, e.effect, e.entryDay])).toEqual([[1, 'RECEIPT', '2026-07-10'], [2, 'ISSUE', '2026-07-10']]);
    });
});

describe('goods from and back to a supplier', () => {
    it('spread the order\'s price over part deliveries, and take the same off again when they go back', () => {
        const lines = [line(1, 'RECEIPT', 1), line(2, 'RECEIPT', 2), line(3, 'SUPPLIER_RETURN', -1)];
        const v = new StockValuing(facts({ orders: withOrder(lines, { netMinor: 1_000, baseQuantity: u(3) }) }));
        v.valueFresh(lines);
        expect(v.entries.map((e) => accounts(e)['401G'])).toEqual([-333, -667, 333]);
        expect(state(v)).toEqual([u(2), 667]);
    });

    it('leave the difference from the present cost in the cost of sales', () => {
        const back = line(3, 'SUPPLIER_RETURN', -5);
        const v = new StockValuing(facts({
            pools: [held({ quantity: u(20), valueMinor: 160_000 })],
            orders: new Map([['po', order({ journal: [{ movementNumber: 1, lineNo: 1, quantity: u(10) }, { movementNumber: 3, lineNo: 1, quantity: u(-5) }] })]]),
        }));
        v.valueFresh([back]);
        expect(accounts(v.entries[0])).toEqual({ '304': -40_000, '401G': 30_000, '702': 10_000 });
    });

    it('wait for a person where the order is in another currency, or there is none', () => {
        const v = new StockValuing(facts({ orders: new Map([['po', order({ currency: 'USD' })]]) }));
        v.valueFresh([line(1, 'RECEIPT', 10), line(2, 'DISPATCH', -4), line(3, 'RECEIPT', 1, { itemId: 'j', sourceKind: 'DIRECT', sourceLineId: null })]);
        expect(v.entries).toHaveLength(0);
        expect(v.holds.map((h) => [h.line.lineId, h.code])).toEqual([['m1', 'OTHER_CURRENCY'], ['m2', 'BEHIND'], ['m3', 'COST_UNKNOWN']]);
    });
});

describe('what a movement cannot be valued without', () => {
    it('waits for a method, and for a value a journal can hold', () => {
        const none = new StockValuing(facts({ policies: [], orders: withOrder([line(1, 'RECEIPT', 10)]) }));
        none.valueFresh([line(1, 'RECEIPT', 10)]);
        const most = new StockValuing(facts({ pools: [held({ valueMinor: 1_999_990_000 })], orders: withOrder([line(1, 'RECEIPT', 10)]) }));
        most.valueFresh([line(1, 'RECEIPT', 10)]);
        expect([none, most].map((v) => [v.entries.length, v.holds.map((h) => h.code)])).toEqual([[0, ['NO_POLICY']], [0, ['VALUE_TOO_LARGE']]]);
    });

    it('sends goods bought in another currency back at what a person stated for them, or at today\'s cost where nobody did', () => {
        const back = (accruedQuantity: bigint, accruedMinor: number) => {
            const v = new StockValuing(facts({ pools: [held({ quantity: u(20), valueMinor: 160_000 })], orders: new Map([['po', order({ currency: 'USD', accruedQuantity, accruedMinor })]]) }));
            v.valueFresh([line(3, 'SUPPLIER_RETURN', -5)]);
            return accounts(v.entries[0]);
        };
        expect(back(u(10), 50_000)).toEqual({ '304': -40_000, '401G': 25_000, '702': 15_000 });
        expect(back(u(4), 20_000)).toEqual({ '304': -40_000, '401G': 40_000 });
    });
});

describe('goods back from a customer', () => {
    it('come back at what they were sold at, not at today\'s average', () => {
        const v = new StockValuing(facts({ pools: [held({ quantity: u(5), valueMinor: 50_000 })], sales: new Map([['so', { quantity: u(4), costMinor: 24_000 }]]) }));
        v.valueFresh([line(5, 'CUSTOMER_RETURN', 1), line(6, 'UNDELIVERED_RETURN', 3)]);
        expect(v.entries.map(accounts)).toEqual([{ '304': 6_000, '702': -6_000 }, { '304': 18_000, '702': -18_000 }]);
    });

    it('wait for their sale, and for a person where the sale was before the books', () => {
        const waiting = facts({ waitingSources: new Map([['so', ['m1']]]) });
        const v = new StockValuing(waiting);
        v.valueFresh([line(5, 'CUSTOMER_RETURN', 1), line(6, 'CUSTOMER_RETURN', 1, { itemId: 'j', sourceLineId: 'so2' })]);
        expect(v.holds.map((h) => h.code)).toEqual(['SALE_NOT_COSTED', 'COST_UNKNOWN']);
    });
});

describe('goods moved between warehouses', () => {
    it('take their cost along, and keep their layers under FIFO', () => {
        const fifo = policy({ method: 'FIFO' });
        const pool = held({
            method: 'FIFO', layerCount: 2, valueMinor: 80_000, quantity: u(10),
            layers: [
                { id: 'a', layerNo: 1, purchaseOrderLineId: 'po', acquiredDay: '2026-07-01', quantity: u(4), valueMinor: 20_000 },
                { id: 'b', layerNo: 2, purchaseOrderLineId: null, acquiredDay: '2026-07-05', quantity: u(6), valueMinor: 60_000 },
            ],
        });
        const v = new StockValuing(facts({ policies: [fifo], pools: [pool] }));
        v.valueFresh([line(1, 'TRANSFER_OUT', -6), line(2, 'TRANSFER_IN', 5, { warehouseId: 'x' }), line(3, 'TRANSFER_IN', 1, { warehouseId: 'x' }), line(4, 'CORRECTION', -1, { warehouseId: 'x' })]);
        expect(v.entries.map((e) => [e.effect, e.valueDeltaMinor])).toEqual([['TRANSFER_OUT', -40_000], ['TRANSFER_IN', 30_000], ['TRANSFER_IN', 10_000], ['COUNT_LOSS', -5_000]]);
        expect(v.entries[1].created.map((l) => [l.purchaseOrderLineId, l.acquiredDay])).toEqual([['po', '2026-07-01'], [null, '2026-07-05']]);
        expect(v.entries.slice(0, 3).flatMap((e) => e.lines.filter((l) => l.role === 'TRANSIT')).reduce((sum, l) => sum + l.amountMinor, 0)).toBe(0);
    });

    it('wait until what left is valued', () => {
        const v = new StockValuing(facts({ waitingPools: new Set([poolKey('w', 'i')]) }));
        v.valueFresh([line(1, 'TRANSFER_OUT', -6), line(2, 'TRANSFER_IN', 6, { warehouseId: 'x' })]);
        expect(v.holds.map((h) => h.code)).toEqual(['BEHIND', 'TRANSFER_NOT_COSTED']);
    });
});

describe('a count', () => {
    it('finds goods at the present average and loses them at it', () => {
        const v = new StockValuing(facts({ pools: [held()] }));
        v.valueFresh([line(1, 'CORRECTION', 1), line(2, 'CORRECTION', -2)]);
        expect(v.entries.map(accounts)).toEqual([{ '304': 6_000, '799': -6_000 }, { '304': -12_000, '699': 12_000 }]);
    });

    it('asks a person what found goods cost where there were none', () => {
        const v = new StockValuing(facts());
        v.valueFresh([line(1, 'CORRECTION', 1)]);
        expect(v.holds.map((h) => h.code)).toEqual(['COST_UNKNOWN']);
    });
});

describe('undoing', () => {
    it('a dispatch brings the goods back at exactly what they left at', () => {
        const v = new StockValuing(facts({ pools: [held()] }));
        v.valueFresh([line(1, 'DISPATCH', -4)]);
        v.valueFresh([line(3, 'CORRECTION', 4, { reversesLineId: 'm1', sourceLineId: 'so' })]);
        expect(accounts(v.entries[1])).toEqual({ '304': 24_000, '702': -24_000 });
        expect(v.entries[1]).toMatchObject({ effect: 'UNDO', undoesEntryId: v.entries[0].id, salesOrderLineId: 'so' });
        expect(state(v)).toEqual([u(10), 60_000]);
    });

    it('a receipt partly sold leaves what the stock cannot give back in the cost of sales', () => {
        const all = [line(1, 'RECEIPT', 10), line(3, 'CORRECTION', -10, { reversesLineId: 'm1', sourceLineId: 'po' })];
        const v = new StockValuing(facts({ pools: [held({ quantity: u(10), valueMinor: 20_000 })], orders: withOrder(all) }));
        v.valueFresh([all[0], line(2, 'DISPATCH', -10), all[1]]);
        expect(accounts(v.entries[2])).toEqual({ '304': -40_000, '401G': 60_000, '702': -20_000 });
        expect(state(v)).toEqual([BigInt(0), 0]);
    });

    it('something from before the opening count finds, loses or sends back the goods', () => {
        const back = line(9, 'CORRECTION', -5, { reversesLineId: 'old', sourceLineId: 'po' });
        const v = new StockValuing(facts({
            pools: [held()], orders: new Map([['po', order({ journal: [{ movementNumber: 1, lineNo: 1, quantity: u(10) }, { movementNumber: 9, lineNo: 1, quantity: u(-5) }] })]]),
        }));
        v.valueFresh([back, line(10, 'CORRECTION', 1, { reversesLineId: 'older', sourceLineId: 'so' })]);
        expect(v.entries.map((e) => [e.effect, accounts(e)])).toEqual([
            ['SUPPLIER_RETURN', { '304': -30_000, '401G': 30_000 }], ['COUNT_GAIN', { '304': 6_000, '799': -6_000 }],
        ]);
    });
});

describe('the day of an entry', () => {
    const pools = [held()];
    it('is the day it happened, or the first of the next open month', () => {
        const v = new StockValuing(facts({ pools, periods: [month('07', false), month('08')] }));
        v.valueFresh([line(1, 'DISPATCH', -1), line(2, 'DISPATCH', -1, { occurredDay: '2026-08-04' })]);
        expect(v.entries.map((e) => [e.occurredDay, e.entryDay])).toEqual([['2026-07-10', '2026-08-01'], ['2026-08-04', '2026-08-04']]);
    });

    it('moves on where later days would be left short', () => {
        const v = new StockValuing(facts({ pools: [held({ quantity: u(3), valueMinor: 18_000 })], tails: new Map([['pool', [{ day: '2026-07-20', quantityDelta: u(3), valueDeltaMinor: 18_000 }]]]) }));
        v.valueFresh([line(1, 'DISPATCH', -2)]);
        expect(v.entries[0].entryDay).toBe('2026-07-20');
    });

    it('holds a movement no open month can take, and refuses anything else', () => {
        const shut = facts({ pools: [held()], periods: [month('07', false)] });
        const v = new StockValuing(shut);
        v.valueFresh([line(1, 'DISPATCH', -1)]);
        expect(v.holds.map((h) => h.code)).toEqual(['NO_OPEN_MONTH']);
        expect(() => new StockValuing({ ...shut, pools: [held()] }).valueOnly({
            effect: 'WRITE_DOWN', warehouseId: 'w', itemId: 'i', occurredDay: '2026-07-10', stockMinor: -100, lines: [{ role: 'WRITE_DOWN', amountMinor: 100 }], refs: {},
        })).toThrow(NoOpenMonth);
    });
});

describe('a change of method', () => {
    it('is written before the first entry of the new policy, and moves no value', () => {
        const fifo = policy({ id: 'p2', revision: 2, method: 'FIFO', effectiveFrom: '2026-08-01' });
        const v = new StockValuing(facts({ policies: [policy(), fifo], pools: [held()] }));
        v.valueFresh([line(1, 'DISPATCH', -1), line(2, 'DISPATCH', -1, { occurredDay: '2026-08-02' }), line(3, 'DISPATCH', -1)]);
        expect(v.entries.map((e) => [e.effect, e.policyId, e.valueDeltaMinor])).toEqual([['ISSUE', 'p1', -6_000], ['METHOD_CHANGE', 'p2', 0], ['ISSUE', 'p2', -6_000], ['ISSUE', 'p2', -6_000]]);
        expect(v.poolOf('w', 'i')).toMatchObject({ method: 'FIFO', policyId: 'p2' });
        expect(v.poolOf('w', 'i')?.layers.map((l) => l.valueMinor)).toEqual([42_000]);
    });

    it('takes a class to its own policy, also one written before the general one, and never back', () => {
        const own = policy({ id: 'c1', revision: 2, costClassId: 'c', method: 'FIFO', effectiveFrom: '2026-08-01' });
        const general = policy({ id: 'p3', revision: 3, effectiveFrom: '2026-07-15' });
        const v = new StockValuing(facts({ policies: [policy(), own, general], classOfItem: new Map([['i', 'c']]), pools: [held()] }));
        v.valueFresh([line(1, 'DISPATCH', -1, { occurredDay: '2026-07-20' }), line(2, 'DISPATCH', -1, { occurredDay: '2026-08-02' }), line(3, 'DISPATCH', -1, { occurredDay: '2026-07-21' })]);
        expect(v.entries.map((e) => [e.effect, e.policyId])).toEqual([['METHOD_CHANGE', 'p3'], ['ISSUE', 'p3'], ['METHOD_CHANGE', 'c1'], ['ISSUE', 'c1'], ['ISSUE', 'c1']]);
    });

    it('does not move goods to another account by itself', () => {
        const other = policy({ id: 'p2', revision: 2, accounts: { ...ACCOUNTS, INVENTORY: '302' } });
        const v = new StockValuing(facts({ policies: [policy(), other], pools: [held()] }));
        v.valueFresh([line(1, 'DISPATCH', -1)]);
        expect(v.entries.map((e) => e.policyId)).toEqual(['p1']);
    });
});

describe('what waited', () => {
    const waiting = (l: StockLine, code: WaitingLine['code'], stated: WaitingLine['stated'] = null): WaitingLine => ({ ...l, holdId: `h-${l.lineId ?? 'open'}`, code, stated });
    const openingLine = line(0, 'RECEIPT', 10, { lineId: null, sourceKind: 'ACTIVATION', sourceLineId: null, occurredDay: '2026-07-01' });

    it('is valued in order once a person states the first cost', () => {
        const lines = [waiting(openingLine, 'OPENING_COST', { adjustmentLineId: 'adj', amountMinor: 60_000, otherAccount: '304O' }), waiting(line(1, 'DISPATCH', -4), 'BEHIND')];
        const v = new StockValuing(facts({ waitingPools: new Set([poolKey('w', 'i')]), waitingSources: new Map([['so', ['m1']]]) }));
        v.valueWaiting(lines, new Map([[poolKey('w', 'i'), 'h-open']]));
        expect(v.entries.map((e) => [e.effect, accounts(e)])).toEqual([['OPENING', { '304': 60_000, '304O': -60_000 }], ['ISSUE', { '304': -24_000, '702': 24_000 }]]);
        expect(v.entries[0]).toMatchObject({ adjustmentLineId: 'adj' });
        expect(v.entries[0].movementLineId).toBeUndefined();
        expect(v.cleared.map((c) => c.holdId)).toEqual(['h-open', 'h-m1']);
        expect(state(v)).toEqual([u(6), 36_000]);
    });

    it('stays behind a line that still waits, on this page or an earlier one', () => {
        const lines = [waiting(openingLine, 'OPENING_COST'), waiting(line(1, 'DISPATCH', -4), 'BEHIND')];
        const v = new StockValuing(facts());
        v.valueWaiting(lines, new Map([[poolKey('w', 'i'), 'h-open']]));
        v.valueWaiting([waiting(line(2, 'DISPATCH', -4), 'BEHIND')], new Map([[poolKey('w', 'i'), 'h-open']]));
        expect([v.entries, v.cleared, v.recoded]).toEqual([[], [], []]);
    });

    it('says what it waits for now', () => {
        const v = new StockValuing(facts());
        v.valueWaiting([waiting(line(1, 'CUSTOMER_RETURN', 1), 'BEHIND')], new Map([[poolKey('w', 'i'), 'h-m1']]));
        expect(v.recoded).toEqual([{ holdId: 'h-m1', code: 'COST_UNKNOWN' }]);
    });

    it.each([
        ['RECEIPT', 'RECEIPT', '401G'], ['CORRECTION', 'COUNT_GAIN', '799'], ['CUSTOMER_RETURN', 'CUSTOMER_RETURN', '702'],
    ] as const)('takes a stated cost for a %s against its own account', (kind, effect, account) => {
        const l = waiting(line(1, kind, 2), 'COST_UNKNOWN', { adjustmentLineId: 'adj', amountMinor: 500, otherAccount: null });
        const v = new StockValuing(facts());
        v.valueWaiting([l], new Map([[poolKey('w', 'i'), 'h-m1']]));
        expect(v.entries.map((e) => [e.effect, accounts(e)])).toEqual([[effect, { '304': 500, [account]: -500 }]]);
    });
});

describe('a late cost', () => {
    const late = (amountMinor: number, over: Partial<Parameters<StockValuing['lateCost']>[0]> = {}) => ({
        effect: 'LANDED_COST' as const, warehouseId: 'w', itemId: 'i', movedTo: [], received: u(10), amountMinor, occurredDay: '2026-07-20', purchaseOrderLineId: 'po',
        from: { role: 'OTHER' as const, accountCode: '401F' }, refs: { adjustmentLineId: 'adj' }, ...over,
    });

    it('goes on what is still here and is a cost of what was sold', () => {
        const v = new StockValuing(facts({ pools: [held({ quantity: u(6), valueMinor: 36_000 })] }));
        const made = v.lateCost(late(5_000));
        expect(made.map(accounts)).toEqual([{ '304': 3_000, '702': 2_000, '401F': -5_000 }]);
        expect(state(v)).toEqual([u(6), 39_000]);
    });

    it('follows goods to another warehouse', () => {
        const v = new StockValuing(facts({ pools: [held({ quantity: u(2), valueMinor: 12_000 }), held({ id: 'p2', warehouseId: 'x', quantity: u(3), valueMinor: 18_000 })] }));
        const made = v.lateCost(late(1_000, { movedTo: ['x', 'never'] }));
        expect(made.map((e) => [e.warehouseId, accounts(e)])).toEqual([['x', { '304': 300, '401F': -300 }], ['w', { '304': 200, '702': 500, '401F': -700 }]]);
    });

    it('never takes a pool below nothing', () => {
        const v = new StockValuing(facts({ pools: [held({ quantity: u(6), valueMinor: 1_000 })] }));
        const made = v.lateCost(late(-5_000, { effect: 'BILL_VARIANCE', from: { role: 'RECEIVED' } }));
        expect(made.map(accounts)).toEqual([{ '304': -1_000, '702': -4_000, '401G': 5_000 }]);
    });

    it('is all a cost of sales where nothing is left', () => {
        const v = new StockValuing(facts({ pools: [held({ quantity: BigInt(0), valueMinor: 0 })] }));
        expect(v.lateCost(late(700)).map(accounts)).toEqual([{ '702': 700, '401F': -700 }]);
    });
});

describe('value alone', () => {
    it('writes stock down, keeps how much, and moves a bill without touching the stock', () => {
        const v = new StockValuing(facts({ pools: [held()] }));
        v.valueOnly({ effect: 'WRITE_DOWN', warehouseId: 'w', itemId: 'i', occurredDay: '2026-07-20', stockMinor: -10_000, lines: [{ role: 'WRITE_DOWN', amountMinor: 10_000 }], refs: { adjustmentLineId: 'a' } });
        v.valueOnly({ effect: 'BILL_CLEARING', warehouseId: 'w', itemId: 'i', occurredDay: '2026-07-20', stockMinor: 0, lines: [{ role: 'RECEIVED', amountMinor: 60_000 }, { role: 'OTHER', accountCode: '602', amountMinor: -60_000 }], refs: { billMatchLineId: 'b' } });
        expect(v.entries.map(accounts)).toEqual([{ '304': -10_000, '698': 10_000 }, { '401G': 60_000, '602': -60_000 }]);
        expect(v.poolOf('w', 'i')).toMatchObject({ valueMinor: 50_000, writtenDownMinor: 10_000 });
    });
});
