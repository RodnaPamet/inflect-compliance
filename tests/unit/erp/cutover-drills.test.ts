/** The drills before a cutover (Inflect Business P27.2): what may be measured, and which drill counts. */
import { drillStanding, ERP_DRILL_KINDS, readDrillMeasures, type ErpDrillFact } from '@/lib/erp/cutover/drills';

const now = new Date('2026-03-10T12:00:00.000Z');
const drill = (id: string, more: Partial<ErpDrillFact> = {}): ErpDrillFact =>
    ({ id, drillKind: 'RESTORE', drillOutcome: 'PASSED', reviewOutcome: 'CONFIRMED', finishedAt: new Date('2026-03-01T12:00:00.000Z'), approvedAlone: false, ...more });

describe('what a drill measured', () => {
    it('is codes with whole numbers', () => {
        expect(readDrillMeasures({ ROWS_AFTER: 12, MINUTES: 0 })).toEqual({ MINUTES: 0, ROWS_AFTER: 12 });
    });

    it.each<[string, unknown]>([
        ['nothing', {}], ['a list', [1]], ['a sentence', { MINUTES: 'about ten' }], ['a fraction', { MINUTES: 1.5 }], ['a negative number', { MINUTES: -1 }], ['a code with text in it', { 'Ivan Petrov': 1 }],
        ['too many', Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`M${i}X`, i]))],
    ])('is not %s', (_, value) => {
        expect(readDrillMeasures(value)).toBeNull();
    });
});

describe('which drill counts', () => {
    it('is the newest that passed and was confirmed', () => {
        const standing = drillStanding([
            drill('old', { finishedAt: new Date('2026-02-01T00:00:00.000Z') }), drill('counts'), drill('failed', { drillOutcome: 'FAILED', finishedAt: now }),
            drill('refused', { reviewOutcome: 'REFUSED', finishedAt: now }), drill('unread', { reviewOutcome: null, finishedAt: now }),
        ], now);
        expect(standing.RESTORE).toEqual({ drillId: 'counts', finishedAt: new Date('2026-03-01T12:00:00.000Z'), ageDays: 9, approvedAlone: false });
    });

    it('answers null for every kind nobody passed', () => {
        const standing = drillStanding([], now);
        expect(Object.keys(standing)).toEqual([...ERP_DRILL_KINDS]);
        expect(Object.values(standing).every((s) => s === null)).toBe(true);
    });
});
