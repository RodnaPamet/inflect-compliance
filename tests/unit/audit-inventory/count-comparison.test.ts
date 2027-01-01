/**
 * A count on another day (Infleqt Audit 7e): the worked examples of the design, section
 * 8.1, and each reason a line is not compared.
 */
import { compareCount, comparisonFiguresOf, coverageBetween, daysNeeded, type CountToCompare, type LineToCompare, type MovementDay } from '@/lib/audit-inventory/count-comparison';
import type { CountedEntry } from '@/lib/audit-inventory/results';

let ids = 0;
function part(quantity: string, countedOn: string, more: Partial<CountedEntry> = {}): CountedEntry {
    ids += 1;
    return { id: `e${ids}`, round: 1, kind: 'COUNTED', replacesEntryId: null, quantity, notClients: '0', damaged: '0', countedOn, cameIn: '0', wentOut: '0', recordedAt: '2027-01-10T10:00:00.000Z', ...more };
}

function line(id: string, entries: CountedEntry[], book: string | null, more: Partial<LineToCompare> = {}): LineToCompare {
    return { id, itemCode: id, place: '', unit: 'pcs', entries, placeRecords: [], list: book === null ? null : { quantity: book, value: book, unit: 'pcs' }, listPlaces: [''], ...more };
}

function move(itemCode: string, onDate: string, flow: MovementDay['flow'], quantity: string, more: Partial<MovementDay> = {}): MovementDay {
    return { itemCode, place: '', onDate, flow, ticked: false, lines: 1, quantity, value: quantity, units: ['pcs'], ...more };
}

const count = (lines: LineToCompare[], moves: MovementDay[], more: Partial<CountToCompare> = {}): CountToCompare => ({ countMoment: 'END_OF_DAY', listDay: '2026-12-31', lines, moves, firstDays: [], ...more });

describe('a count after the list’s day', () => {
    const moves = [move('A', '2027-01-03', 'IN', '40'), move('A', '2027-01-05', 'OUT', '-25'), move('A', '2027-01-08', 'OUT', '-10')];

    it('at the end of the day: 120, no difference', () => {
        const [one] = compareCount(count([line('A', [part('125', '2027-01-08')], '120')], moves)).lines;
        expect(one).toMatchObject({ outcome: 'EQUAL', atListDay: '120', difference: '0', moved: '-5', edgeDay: '2027-01-08', comparedBy: 'ITEM' });
    });

    it('at the start of the day: 110, ten short', () => {
        const [one] = compareCount(count([line('A', [part('125', '2027-01-08')], '120')], moves, { countMoment: 'START_OF_DAY' })).lines;
        expect(one).toMatchObject({ outcome: 'SHORTAGE', atListDay: '110', difference: '-10', edgeDay: '2027-01-07', differenceValue: '-10' });
    });

    it('at the start of the day, with what went out before the count typed: 120', () => {
        const [one] = compareCount(count([line('A', [part('125', '2027-01-08', { wentOut: '10' })], '120')], moves, { countMoment: 'START_OF_DAY' })).lines;
        expect(one).toMatchObject({ outcome: 'EQUAL', atListDay: '120', difference: '0' });
    });
});

describe('a count before the list’s day', () => {
    it('80 on 15 December, rolled forward over a receipt taken back and a transfer: 95, five short', () => {
        const moves = [move('A', '2026-12-18', 'IN', '50'), move('A', '2026-12-20', 'OUT', '-30'), move('A', '2026-12-21', 'IN', '-5'), move('A', '2026-12-22', 'TRANSFER', '10')];
        const [one] = compareCount(count([line('A', [part('80', '2026-12-15')], '100')], moves)).lines;
        expect(one).toMatchObject({ outcome: 'SHORTAGE', atListDay: '95', difference: '-5', moved: '15', comparedBy: 'ITEM' });
    });

    it('the client’s own correction after the count: left out, no difference; taken in, a false shortage', () => {
        const ticked = [move('A', '2026-12-16', 'OUT', '-5', { ticked: true })];
        expect(compareCount(count([line('A', [part('95', '2026-12-15')], '95')], ticked)).lines[0]).toMatchObject({ outcome: 'EQUAL', atListDay: '95' });
        const taken = [move('A', '2026-12-16', 'OUT', '-5')];
        expect(compareCount(count([line('A', [part('95', '2026-12-15')], '95')], taken)).lines[0]).toMatchObject({ outcome: 'SHORTAGE', atListDay: '90', difference: '-5' });
    });

    it('two lines on two days: each from its own', () => {
        const moves = [move('A', '2026-12-29', 'OUT', '-5')];
        const lines = compareCount(count([line('A', [part('50', '2026-12-28')], '45'), line('B', [part('45', '2026-12-30')], '45')], moves)).lines;
        expect(lines.map(({ atListDay, outcome }) => [atListDay, outcome])).toEqual([
            ['45', 'EQUAL'],
            ['45', 'EQUAL'],
        ]);
    });

    it('at the list’s own day, nothing is read', () => {
        expect(compareCount(count([line('A', [part('7', '2026-12-31')], '9')], [])).lines[0]).toMatchObject({ comparedBy: 'SAME_DAY', difference: '-2' });
        expect(compareCount(count([line('A', [part('7', '2027-01-01')], '9')], [], { countMoment: 'START_OF_DAY' })).lines[0]).toMatchObject({ comparedBy: 'SAME_DAY', difference: '-2' });
    });
});

describe('an opening balance written as receipts', () => {
    it('is refused, never read as 120 short', () => {
        const moves = [move('A', '2027-01-01', 'IN', '120'), move('A', '2027-01-05', 'IN', '5')];
        const found = compareCount(count([line('A', [part('125', '2027-01-06')], '120')], moves, { firstDays: [{ datasetId: 'jan', day: '2027-01-01' }] }));
        expect(found.refusal).toEqual({ reason: 'OPENING_READ_AS_RECEIPTS', datasetId: 'jan', day: '2027-01-01', lines: 1, of: 1 });
    });

    it('below half of the lines, is shown apart', () => {
        const moves = [move('A', '2027-01-01', 'IN', '120')];
        const lines = [line('A', [part('120', '2027-01-06')], '120'), line('B', [part('10', '2027-01-06')], '10'), line('C', [part('10', '2027-01-06')], '10')];
        const found = compareCount(count(lines, moves, { firstDays: [{ datasetId: 'jan', day: '2027-01-01' }] }));
        expect(found.refusal).toBeNull();
        expect(found.firstDayReceipts).toBe(1);
    });
});

describe('places', () => {
    it('by place when the movements name places and their transfers meet', () => {
        const moves = [move('A', '2027-01-03', 'TRANSFER', '-10', { place: 'Shop' }), move('A', '2027-01-03', 'TRANSFER', '10', { place: 'Store' }), move('A', '2027-01-04', 'OUT', '-2', { place: 'Shop' })];
        const lines = [line('A', [part('8', '2027-01-04')], '20', { place: 'Shop', listPlaces: ['Shop', 'Store'] })];
        expect(compareCount(count(lines, moves)).lines[0]).toMatchObject({ comparedBy: 'PLACE', atListDay: '20', outcome: 'EQUAL' });
    });

    it('a transfer with one end in a file without places is not compared', () => {
        const moves = [move('A', '2027-01-03', 'TRANSFER', '-10'), move('A', '2027-01-04', 'OUT', '-2')];
        const lines = [line('A', [part('8', '2027-01-04')], '20', { place: 'Shop', listPlaces: ['Shop', 'Store'] })];
        expect(compareCount(count(lines, moves)).lines[0]).toMatchObject({ outcome: 'NOT_COMPARED', whyNot: 'TRANSFERS_IN_PERIOD' });
    });

    it('movements without places, the item in two places, one of them counted: not compared', () => {
        const moves = [move('A', '2027-01-04', 'OUT', '-2')];
        const lines = [line('A', [part('8', '2027-01-04')], '20', { place: 'Shop', listPlaces: ['Shop', 'Store'] })];
        expect(compareCount(count(lines, moves)).lines[0]).toMatchObject({ outcome: 'NOT_COMPARED', whyNot: 'MOVEMENTS_WITHOUT_PLACE' });
    });

    it('every place counted: the item added up; no difference is none for each place', () => {
        const moves = [move('A', '2027-01-04', 'OUT', '-2')];
        const lines = [line('S', [part('8', '2027-01-04')], '5', { itemCode: 'A', place: 'Shop', listPlaces: ['Shop', 'Store'] }), line('T', [part('5', '2027-01-04')], '10', { itemCode: 'A', place: 'Store', listPlaces: ['Shop', 'Store'] })];
        const found = compareCount(count(lines, moves)).lines;
        expect(found.map(({ outcome, comparedBy, difference }) => [outcome, comparedBy, difference])).toEqual([
            ['EQUAL', 'ALL_PLACES', '0'],
            ['EQUAL', 'ALL_PLACES', '0'],
        ]);
    });

    it('every place counted with a difference over the item: shown for the item, not compared by place', () => {
        const lines = [line('S', [part('8', '2027-01-04')], '5', { itemCode: 'A', place: 'Shop', listPlaces: ['Shop', 'Store'] }), line('T', [part('5', '2027-01-04')], '10', { itemCode: 'A', place: 'Store', listPlaces: ['Shop', 'Store'] })];
        const found = compareCount(count(lines, [move('A', '2027-01-04', 'OUT', '-5')])).lines;
        expect(found[0]).toMatchObject({ outcome: 'NOT_COMPARED', whyNot: 'PLACES_ADDED_DIFFER', atListDay: '18', listQuantity: '15', signs: ['ITEM_TOTAL'] });
    });
});

describe('each reason a line is not compared', () => {
    const at = (lines: LineToCompare[], moves: MovementDay[] = []) => compareCount(count(lines, moves)).lines[0]!;

    it.each([
        ['TO_COUNT', line('A', [], '5')],
        ['WITHDRAWN', line('A', [{ ...part('5', '2027-01-04'), kind: 'WITHDRAWN', quantity: null }], '5')],
        ['NOT_IN_THIS_LIST', line('A', [part('5', '2027-01-04')], null)],
        ['ITEM_HAS_SEVERAL_UNITS', line('A', [part('5', '2027-01-04')], '5', { list: { quantity: null, value: '5', unit: null } })],
        ['UNITS_DIFFER', line('A', [part('5', '2027-01-04')], '5', { list: { quantity: '5', value: '5', unit: 'box' } })],
        ['PARTS_ON_DIFFERENT_DAYS', line('A', [part('2', '2027-01-04'), part('3', '2027-01-05')], '5')],
    ] as const)('%s', (why, one) => {
        expect(at([one])).toMatchObject({ outcome: 'NOT_COMPARED', whyNot: why, difference: null });
    });

    it('UNITS_DIFFER from the movements', () => {
        expect(at([line('A', [part('5', '2027-01-04')], '5')], [move('A', '2027-01-02', 'IN', '1', { units: ['box'] })])).toMatchObject({ whyNot: 'UNITS_DIFFER' });
    });

    it('goods that could not be counted are a whole shortage', () => {
        expect(at([line('A', [{ ...part('0', '2027-01-04'), kind: 'NOT_COUNTED', quantity: null }], '7')])).toMatchObject({ outcome: 'SHORTAGE', difference: '-7', signs: ['NOT_COUNTED'], comparedBy: 'NOT_COUNTED' });
    });
});

describe('the days', () => {
    it('needed: from the day after the earliest edge, to the latest', () => {
        expect(daysNeeded(['2026-12-15', '2027-01-08'], '2026-12-31')).toEqual({ from: '2026-12-16', to: '2027-01-08' });
        expect(daysNeeded(['2027-01-08'], '2026-12-31')).toEqual({ from: '2027-01-01', to: '2027-01-08' });
        expect(daysNeeded(['2026-12-31'], '2026-12-31')).toBeNull();
    });

    it('covered once, or the gap and the overlap named', () => {
        const dec = { datasetId: 'dec', periodStart: '2026-12-01', periodEnd: '2026-12-31' };
        const jan = { datasetId: 'jan', periodStart: '2027-01-01', periodEnd: '2027-01-31' };
        expect(coverageBetween([dec, jan], '2026-12-16', '2027-01-08')).toEqual({ ok: true });
        expect(coverageBetween([jan], '2027-01-01', '2027-01-08')).toEqual({ ok: true });
        expect(coverageBetween([jan], '2026-12-16', '2027-01-08')).toEqual({ problem: 'PERIOD_NOT_COVERED', from: '2026-12-16', to: '2026-12-31' });
        expect(coverageBetween([dec], '2026-12-16', '2027-01-08')).toEqual({ problem: 'PERIOD_NOT_COVERED', from: '2027-01-01', to: '2027-01-08' });
        expect(coverageBetween([dec, { ...jan, periodStart: '2026-12-31' }], '2026-12-16', '2027-01-08')).toEqual({ problem: 'DATASETS_OVERLAP', datasetIds: ['dec', 'jan'] });
    });
});

describe('a surplus, worked by hand (7H)', () => {
    // Counted 140 on 8 January at the end of the day. Between the list's day, 31 December,
    // and the count: +40 on the 3rd, −25 on the 5th, −10 on the 8th, net +5, taken back as −5
    // (`moved` has the sign it is applied with). So 140 − 5 = 135 were there at the end of 31 December, against 120 in the list: 15 too many. The list
    // holds 120 pieces worth 240, two a piece, so the 15 are worth 30.
    const moves = [move('A', '2027-01-03', 'IN', '40'), move('A', '2027-01-05', 'OUT', '-25'), move('A', '2027-01-08', 'OUT', '-10')];
    const book = (more: Partial<LineToCompare> = {}) => line('A', [part('140', '2027-01-08')], '120', { list: { quantity: '120', value: '240', unit: 'pcs' }, ...more });

    it('is 15 too many, worth 30, and never a shortage', () => {
        const [one] = compareCount(count([book()], moves)).lines;
        expect(one).toMatchObject({ outcome: 'SURPLUS', moved: '-5', atListDay: '135', listQuantity: '120', difference: '15', differenceValue: '30', comparedBy: 'ITEM' });
    });

    it('sits beside a shortage in the figures, each with its own sign', () => {
        // B: counted 45 on 31 December itself, 50 in the list worth 50: 5 short, worth −5.
        const short = line('B', [part('45', '2026-12-31')], '50');
        const figures = comparisonFiguresOf(compareCount(count([book(), short], moves)), moves, '2027-01-08');
        expect(figures.outcomes.SURPLUS).toEqual({ lines: 1, value: '30', withoutValue: 0 });
        expect(figures.outcomes.SHORTAGE).toEqual({ lines: 1, value: '-5', withoutValue: 0 });
        expect(figures.outcomes.EQUAL).toEqual({ lines: 0, value: '0', withoutValue: 0 });
    });
});

describe('the figures', () => {
    it('count the lines by outcome and the movements used and left out', () => {
        const moves = [move('A', '2027-01-03', 'IN', '40'), move('A', '2027-01-05', 'OUT', '-25', { ticked: true })];
        const compared = compareCount(count([line('A', [part('125', '2027-01-08')], '120'), line('B', [], '1')], moves));
        const figures = comparisonFiguresOf(compared, moves, '2027-01-05');
        expect(figures).toMatchObject({ lines: 2, used: { lines: 1, value: '40' }, leftOut: { lines: 1, quantity: '25' }, days: { from: '2027-01-01', to: '2027-01-08' }, lastDay: '2027-01-05' });
        expect(figures.outcomes.SHORTAGE).toEqual({ lines: 1, value: '-35', withoutValue: 0 });
        expect(figures.notCompared).toEqual([{ why: 'TO_COUNT', lines: 1 }]);
    });
});
