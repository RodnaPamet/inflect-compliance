/** The rules of a cut-off test (Infleqt Audit 7e part 2), held to the design's worked examples. */
import { cutoffFiguresOf, judgeCheck, lastChecks, missingNumbers, windowOf, windowRefusal, type CutoffCheck, type InScope } from '@/lib/audit-inventory/cutoff';

const END = '2025-12-31';
const check = (over: Partial<CutoffCheck>): CutoffCheck => ({ docNo: 'X', flow: 'IN', bookedOn: END, lineCount: 1, bookedValue: '100', wrongValue: null, severalDocuments: false, movedOn: END, notProduced: false, ...over });
const part = (documents: number, value: string, withoutValue = 0) => ({ documents, value, withoutValue });
const SCOPE: InScope = { IN: { BEFORE: part(10, '5000'), AFTER: part(8, '4000') }, OUT: { BEFORE: part(12, '6000'), AFTER: part(6, '3000', 1) } };

const DESIGN = [
    check({ docNo: 'R-101', flow: 'IN', bookedOn: '2026-01-02', bookedValue: '500', movedOn: '2025-12-30' }),
    check({ docNo: 'R-102', flow: 'IN', bookedOn: '2025-12-30', bookedValue: '800', movedOn: '2026-01-02' }),
    check({ docNo: 'S-201', flow: 'OUT', bookedOn: '2026-01-03', bookedValue: '-300', movedOn: '2025-12-31' }),
    check({ docNo: 'S-202', flow: 'OUT', bookedOn: '2025-12-29', bookedValue: '-450', movedOn: '2026-01-02' }),
    check({ docNo: 'S-203', flow: 'OUT', bookedOn: '2025-12-30', bookedValue: '-100', movedOn: '2025-12-30' }),
];

describe('one document', () => {
    it('corrects by what is on the wrong side, with the sign of its way', () => {
        expect(DESIGN.map((one) => judgeCheck(one, END).correction)).toEqual(['500', '-800', '-300', '450', '0']);
        expect(DESIGN.map((one) => judgeCheck(one, END).outcome)).toEqual(['BOOKED_TOO_LATE', 'BOOKED_TOO_EARLY', 'BOOKED_TOO_LATE', 'BOOKED_TOO_EARLY', 'RIGHT_SIDE']);
    });

    it('takes a document nobody booked by its typed amount, and only when the goods moved on or before the period end', () => {
        expect(judgeCheck(check({ docNo: 'R-900', bookedOn: null, bookedValue: null, lineCount: null, wrongValue: '200', movedOn: '2025-12-30' }), END)).toEqual({ outcome: 'NOT_BOOKED', correction: '200', isError: true });
        expect(judgeCheck(check({ flow: 'OUT', bookedOn: null, bookedValue: null, wrongValue: '70', movedOn: '2025-12-30' }), END).correction).toBe('-70');
        expect(judgeCheck(check({ bookedOn: null, bookedValue: null, wrongValue: '70', movedOn: '2026-01-01' }), END)).toEqual({ outcome: 'NOT_BOOKED_MOVED_AFTER', correction: '0', isError: false });
    });

    it('takes only the part typed of what may be several documents', () => {
        expect(judgeCheck(check({ docNo: '1001', bookedOn: END, bookedValue: '900', severalDocuments: true, wrongValue: '400', movedOn: '2026-01-02' }), END).correction).toBe('-400');
    });

    it('never reads an error without a value as nothing', () => {
        expect(judgeCheck(check({ bookedOn: '2026-01-02', bookedValue: null, movedOn: END }), END)).toEqual({ outcome: 'BOOKED_TOO_LATE', correction: null, isError: true });
        expect(judgeCheck(check({ notProduced: true, movedOn: null }), END).outcome).toBe('NOT_PRODUCED');
    });
});

describe('the whole test', () => {
    it('comes to net −150 and gross 2,050 with 4 errors', () => {
        expect(cutoffFiguresOf(SCOPE, DESIGN, END)).toMatchObject({ errors: 4, net: '-150', gross: '2050', tooLate: 2, tooEarly: 2, checked: { documents: 5, value: '2150', withoutValue: 0 }, inScope: { documents: 36, value: '18000', withoutValue: 1 } });
    });

    it('adds a receipt of 200 seen on 30 December and in no file: net +50, gross 2,250, 5 errors', () => {
        const unbooked = check({ docNo: 'R-900', bookedOn: null, bookedValue: null, lineCount: null, wrongValue: '200', movedOn: '2025-12-30' });
        expect(cutoffFiguresOf(SCOPE, [...DESIGN, unbooked], END)).toMatchObject({ errors: 5, net: '50', gross: '2250', notBooked: 1, checked: { documents: 5 } });
    });

    it('counts the last check of a document, and an error without a value apart', () => {
        const corrected = [check({ docNo: 'R-101', bookedOn: '2026-01-02', bookedValue: '500', movedOn: '2025-12-30' }), check({ docNo: 'R-101', bookedOn: '2026-01-02', bookedValue: '500', movedOn: '2026-01-02' })];
        expect(lastChecks(corrected)).toHaveLength(1);
        expect(cutoffFiguresOf(SCOPE, corrected, END)).toMatchObject({ errors: 0, net: '0' });
        expect(cutoffFiguresOf(SCOPE, [check({ bookedOn: '2026-01-02', bookedValue: null, movedOn: END })], END)).toMatchObject({ errors: 1, errorsWithoutValue: 1, net: '0', gross: '0', checked: { withoutValue: 1 } });
    });
});

describe('the window', () => {
    it('is 1 to 31 days a side, or as far as a count up to 62', () => {
        expect(windowOf(END, 7, 7)).toEqual({ from: '2025-12-24', to: '2026-01-07' });
        expect(windowRefusal(END, 7, 7, null)).toBeNull();
        expect(windowRefusal(END, 32, 7, null)).toBe('DAYS_INVALID');
        expect(windowRefusal(END, 7, 40, '2026-02-09')).toBeNull();
        expect(windowRefusal(END, 7, 41, '2026-02-09')).toBe('DAYS_INVALID');
        expect(windowRefusal(END, 40, 7, '2026-02-09')).toBe('DAYS_INVALID');
        expect(windowRefusal(END, 7, 63, '2026-04-30')).toBe('DAYS_INVALID');
        expect(windowRefusal(END, 0, 7, null)).toBe('DAYS_INVALID');
    });
});

describe('missing numbers', () => {
    it('lists the holes of a run of whole numbers, with their width', () => {
        expect(missingNumbers(['0101', '0102', '0104', '0105', '0107'])).toEqual(['0103', '0106']);
    });

    it('says nothing of numbers a supplier chose, or of a run too sparse', () => {
        expect(missingNumbers(['R-1', 'R-2', '3', '4'])).toEqual([]);
        expect(missingNumbers(['1', '50'])).toEqual([]);
    });
});
