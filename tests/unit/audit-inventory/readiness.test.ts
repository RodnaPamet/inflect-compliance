/** What an audit's data is enough for (Infleqt Audit 7a): each piece of the work names the nearest thing it lacks. */
import { INVENTORY_PROCEDURES, inventoryReadiness, whyNoItems, whyNoStockList, type DatasetFacts, type InventoryProcedure, type StockListFacts } from '@/lib/audit-datasets/column-uses';
import { INVENTORY_ASKS, askFor, isInventoryAsk } from '@/lib/audit-inventory/asks';

const DAY = '2025-12-31';
const list = (over: Partial<StockListFacts> = {}): StockListFacts => ({
    id: 'l', kind: 'STOCK_LIST', status: 'COMPLETE', summaryStatus: 'READY', linesRemoved: false, presentColumns: ['itemCode', 'quantity', 'unitCost', 'warehouse'], periodStart: null, periodEnd: DAY, hasValue: true, ...over,
});
const movements = (over: Partial<DatasetFacts> = {}): DatasetFacts => ({
    id: 'm', kind: 'STOCK_MOVEMENTS', status: 'COMPLETE', summaryStatus: 'READY', linesRemoved: false, presentColumns: ['itemCode', 'onDate', 'docNo'], periodStart: '2025-01-01', periodEnd: '2026-01-31', ...over,
});
const prices = (over: Partial<DatasetFacts> = {}) => movements({ id: 'p', kind: 'PRICE_LIST', periodStart: null, periodEnd: DAY, ...over });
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
});

it('valuation takes any of the three to compare with, or the list’s own price against its amount', () => {
    expect(why('VALUATION', list())).toBe('NO_PRICE_TO_COMPARE');
    for (const kind of ['PRICE_LIST', 'SALES_LINES', 'PURCHASE_COSTS'] as const) expect(why('VALUATION', list(), [prices({ kind })])).toBeNull();
    const both = list({ presentColumns: ['itemCode', 'quantity', 'unitCost', 'amount'] });
    expect(why('VALUATION', both)).toBeNull();
    // That is worked out from the rows.
    expect(why('VALUATION', { ...both, linesRemoved: true })).toBe('NO_PRICE_TO_COMPARE');
    expect(why('VALUATION', list(), [prices({ linesRemoved: true })])).toBe('DATASET_LINES_REMOVED');
    expect(why('VALUATION', list(), [prices({ status: 'LOADING' })])).toBe('DATASET_NOT_COMPLETE');
    expect(why('VALUATION', list({ hasValue: false }), [prices()])).toBe('STOCK_VALUE_MISSING');
});

it('slow-moving stock takes movements up to the day, or the list’s own dates, which stay when its rows go', () => {
    expect(why('SLOW_MOVING', list(), [movements({ periodEnd: DAY })])).toBeNull();
    expect(why('SLOW_MOVING', list(), [movements({ periodEnd: '2025-12-30' })])).toBe('PERIOD_NOT_COVERED');
    const dated = list({ presentColumns: ['itemCode', 'quantity', 'lastMovementOn'] });
    expect([why('SLOW_MOVING', dated), why('SLOW_MOVING', { ...dated, linesRemoved: true })]).toEqual([null, null]);
});

it('cut-off takes rows with document numbers on one side of the day or the other', () => {
    expect(why('CUT_OFF', list(), [movements()])).toBeNull();
    expect(why('CUT_OFF', list(), [movements({ periodStart: '2026-01-01' })])).toBeNull();
    expect(why('CUT_OFF', list(), [movements({ periodStart: '2026-01-02' })])).toBe('PERIOD_NOT_COVERED');
    expect(why('CUT_OFF', list(), [movements({ presentColumns: ['itemCode'] })])).toBe('DOCUMENT_NUMBER_MISSING');
    // One of two will do.
    expect(why('CUT_OFF', list(), [movements({ presentColumns: ['itemCode'] }), movements({ id: 'n' })])).toBeNull();
});

it('a count says in which ways it cannot be drawn', () => {
    const count = (l: StockListFacts) => inventoryReadiness(l, [])[0]!;
    expect(count(list())).toEqual({ procedure: 'COUNT', why: null, without: [] });
    expect(count(list({ hasValue: false, presentColumns: [] })).without).toEqual(['STOCK_VALUE_MISSING', 'NO_PLACE_COLUMN']);
    expect(count(list({ linesRemoved: true, hasValue: false }))).toEqual({ procedure: 'COUNT', why: 'DATASET_LINES_REMOVED', without: [] });
});

it('the client can be asked for whatever a file would bring, and only by the words of the list', () => {
    expect(askFor('NO_STOCK_LIST', 'COUNT')).toBe('STOCK_LIST');
    // Another file does not hurry an import.
    expect([askFor('DATASET_NOT_COMPLETE', 'COUNT'), askFor('DATASET_NOT_SUMMARISED', 'COUNT')]).toEqual([null, null]);
    expect(INVENTORY_ASKS.every(isInventoryAsk)).toBe(true);
    expect(['', 'constructor', '../x', undefined, ['STOCK_LIST']].filter(isInventoryAsk)).toEqual([]);
});
