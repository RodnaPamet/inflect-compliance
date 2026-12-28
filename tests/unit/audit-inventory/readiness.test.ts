/** What an audit's data is enough for (Infleqt Audit 7a): each piece of the work names the nearest thing it lacks. */
import { INVENTORY_PROCEDURES, filledColumns, inventoryReadiness, whyNoItems, whyNoStockList, type DatasetFacts, type InventoryProcedure, type StockListFacts } from '@/lib/audit-datasets/column-uses';
import { INVENTORY_ASKS, askFor, isInventoryAsk } from '@/lib/audit-inventory/asks';

const DAY = '2025-12-31';
const list = (over: Partial<StockListFacts> = {}): StockListFacts => ({
    id: 'l', kind: 'STOCK_LIST', status: 'COMPLETE', summaryStatus: 'READY', summaryGivenUp: false, linesRemoved: false, filledColumns: ['itemCode', 'quantity', 'unitCost', 'warehouse'], periodStart: null, periodEnd: DAY, hasValue: true, ...over,
});
const movements = (over: Partial<DatasetFacts> = {}): DatasetFacts => ({
    id: 'm', kind: 'STOCK_MOVEMENTS', status: 'COMPLETE', summaryStatus: 'READY', summaryGivenUp: false, linesRemoved: false, filledColumns: ['itemCode', 'onDate', 'docNo'], periodStart: '2025-01-01', periodEnd: '2026-01-31', ...over,
});
const prices = (over: Partial<DatasetFacts> = {}) => movements({ id: 'p', kind: 'PRICE_LIST', periodStart: null, periodEnd: DAY, ...over });
const without = (procedure: InventoryProcedure, l: StockListFacts | null, others: DatasetFacts[] = []) => inventoryReadiness(l, others).find((r) => r.procedure === procedure)!.without;
const why = (procedure: InventoryProcedure, l: StockListFacts | null, others: DatasetFacts[] = []) => inventoryReadiness(l, others).find((r) => r.procedure === procedure)!.why;

it('nothing is ready without a list, and one on its way is said to be', () => {
    expect(inventoryReadiness(null, []).map((r) => r.why)).toEqual(INVENTORY_PROCEDURES.map(() => 'NO_STOCK_LIST'));
    expect(whyNoStockList([list({ status: 'LOADING' })])).toBe('DATASET_NOT_COMPLETE');
    expect(whyNoStockList([list({ status: 'FAILED' }), movements({ status: 'LOADING' })])).toBe('NO_STOCK_LIST');
});

it('the items of a list are read when it is complete and added up', () => {
    expect([whyNoItems(list()), whyNoItems(movements()), whyNoItems(list({ status: 'LOADING' })), whyNoItems(list({ summaryStatus: 'PENDING' })), whyNoItems(list({ summaryStatus: 'FAILED' }))]).toEqual([
        null, 'NOT_A_STOCK_LIST', 'DATASET_NOT_COMPLETE', 'DATASET_NOT_SUMMARISED', 'DATASET_NOT_SUMMARISED',
    ]);
    // One that nothing tries again is not on its way.
    expect(inventoryReadiness(list({ summaryStatus: 'FAILED', summaryGivenUp: true }), []).map((r) => r.why)).toEqual(INVENTORY_PROCEDURES.map(() => 'DATASET_SUMMARY_FAILED'));
});

it('valuation takes any of the three to compare with, or the list’s own price against its amount', () => {
    expect(why('VALUATION', list())).toBe('NO_PRICE_TO_COMPARE');
    for (const kind of ['PRICE_LIST', 'SALES_LINES', 'PURCHASE_COSTS'] as const) expect(why('VALUATION', list(), [prices({ kind })])).toBeNull();
    const both = list({ filledColumns: ['itemCode', 'quantity', 'unitCost', 'amount'] });
    expect(why('VALUATION', both)).toBeNull();
    // But that says nothing of what the goods can be sold for.
    expect([without('VALUATION', both), without('VALUATION', both, [prices()]), without('VALUATION', list(), [prices()])]).toEqual([['NO_PRICE_TO_COMPARE'], [], []]);
    // That is worked out from the rows.
    expect(why('VALUATION', { ...both, linesRemoved: true })).toBe('NO_PRICE_TO_COMPARE');
    expect(why('VALUATION', list(), [prices({ linesRemoved: true })])).toBe('DATASET_LINES_REMOVED');
    expect(why('VALUATION', list(), [prices({ status: 'LOADING' })])).toBe('DATASET_NOT_COMPLETE');
    expect(why('VALUATION', list({ hasValue: false }), [prices()])).toBe('STOCK_VALUE_MISSING');
});

it('slow-moving stock takes movements up to the day, or the list’s own dates, which stay when its rows go', () => {
    expect(why('SLOW_MOVING', list(), [movements({ periodEnd: DAY })])).toBeNull();
    expect(why('SLOW_MOVING', list(), [movements({ periodEnd: '2025-12-30' })])).toBe('PERIOD_NOT_COVERED');
    const dated = list({ filledColumns: ['itemCode', 'quantity', 'lastMovementOn'] });
    expect([why('SLOW_MOVING', dated), why('SLOW_MOVING', { ...dated, linesRemoved: true })]).toEqual([null, null]);
});

it('slow-moving stock says when the movements are too short to tell what was not issued for a year', () => {
    const says = (...files: Partial<DatasetFacts>[]) => without('SLOW_MOVING', list(), files.map((file, i) => movements({ id: `m${i}`, periodEnd: DAY, ...file })));
    // A calendar year is enough: what is in none of its rows last moved 365 days ago at least.
    expect(says({ periodStart: '2025-01-01' })).toEqual([]);
    expect(says({ periodStart: '2025-01-02' })).toEqual(['MOVEMENTS_UNDER_A_YEAR']);
    expect(says({ periodStart: DAY })).toEqual(['MOVEMENTS_UNDER_A_YEAR']);
    // A file a quarter, and the same with one of them missing, removed or not there yet.
    const [q1, q2, q3, q4] = [{ periodStart: '2025-01-01', periodEnd: '2025-03-31' }, { periodStart: '2025-04-01', periodEnd: '2025-06-30' }, { periodStart: '2025-07-01', periodEnd: '2025-09-30' }, { periodStart: '2025-10-01' }];
    expect(says(q4, q2, q1, q3)).toEqual([]);
    expect(says(q4, q3, q1)).toEqual(['MOVEMENTS_UNDER_A_YEAR']);
    expect(says(q4, q3, { ...q2, linesRemoved: true }, q1)).toEqual(['MOVEMENTS_UNDER_A_YEAR']);
    expect(says(q4, q3, { ...q2, status: 'LOADING' }, q1)).toEqual(['MOVEMENTS_UNDER_A_YEAR']);
    // The list's own dates go back as far as they go.
    expect(without('SLOW_MOVING', list({ filledColumns: ['lastMovementOn'] }), [])).toEqual([]);
});

it('a column that is blank from top to bottom is not there', () => {
    expect(filledColumns(['itemCode', 'warehouse', 'lastMovementOn', 'unit'], { itemCode: 0, warehouse: 3, lastMovementOn: 2 }, 3)).toEqual(['itemCode', 'lastMovementOn', 'unit']);
    // One imported before they were counted keeps what it had.
    expect(filledColumns(['warehouse'], null, 3)).toEqual(['warehouse']);
});

it('cut-off takes rows with document numbers on one side of the day or the other', () => {
    expect(why('CUT_OFF', list(), [movements()])).toBeNull();
    expect(why('CUT_OFF', list(), [movements({ periodStart: '2026-01-01' })])).toBeNull();
    expect(why('CUT_OFF', list(), [movements({ periodStart: '2026-01-02' })])).toBe('PERIOD_NOT_COVERED');
    expect(why('CUT_OFF', list(), [movements({ filledColumns: ['itemCode'] })])).toBe('DOCUMENT_NUMBER_MISSING');
    // One of two will do.
    expect(why('CUT_OFF', list(), [movements({ filledColumns: ['itemCode'] }), movements({ id: 'n' })])).toBeNull();
});

it('a count says in which ways it cannot be drawn', () => {
    const count = (l: StockListFacts) => inventoryReadiness(l, [])[0]!;
    expect(count(list())).toEqual({ procedure: 'COUNT', why: null, without: [] });
    expect(count(list({ hasValue: false, filledColumns: [] })).without).toEqual(['STOCK_VALUE_MISSING', 'NO_PLACE_COLUMN']);
    expect(count(list({ linesRemoved: true, hasValue: false }))).toEqual({ procedure: 'COUNT', why: 'DATASET_LINES_REMOVED', without: [] });
});

it('the client can be asked for whatever a file would bring, and only by the words of the list', () => {
    expect(askFor('NO_STOCK_LIST', 'COUNT')).toBe('STOCK_LIST');
    expect([askFor('NO_PRICE_TO_COMPARE', 'VALUATION'), askFor('MOVEMENTS_UNDER_A_YEAR', 'SLOW_MOVING'), askFor('DATASET_SUMMARY_FAILED', 'COUNT')]).toEqual(['PRICES', 'MOVEMENTS', null]);
    // Another file does not hurry an import.
    expect([askFor('DATASET_NOT_COMPLETE', 'COUNT'), askFor('DATASET_NOT_SUMMARISED', 'COUNT')]).toEqual([null, null]);
    expect(INVENTORY_ASKS.every(isInventoryAsk)).toBe(true);
    expect(['', 'constructor', '../x', undefined, ['STOCK_LIST']].filter(isInventoryAsk)).toEqual([]);
});
