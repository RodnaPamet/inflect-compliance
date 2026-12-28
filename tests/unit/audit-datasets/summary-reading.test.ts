/** How the summaries of imported client data are read (Infleqt Audit 6d). Pure. */
import { DATASET_KINDS } from '@/lib/audit-datasets/kinds';
import { closingAt, figure, hasSeveralUnits, unitValueIn, whyNotAdded, type ItemMonth, type ItemMonths, type SummarisedDataset } from '@/lib/audit-datasets/summary-reading';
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

/** A year of movements in euro, with what was there before it. */
const DATASET: SummarisedDataset = { kind: 'STOCK_MOVEMENTS', periodStart: '2025-01-01', periodEnd: '2026-01-31', firstOn: '2025-01-01', lastOn: '2026-01-10', currency: 'EUR', vatBasis: null, opens: true };
const part = (months: ItemMonth[], dataset: Partial<SummarisedDataset> = {}, unit: Partial<Pick<ItemMonths, 'unitKey' | 'unitVariants'>> = {}): ItemMonths => ({
    dataset: { ...DATASET, ...dataset }, unitKey: 'бр', unitVariants: 1, ...unit, months,
});
const found = <T>(read: { why: unknown; found?: T }) => {
    expect(read.why).toBeNull();
    return read.found as T;
};
const opening = (of: string, quantity: string, value: string) => month(of, { openingRows: 1, openingQuantity: quantity, openingValue: value, openingValueRows: 1 });
const moved = (of: string, on: string, came: string, went: string) =>
    month(of, { rowCount: 2, quantityRows: 2, valueRows: 2, quantityIn: came, quantityOut: went, valueIn: came, valueOut: went, lastOn: on });

describe('the closing of a month', () => {
    const months = [
        opening('2025-01', '10', '20'),
        month('2025-03', { rowCount: 2, quantityRows: 2, valueRows: 2, quantityIn: '0.1', quantityOut: '0.3', valueIn: '0.2', valueOut: '0.6', lastOn: '2025-03-31' }),
        month('2025-07', { rowCount: 0, quantityRows: 0, valueRows: 0, openingRows: 0, openingValueRows: 0, transferRows: 2, transferQuantity: '0', transferValue: '0' }),
        month('2026-01', { rowCount: 1, quantityRows: 1, valueRows: 0, quantityIn: '5', lastOn: '2026-01-02' }),
    ];
    const at = (of: string) => found(closingAt([part(months)], of));

    it('is what was there, came in and went out by then, to the last digit', () => {
        expect(at('2025-12')).toEqual({ quantity: { value: '9.8', whole: true }, value: { value: '19.6', whole: true }, lastMovementOn: '2025-03-31', fromOpening: true, dataEndsOn: '2026-01-10' });
        expect(at('2025-01')).toMatchObject({ quantity: { value: '10', whole: true }, value: { value: '20', whole: true }, lastMovementOn: null });
    });

    it('is not whole in value once a line without a cost is in it', () => {
        expect(at('2026-01')).toMatchObject({ quantity: { value: '14.8', whole: true }, value: { value: '19.6', whole: false }, lastMovementOn: '2026-01-02' });
    });

    it('is nothing, not zero, for an item that has no movement yet or was only moved inside', () => {
        expect(closingAt([part([months[3]!])], '2025-12')).toEqual({ why: null, found: null });
        expect(closingAt([part([months[2]!])], '2025-12')).toEqual({ why: null, found: null });
        expect(closingAt([part([])], '2025-12')).toEqual({ why: null, found: null });
    });

    it('is refused for a month the data does not reach, and never the last balance there is', () => {
        expect(closingAt([part(months)], '2026-02')).toEqual({ why: 'PERIOD_NOT_COVERED' });
        expect(closingAt([part(months)], '2024-12')).toEqual({ why: 'PERIOD_NOT_COVERED' });
        expect(closingAt([], '2025-12')).toEqual({ why: 'PERIOD_NOT_COVERED' });
        // To the middle of the month is not to its end.
        expect(closingAt([part(months, { periodEnd: '2025-12-15', lastOn: '2025-12-15' })], '2025-12')).toEqual({ why: 'PERIOD_NOT_COVERED' });
        expect(closingAt([part(months, { periodEnd: '2025-12-31', lastOn: '2025-10-02' })], '2025-12')).toMatchObject({ why: null, found: { dataEndsOn: '2025-10-02' } });
    });

    it('counts an opening balance of the day before the period, which is that day’s closing too', () => {
        const early = [part([opening('2024-12', '10', '20'), months[1]!], { firstOn: '2024-12-31' })];
        expect(found(closingAt(early, '2024-12'))).toMatchObject({ quantity: { value: '10' } });
        expect(found(closingAt(early, '2025-12'))).toMatchObject({ quantity: { value: '9.8', whole: true } });
    });

    it('says when nobody stated what was there before', () => {
        expect(found(closingAt([part([months[1]!], { opens: false })], '2025-12'))).toMatchObject({ quantity: { value: '-0.2' }, fromOpening: false });
    });

    it('has no quantity for an item in several units, and still its value', () => {
        expect(found(closingAt([part(months, {}, { unitVariants: 2 })], '2025-12'))).toMatchObject({ quantity: { value: null, whole: false }, value: { value: '19.6', whole: true } });
    });

    it('is of movements only', () => {
        expect(closingAt([part(months, { kind: 'SALES_LINES' })], '2025-12')).toEqual({ why: 'DATASETS_NOT_ALIKE' });
    });
});

describe('two files that follow one another', () => {
    const FIRST = { periodStart: '2025-01-01', periodEnd: '2025-06-30', firstOn: '2025-01-01', lastOn: '2025-06-10' };
    const SECOND = { periodStart: '2025-07-01', periodEnd: '2025-12-31', firstOn: '2025-07-01', lastOn: '2025-07-20', opens: false };
    // 100 opening, 50 in, 30 out: 120. Then 5 in.
    const first = part([opening('2025-01', '100', '200'), moved('2025-06', '2025-06-10', '50', '30')], FIRST);
    const second = part([month('2025-07', { rowCount: 1, quantityRows: 1, valueRows: 1, quantityIn: '5', valueIn: '10', lastOn: '2025-07-20' })], SECOND);
    // The same, as a client exports it: it starts from the 120.
    const reopened = part([{ ...second.months[0]!, openingRows: 1, openingQuantity: '120', openingValue: '240', openingValueRows: 1 }], { ...SECOND, opens: true });

    it('are added, in whichever order they are given', () => {
        for (const both of [[first, second], [second, first]]) {
            expect(found(closingAt(both, '2025-12'))).toMatchObject({ quantity: { value: '125', whole: true }, lastMovementOn: '2025-07-20', dataEndsOn: '2025-07-20' });
            // The second says nothing of June, so June is the first one's alone.
            expect(found(closingAt(both, '2025-06'))).toMatchObject({ quantity: { value: '120', whole: true }, dataEndsOn: '2025-06-10' });
        }
    });

    it('are not added when the second starts from its own opening balance: that would count the first twice', () => {
        expect(whyNotAdded([first.dataset, reopened.dataset])).toBe('DATASET_OPENS_AGAIN');
        expect(whyNotAdded([reopened.dataset, first.dataset])).toBe('DATASET_OPENS_AGAIN');
        expect(closingAt([first, reopened], '2025-12')).toEqual({ why: 'DATASET_OPENS_AGAIN' });
        // Nor for an item the second has no opening for: it says that there was none of it.
        expect(closingAt([first, { ...second, dataset: reopened.dataset }], '2025-12')).toEqual({ why: 'DATASET_OPENS_AGAIN' });
        // The second alone has the right answer, and before it begins, so has the first.
        expect(found(closingAt([reopened], '2025-12'))).toMatchObject({ quantity: { value: '125', whole: true } });
        expect(found(closingAt([first, reopened], '2025-06'))).toMatchObject({ quantity: { value: '120' } });
    });

    it('nor is one file with an opening balance for every month', () => {
        expect(closingAt([part([opening('2025-01', '100', '200'), moved('2025-02', '2025-02-03', '50', '30'), opening('2025-03', '120', '240')])], '2025-12')).toEqual({ why: 'DATASET_OPENS_AGAIN' });
        // Two on the way in, one for each warehouse, are one opening.
        expect(found(closingAt([part([month('2025-01', { openingRows: 2, openingQuantity: '7', openingValue: '7', openingValueRows: 2 })])], '2025-12'))).toMatchObject({ quantity: { value: '7' } });
    });

    it('are not read over a gap between them', () => {
        expect(closingAt([first, { ...second, dataset: { ...second.dataset, periodStart: '2025-07-02' } }], '2025-12')).toEqual({ why: 'PERIOD_NOT_COVERED' });
    });

    it('have one item in several units when one counts pieces and the other boxes', () => {
        const boxes = { ...second, unitKey: 'кутия' };
        expect(hasSeveralUnits([first, boxes])).toBe(true);
        expect(found(closingAt([first, boxes], '2025-12'))).toMatchObject({ quantity: { value: null, whole: false }, value: { value: '230', whole: true } });
        // A file that names no unit does not contradict one that does.
        expect(hasSeveralUnits([first, { ...second, unitKey: null, unitVariants: 0 }])).toBe(false);
    });
});

describe('the cost of one piece in a month', () => {
    const months = [month('2025-05', { latestUnitValue: '3', latestUnitValueOn: '2025-05-20' }), month('2025-02', { latestUnitValue: '2', latestUnitValueOn: '2025-02-10' }), month('2025-06')];
    const at = (of: string) => found(unitValueIn([part(months, { kind: 'PURCHASE_COSTS', opens: false })], of));

    it('is that month’s last one, and otherwise the one before it, which is said', () => {
        expect(at('2025-05')).toEqual({ value: '3', on: '2025-05-20', ofAnEarlierMonth: false });
        expect(at('2025-06')).toEqual({ value: '3', on: '2025-05-20', ofAnEarlierMonth: true });
        expect(at('2025-04')).toEqual({ value: '2', on: '2025-02-10', ofAnEarlierMonth: true });
        // Never one that came later.
        expect(at('2025-01')).toBeNull();
    });

    it('is the later day’s when two files share the month, in whichever order they are given', () => {
        const cost = (value: string, on: string, over: Partial<SummarisedDataset>) => part([month('2025-06', { latestUnitValue: value, latestUnitValueOn: on })], { kind: 'PURCHASE_COSTS', opens: false, ...over });
        const early = cost('2', '2025-06-05', { periodEnd: '2025-06-15', lastOn: '2025-06-05' });
        const late = cost('9', '2025-06-25', { periodStart: '2025-06-16', firstOn: '2025-06-25', lastOn: '2025-06-25' });
        for (const both of [[early, late], [late, early]]) expect(unitValueIn(both, '2025-06')).toEqual({ why: null, found: { value: '9', on: '2025-06-25', ofAnEarlierMonth: false } });
        // Two currencies have no last cost between them, nor have a piece and a box.
        expect(unitValueIn([early, { ...late, dataset: { ...late.dataset, currency: 'BGN' } }], '2025-06')).toEqual({ why: 'CURRENCIES_DIFFER' });
        expect(unitValueIn([early, { ...late, unitKey: 'кутия' }], '2025-06')).toEqual({ why: 'ITEM_HAS_SEVERAL_UNITS' });
    });

    it('does not mind a second opening balance, which is no purchase', () => {
        const late = part([month('2025-07', { latestUnitValue: '4', latestUnitValueOn: '2025-07-02' })], { periodStart: '2025-07-01', firstOn: '2025-07-01', lastOn: '2025-07-31' });
        expect(found(unitValueIn([part(months, { periodEnd: '2025-06-30', lastOn: '2025-06-30' }), late], '2025-07'))).toMatchObject({ value: '4' });
    });
});

describe('what may not be added', () => {
    it('is an item in two units', () => {
        const of = (unitVariants: number) => hasSeveralUnits([{ unitVariants, unitKey: unitVariants ? 'бр' : null }]);
        expect([of(2), of(1), of(0)]).toEqual([true, false, false]);
    });

    it('is two datasets whose days meet, that have none, or that are not alike', () => {
        const of = (firstOn: string | null, lastOn: string | null, over: Partial<SummarisedDataset> = {}): SummarisedDataset => ({ ...DATASET, opens: false, firstOn, lastOn, ...over });
        const half = of('2025-01-01', '2025-06-30');
        expect(whyNotAdded([half])).toBeNull();
        expect(whyNotAdded([half, of('2025-07-01', '2025-12-31')])).toBeNull();
        expect(whyNotAdded([of('2025-07-01', '2025-12-31'), half])).toBeNull();
        expect(whyNotAdded([half, of('2025-06-30', '2025-12-31')])).toBe('DATASETS_OVERLAP');
        expect(whyNotAdded([of('2025-01-01', '2025-12-31'), of('2025-03-01', '2025-03-31')])).toBe('DATASETS_OVERLAP');
        expect(whyNotAdded([of(null, null), of('2025-03-01', '2025-03-31')])).toBe('DATASETS_NOT_ALIKE');
        expect(whyNotAdded([half, of('2025-07-01', '2025-12-31', { kind: 'SALES_LINES' })])).toBe('DATASETS_NOT_ALIKE');
        // The lev and the euro, and prices with and without VAT.
        expect(whyNotAdded([{ ...half, currency: 'BGN' }, of('2025-07-01', '2025-12-31')])).toBe('CURRENCIES_DIFFER');
        expect(whyNotAdded([{ ...half, currency: null }, of('2025-07-01', '2025-12-31')])).toBeNull();
        expect(whyNotAdded([{ ...half, vatBasis: 'INCLUDED' }, of('2025-07-01', '2025-12-31', { vatBasis: 'EXCLUDED' })])).toBe('VAT_BASES_DIFFER');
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
                'transferRows', 'transferQuantity', 'transferValue', 'transferValueRows', 'firstOn', 'lastOn', 'lastInOn', 'lastOutOn',
            ],
            SALES_LINES: [...quantity, 'costValue', 'costRows', 'firstOn', 'lastOn', 'lastOutOn'],
            PURCHASE_COSTS: [...quantity, 'firstOn', 'lastOn', 'lastInOn'],
            PRICE_LIST: ['rowCount'],
        });
        expect(DATASET_KINDS.filter(isSummedByMonth)).toEqual(['STOCK_MOVEMENTS', 'SALES_LINES', 'PURCHASE_COSTS']);
        expect(figuresOf('STOCK_LIST').latest).toBeNull();
    });
});
