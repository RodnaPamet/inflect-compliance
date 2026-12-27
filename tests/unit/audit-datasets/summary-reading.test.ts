/** How the summaries of imported client data are read (Infleqt Audit 6d). Pure. */
import { DATASET_KINDS } from '@/lib/audit-datasets/kinds';
import { closingAt, figure, hasSeveralUnits, mayBeAdded, unitValueIn, type ItemMonth } from '@/lib/audit-datasets/summary-reading';
import { SUMMARY_COLUMNS, figuresOf, isSummedByMonth } from '@/lib/audit-datasets/summaries';

const month = (of: string, figures: Partial<ItemMonth> = {}): ItemMonth =>
    ({ ...Object.fromEntries(SUMMARY_COLUMNS.map((column) => [column, column === 'rowCount' ? 0 : null])), latestUnitValue: null, latestUnitValueOn: null, ...figures, month: of }) as ItemMonth;

describe('a figure', () => {
    it('is whole only when every line is in it', () => {
        expect(figure('100', 2, 2)).toEqual({ value: '100', whole: true });
        // Two sales, one with a cost: 30 is not what they cost.
        expect(figure('30', 1, 2)).toEqual({ value: '30', whole: false });
    });

    it('of no line, or with nothing in it, is never whole and never zero', () => {
        expect(figure(null, 0, 0)).toEqual({ value: null, whole: false });
        expect(figure(null, 0, 3)).toEqual({ value: null, whole: false });
        expect(figure('0', 0, 0).whole).toBe(false);
        expect(figure('5', null, 3).whole).toBe(false);
    });
});

describe('the closing of a month', () => {
    const months = [
        month('2025-01', { openingRows: 1, openingQuantity: '10', openingValue: '20', openingValueRows: 1 }),
        month('2025-03', { rowCount: 2, quantityRows: 2, valueRows: 2, quantityIn: '0.1', quantityOut: '0.3', valueIn: '0.2', valueOut: '0.6', lastOn: '2025-03-31' }),
        month('2025-07', { rowCount: 0, quantityRows: 0, valueRows: 0, openingRows: 0, openingValueRows: 0, transferRows: 2, transferQuantity: '0', transferValue: '0' }),
        month('2026-01', { rowCount: 1, quantityRows: 1, valueRows: 0, quantityIn: '5', lastOn: '2026-01-02' }),
    ];

    it('is what was there, came in and went out by then, to the last digit', () => {
        expect(closingAt(months, '2025-12')).toEqual({ quantity: { value: '9.8', whole: true }, value: { value: '19.6', whole: true }, lastMovementOn: '2025-03-31' });
        expect(closingAt(months, '2025-01')).toEqual({ quantity: { value: '10', whole: true }, value: { value: '20', whole: true }, lastMovementOn: null });
    });

    it('is not whole in value once a line without a cost is in it', () => {
        expect(closingAt(months, '2026-01')).toEqual({ quantity: { value: '14.8', whole: true }, value: { value: '19.6', whole: false }, lastMovementOn: '2026-01-02' });
    });

    it('is nothing, not zero, for an item that has no movement yet or was only moved inside', () => {
        expect(closingAt(months, '2024-12')).toBeNull();
        expect(closingAt([months[2]!], '2025-12')).toBeNull();
        expect(closingAt([], '2025-12')).toBeNull();
    });
});

describe('the cost of one piece in a month', () => {
    const months = [month('2025-05', { latestUnitValue: '3', latestUnitValueOn: '2025-05-20' }), month('2025-02', { latestUnitValue: '2', latestUnitValueOn: '2025-02-10' }), month('2025-06')];

    it('is that month’s last one, and otherwise the one before it, which is said', () => {
        expect(unitValueIn(months, '2025-05')).toEqual({ value: '3', on: '2025-05-20', ofAnEarlierMonth: false });
        expect(unitValueIn(months, '2025-06')).toEqual({ value: '3', on: '2025-05-20', ofAnEarlierMonth: true });
        expect(unitValueIn(months, '2025-04')).toEqual({ value: '2', on: '2025-02-10', ofAnEarlierMonth: true });
        // Never one that came later.
        expect(unitValueIn(months, '2025-01')).toBeNull();
    });
});

describe('what may not be added', () => {
    it('is an item in two units', () => {
        expect([hasSeveralUnits({ unitVariants: 2 }), hasSeveralUnits({ unitVariants: 1 }), hasSeveralUnits({ unitVariants: 0 })]).toEqual([true, false, false]);
    });

    it('is two datasets whose days meet, or that have none', () => {
        const of = (firstOn: string | null, lastOn: string | null) => ({ firstOn, lastOn });
        expect(mayBeAdded(of('2025-01-01', '2025-06-30'), of('2025-07-01', '2025-12-31'))).toBe(true);
        expect(mayBeAdded(of('2025-07-01', '2025-12-31'), of('2025-01-01', '2025-06-30'))).toBe(true);
        expect(mayBeAdded(of('2025-01-01', '2025-06-30'), of('2025-06-30', '2025-12-31'))).toBe(false);
        expect(mayBeAdded(of('2025-01-01', '2025-12-31'), of('2025-03-01', '2025-03-31'))).toBe(false);
        expect(mayBeAdded(of(null, null), of('2025-03-01', '2025-03-31'))).toBe(false);
    });
});

describe('the figures of a kind', () => {
    it('are those of its table in the design, and no others', () => {
        const has = Object.fromEntries(DATASET_KINDS.map((kind) => [kind, SUMMARY_COLUMNS.filter((column) => figuresOf(kind).columns[column] !== null)]));
        const quantity = ['rowCount', 'quantity', 'quantityRows', 'value', 'valueRows'];
        expect(has).toEqual({
            STOCK_LIST: quantity,
            STOCK_MOVEMENTS: [
                ...quantity, 'quantityIn', 'quantityOut', 'valueIn', 'valueOut', 'openingRows', 'openingQuantity', 'openingValue', 'openingValueRows',
                'transferRows', 'transferQuantity', 'transferValue', 'firstOn', 'lastOn', 'lastInOn', 'lastOutOn',
            ],
            SALES_LINES: [...quantity, 'costValue', 'costRows', 'firstOn', 'lastOn', 'lastOutOn'],
            PURCHASE_COSTS: [...quantity, 'firstOn', 'lastOn', 'lastInOn'],
            PRICE_LIST: ['rowCount'],
        });
        expect(DATASET_KINDS.filter(isSummedByMonth)).toEqual(['STOCK_MOVEMENTS', 'SALES_LINES', 'PURCHASE_COSTS']);
        expect(figuresOf('STOCK_LIST').latest).toBeNull();
    });
});
