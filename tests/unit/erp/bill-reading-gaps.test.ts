/**
 * What a supplier bill's reading does with a value it cannot trust: it is read
 * as missing, never guessed, and every field a reviewer changed is named.
 */
import {
    correctedFields, ERP_BILL_CONFIDENCE_FLOOR_BP, readingFlags, sortLines, storedReading, syntheticOcrProvider, totalsAgree, type BillReading, type ConfirmedBill,
} from '@/lib/erp/bills';

const read = (...lines: string[]): BillReading => syntheticOcrProvider.read(Buffer.from(lines.join('\n'), 'utf8'), 'text/plain');
const FIELDS = ['SUPPLIER_VAT: BG123456789', 'NUMBER: 1234', 'DATE: 2026-02-10', 'DUE: 2026-03-12', 'CURRENCY: EUR', 'TOTAL: 120.00'];
const LINE = 'LINE: 2000 100.00';
const flagsOf = (reading: BillReading) =>
    readingFlags(reading, { supplierVatNumbers: ['BG123456789'], lastApprovedIbanHash: null, sameNumberElsewhere: false }, (iban) => iban);
const NOTHING = { value: null, confidenceBp: 0 };

/** Check digits worked out here, so no account number is written down. */
function madeUpIban(): string {
    const bban = 'TEST00000000000001';
    const digits = [...`${bban}BG00`].map((ch) => (/[A-Z]/.test(ch) ? String(ch.charCodeAt(0) - 55) : ch)).join('');
    return `BG${String(BigInt(98) - (BigInt(digits) % BigInt(97))).padStart(2, '0')}${bban}`;
}

describe('a reading', () => {
    it('trusts a value without a stated confidence, and not one whose confidence is out of range', () => {
        expect(read('NUMBER: 1234').billNumber).toEqual({ value: '1234', confidenceBp: 10000 });
        expect(read('NUMBER: 1234 @99999').billNumber).toEqual({ value: '1234', confidenceBp: 0 });
        expect(flagsOf(read(...FIELDS, LINE))).toEqual([]);
        expect(flagsOf(read(...FIELDS, `${LINE} @99999`))).toEqual(['LOW_CONFIDENCE']);
    });

    it('keeps the first of a field stated twice', () => {
        expect(read('NUMBER: 1234 @9000', 'NUMBER: 5678').billNumber).toEqual({ value: '1234', confidenceBp: 9000 });
    });

    it.each([
        ['a line without its net', 'LINE: 2000'],
        ['a line with a third part', 'LINE: 2000 50.00 EUR'],
        ['a rate Bulgaria does not have', 'LINE: 1900 50.00'],
        ['a net that is not an amount', 'LINE: 2000 fifty'],
    ])('has no lines at all once one is %s, rather than the readable ones alone', (_name, bad) => {
        const reading = read(...FIELDS, LINE, bad);
        expect(reading.lines).toEqual(NOTHING);
        expect(flagsOf(reading)).toEqual(['LOW_CONFIDENCE', 'TOTALS_MISMATCH']);
    });

    it('takes the least certain line for all of them', () => {
        expect(read(LINE, 'LINE: 900 10.00 @8100', 'LINE: 0 5.00 @9000').lines.confidenceBp).toBe(8100);
    });

    it('asks for a look at a bank account it is not sure of, though its check digits fit', () => {
        const at = (bp: number) => flagsOf(read(...FIELDS, LINE, `IBAN: ${madeUpIban()} @${bp}`));
        expect(at(ERP_BILL_CONFIDENCE_FLOOR_BP - 1)).toEqual(['LOW_CONFIDENCE']);
        expect(at(ERP_BILL_CONFIDENCE_FLOOR_BP)).toEqual([]);
    });
});

describe('the declared totals', () => {
    const lines = [{ vatRateBp: 2000, netMinor: 10000 }];
    it.each([
        ['agree when net and tax are not stated', { netMinor: null, vatMinor: null, grossMinor: 12000 }, true],
        ['never agree without the gross', { netMinor: 10000, vatMinor: 2000, grossMinor: null }, false],
        ['disagree on the net alone', { netMinor: 9999, vatMinor: 2000, grossMinor: 12000 }, false],
        ['disagree on the tax alone', { netMinor: 10000, vatMinor: 1999, grossMinor: 12000 }, false],
        ['disagree on the gross alone', { netMinor: 10000, vatMinor: 2000, grossMinor: 12001 }, false],
    ])('%s', (_name, declared, agrees) => {
        expect(totalsAgree(lines, declared)).toBe(agrees);
    });
});

describe('what the reviewer corrected', () => {
    const stored = storedReading(read(...FIELDS, 'LINE: 900 10.00', LINE, 'LINE: 900 5.00'));
    const confirmed: ConfirmedBill = {
        billNumber: '0001234', documentDay: '2026-02-10', dueDay: '2026-03-12', currency: 'EUR', grossMinor: 12000, ibanTail: null,
        lines: [{ vatRateBp: 2000, netMinor: 10000 }, { vatRateBp: 900, netMinor: 500 }, { vatRateBp: 900, netMinor: 1000 }],
    };

    it('is nothing when the same bill is confirmed in another order and with leading zeros', () => {
        expect(correctedFields(stored, confirmed)).toEqual([]);
    });

    it.each<[string, Partial<ConfirmedBill>]>([
        ['billNumber', { billNumber: '1235' }],
        ['documentDay', { documentDay: '2026-02-11' }],
        ['dueDay', { dueDay: '2026-03-13' }],
        ['currency', { currency: 'USD' }],
        ['iban', { ibanTail: '0001' }],
        ['lines', { lines: [{ vatRateBp: 2000, netMinor: 10000 }] }],
        ['total', { grossMinor: 12001 }],
    ])('names %s alone when only it moved', (field, over) => {
        expect(correctedFields(stored, { ...confirmed, ...over })).toEqual([field]);
    });

    it('names the lines when none could be read', () => {
        expect(correctedFields(storedReading(read(...FIELDS)), confirmed)).toEqual(['lines']);
    });
});

describe('the order of lines', () => {
    it('is the highest rate first, then the smallest net, without touching the list it was given', () => {
        const given = [{ vatRateBp: 900, netMinor: 7 }, { vatRateBp: 2000, netMinor: 9 }, { vatRateBp: 900, netMinor: 3 }];
        expect(sortLines(given)).toEqual([{ vatRateBp: 2000, netMinor: 9 }, { vatRateBp: 900, netMinor: 3 }, { vatRateBp: 900, netMinor: 7 }]);
        expect(given[0]).toEqual({ vatRateBp: 900, netMinor: 7 });
    });
});
