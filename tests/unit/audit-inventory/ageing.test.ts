/**
 * How old an item of the stock list is, and what that makes it (Infleqt Audit 7d). The
 * cases are the design's, at a list of 31 December 2025, with 180 and 365 days and a limit
 * of 2 years of stock.
 */
import { coverageOf, coveredSince, daysForYears, firstDayIsOpening, judgeAgeing, yearsOfStockOf, type DataToAge, type ItemToAge } from '@/lib/audit-inventory/ageing';

const LIST_DAY = '2025-12-31';
const data = (over: Partial<DataToAge> = {}): DataToAge => ({ listDay: LIST_DAY, from: 'MOVEMENTS', basis: 'LAST_ISSUE', firstDay: '2025-01-01', hasOpenings: false, slowDays: 180, obsoleteDays: 365, yearsLimit: '2', ...over });
const item = (over: Partial<ItemToAge> = {}): ItemToAge => ({ quantity: '10', severalUnits: false, lastOut: null, lastIn: null, receipts: [], hasOpening: false, issued: null, ...over });
const outcome = (aged: ReturnType<typeof judgeAgeing>) => [aged.ageDays, aged.outcome ?? 'MOVING'];

describe('the age, from the last issue', () => {
    it('counts the days at the edges of the limits, both included', () => {
        const at = (lastOut: string) => outcome(judgeAgeing(item({ lastOut }), data({ firstDay: '2024-01-01' })));
        expect(at('2025-07-05')).toEqual([179, 'MOVING']);
        expect(at('2025-07-04')).toEqual([180, 'SLOW']);
        expect(at('2025-01-01')).toEqual([364, 'SLOW']);
        expect(at('2024-12-31')).toEqual([365, 'OBSOLETE']);
    });

    it('says "at least" when nothing moved in the data, and never more than it knows', () => {
        const whole = judgeAgeing(item(), data({ firstDay: '2025-01-01' }));
        expect([whole.ageDays, whole.ageAtLeast, whole.outcome, whole.obsoleteUnknown]).toEqual([365, true, 'OBSOLETE', false]);
        const half = judgeAgeing(item(), data({ firstDay: '2025-07-01' }));
        expect([half.ageDays, half.ageAtLeast, half.outcome, half.obsoleteUnknown]).toEqual([184, true, 'SLOW', true]);
        const short = judgeAgeing(item(), data({ firstDay: '2025-10-01' }));
        expect([short.ageDays, short.outcome, short.whyNot]).toEqual([92, 'NOT_TESTED', 'MOVEMENTS_TOO_SHORT']);
    });

    it('ages from the first receipt when the data has opening balances and the item none', () => {
        const aged = judgeAgeing(item({ quantity: '50', receipts: [{ on: '2025-03-01', quantity: '20' }] }), data({ hasOpenings: true }));
        expect([aged.agedFromOn, aged.ageDays, aged.ageAtLeast, aged.outcome]).toEqual(['2025-03-01', 305, false, 'SLOW']);
    });
});

describe('new goods', () => {
    it('are as old as the receipts that cover what is on hand', () => {
        const aged = judgeAgeing(item({ receipts: [{ on: '2025-12-01', quantity: '10' }] }), data());
        expect([aged.agedFromOn, aged.ageDays, aged.ageAtLeast, aged.outcome]).toEqual(['2025-12-01', 30, false, null]);
    });

    it('needs the oldest receipt that completes the quantity', () => {
        const receipts = [
            { on: '2025-12-01', quantity: '15' },
            { on: '2025-11-01', quantity: '30' },
            { on: '2025-03-01', quantity: '40' },
        ];
        expect(coveredSince(receipts, '50')).toBe('2025-03-01');
        expect(coveredSince(receipts, '45')).toBe('2025-11-01');
        expect(coveredSince(receipts, '86')).toBeNull();
        const aged = judgeAgeing(item({ quantity: '50', receipts, lastOut: '2024-06-01' }), data({ firstDay: '2024-01-01' }));
        expect(outcome(aged)).toEqual([305, 'SLOW']);
    });

    it('keep the issue when receipts cover only a part, and say how much came since', () => {
        const kept = item({ quantity: '100', lastOut: '2025-01-15', lastIn: '2025-12-10', receipts: [{ on: '2025-12-10', quantity: '10' }] });
        const byIssue = judgeAgeing(kept, data());
        expect([byIssue.outcome, byIssue.agedFromOn, byIssue.receivedSince, byIssue.lastOutOn, byIssue.lastMovementOn]).toEqual(['SLOW', '2025-01-15', '10', '2025-01-15', '2025-12-10']);
        const byAny = judgeAgeing(kept, data({ basis: 'ANY_MOVEMENT' }));
        expect([byAny.outcome, byAny.ageDays]).toEqual([null, 21]);
    });
});

describe('years of stock', () => {
    it('divides what is on hand by what a year issues', () => {
        expect(yearsOfStockOf('600', '240', 365)).toBe('2.5');
        expect(yearsOfStockOf('600', '120', 184)).toBe('2.520548');
        expect(yearsOfStockOf('10', null, 365)).toBeNull();
        expect(yearsOfStockOf('10', '0', 365)).toBeNull();
    });

    it('is worked out over the days the data covers, and not from fewer than 90', () => {
        expect(daysForYears({ listDay: LIST_DAY, firstDay: '2024-06-01' })).toBe(365);
        expect(daysForYears({ listDay: LIST_DAY, firstDay: '2025-07-01' })).toBe(184);
        expect(daysForYears({ listDay: LIST_DAY, firstDay: '2025-10-03' })).toBe(90);
        expect(daysForYears({ listDay: LIST_DAY, firstDay: '2025-10-04' })).toBeNull();
    });

    it('lists goods that move but would last for years, and one sale does not make them alive', () => {
        const some = judgeAgeing(item({ quantity: '600', lastOut: '2025-12-20', issued: '240' }), data({ firstDay: '2024-01-01' }));
        expect([some.outcome, some.yearsOfStock]).toEqual(['MANY_YEARS_OF_STOCK', '2.5']);
        const one = judgeAgeing(item({ quantity: '10000', lastOut: '2025-12-30', issued: '1' }), data({ firstDay: '2024-01-01' }));
        expect([one.ageDays, one.outcome, one.yearsOfStock]).toEqual([1, 'MANY_YEARS_OF_STOCK', '10000']);
        const days = judgeAgeing(item({ quantity: '600', lastOut: '2025-12-20', issued: '120' }), data({ firstDay: '2025-07-01' }));
        expect([days.outcome, days.yearsOfStock]).toEqual(['MANY_YEARS_OF_STOCK', '2.520548']);
    });

    it('is none for an item in several units, which is aged by its last movement', () => {
        const aged = judgeAgeing(item({ quantity: '600', severalUnits: true, lastOut: '2025-01-10', lastIn: '2025-12-01', issued: '240', receipts: [{ on: '2025-12-01', quantity: '600' }] }), data());
        expect([aged.agedFromOn, aged.outcome, aged.yearsOfStock]).toEqual(['2025-12-01', null, null]);
    });
});

describe('what is not aged', () => {
    it('an item with nothing, or less than nothing, on hand', () => {
        expect(judgeAgeing(item({ quantity: '0' }), data()).whyNot).toBe('QUANTITY_NOT_POSITIVE');
        expect(judgeAgeing(item({ quantity: '-3' }), data()).whyNot).toBe('QUANTITY_NOT_POSITIVE');
        expect(judgeAgeing(item({ quantity: null }), data()).whyNot).toBe('QUANTITY_NOT_POSITIVE');
    });

    it('from the list: one without a date on a line, or with one after the list day', () => {
        const fromList = data({ from: 'LIST', firstDay: null, basis: 'ANY_MOVEMENT' });
        expect(judgeAgeing(item({ listLastMovement: '2025-06-01' }), fromList)).toMatchObject({ outcome: 'SLOW', ageDays: 213, lastMovementOn: '2025-06-01', yearsOfStock: null });
        expect(judgeAgeing(item({ listLastMovement: '2025-06-01', listLastMovementMissing: true }), fromList).whyNot).toBe('LAST_MOVEMENT_MISSING');
        expect(judgeAgeing(item({ listLastMovement: null }), fromList).whyNot).toBe('LAST_MOVEMENT_MISSING');
        expect(judgeAgeing(item({ listLastMovement: '2026-01-05' }), fromList).whyNot).toBe('DATE_AFTER_LIST_DAY');
    });
});

describe('several files of movements', () => {
    const file = (datasetId: string, periodStart: string, periodEnd: string) => ({ datasetId, periodStart, periodEnd });

    it('cover every day up to the list day together', () => {
        expect(coverageOf([file('b', '2025-01-01', '2025-12-31'), file('a', '2024-01-01', '2024-12-31')], LIST_DAY)).toEqual({ firstDay: '2024-01-01' });
        expect(coverageOf([file('a', '2025-01-01', '2026-03-31')], LIST_DAY)).toEqual({ firstDay: '2025-01-01' });
    });

    it('name the gap, the days missing at the end, and two that meet', () => {
        expect(coverageOf([file('a', '2024-01-01', '2024-11-30'), file('b', '2025-01-01', '2025-12-31')], LIST_DAY)).toEqual({ problem: 'PERIOD_NOT_COVERED', from: '2024-12-01', to: '2024-12-31' });
        expect(coverageOf([file('a', '2025-01-01', '2025-12-15')], LIST_DAY)).toEqual({ problem: 'PERIOD_NOT_COVERED', from: '2025-12-16', to: LIST_DAY });
        expect(coverageOf([file('a', '2024-01-01', '2025-01-10'), file('b', '2025-01-01', '2025-12-31')], LIST_DAY)).toEqual({ problem: 'DATASETS_OVERLAP', datasetIds: ['a', 'b'] });
    });
});

it('takes the first day as an opening balance only when most of it is receipts of half the items', () => {
    expect(firstDayIsOpening({ receivedOnFirstDay: 600, onlyReceivedOnFirstDay: 590, items: 1_000 })).toBe(true);
    expect(firstDayIsOpening({ receivedOnFirstDay: 400, onlyReceivedOnFirstDay: 400, items: 1_000 })).toBe(false);
    expect(firstDayIsOpening({ receivedOnFirstDay: 600, onlyReceivedOnFirstDay: 300, items: 1_000 })).toBe(false);
    expect(firstDayIsOpening({ receivedOnFirstDay: 0, onlyReceivedOnFirstDay: 0, items: 0 })).toBe(false);
});
