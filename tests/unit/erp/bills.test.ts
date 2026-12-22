/**
 * Supplier bill reading and review rules (Inflect Business P16.2), pure.
 */
import {
    billNumberKey,
    correctedFields,
    ibanTail,
    ibanValid,
    readingFlags,
    storedReading,
    syntheticOcrProvider,
    totalsAgree,
    type BillReading,
} from '@/lib/erp/bills';

// Built at run time so no literal account number sits in the source.
function validIban(country: string, bban: string): string {
    const moved = `${bban}${country}00`;
    let rest = 0;
    for (const ch of moved) {
        const digits = /[A-Z]/.test(ch) ? String(ch.charCodeAt(0) - 55) : ch;
        for (const d of digits) rest = (rest * 10 + Number(d)) % 97;
    }
    return `${country}${String(98 - rest).padStart(2, '0')}${bban}`;
}

const IBAN_A = validIban('BG', 'BNBG96611020345678');
const IBAN_B = validIban('BG', 'UNCR70001520483951');

function fixture(over: Record<string, string> = {}): Uint8Array {
    const f: Record<string, string> = {
        SUPPLIER_VAT: 'BG123456789 @9800',
        NUMBER: '0000001234 @9900',
        DATE: '2026-02-10 @9700',
        DUE: '2026-03-12 @9500',
        CURRENCY: 'EUR @9900',
        TOTAL_NET: '100.00',
        TOTAL_VAT: '20.00',
        TOTAL: '120.00 @9600',
        IBAN: `${IBAN_A} @9300`,
        ...over,
    };
    const lines = Object.entries(f).filter(([, v]) => v !== '').map(([k, v]) => `${k}: ${v}`);
    return Buffer.from([...lines, 'LINE: 2000 100.00 @9600'].join('\n'), 'utf8');
}

const read = (bytes: Uint8Array): BillReading => syntheticOcrProvider.read(bytes, 'text/plain');
const ctx = { supplierVatNumbers: ['BG123456789'], lastApprovedIbanHash: null, sameNumberElsewhere: false };
const hash = (iban: string) => `h:${iban}`;

describe('synthetic OCR', () => {
    it('reads each field with its confidence and raises no flag on a clean bill', () => {
        const r = read(fixture());
        expect(r.billNumber).toEqual({ value: '0000001234', confidenceBp: 9900 });
        expect(r.lines.value).toEqual([{ vatRateBp: 2000, netMinor: 10000 }]);
        expect(r.totalGrossMinor.value).toBe(12000);
        expect(readingFlags(r, ctx, hash)).toEqual([]);
    });

    it('reads nothing from a PDF or an image: every field is for a person', () => {
        const r = syntheticOcrProvider.read(fixture(), 'application/pdf');
        expect(r.billNumber.value).toBeNull();
        expect(readingFlags(r, ctx, hash)).toEqual(['LOW_CONFIDENCE', 'TOTALS_MISMATCH', 'SUPPLIER_MISMATCH']);
    });

    it('flags a misread decimal as a totals mismatch', () => {
        expect(readingFlags(read(fixture({ TOTAL: '1200.0 @9700' })), ctx, hash)).toContain('TOTALS_MISMATCH');
        expect(readingFlags(read(fixture({ TOTAL_VAT: '2.00' })), ctx, hash)).toContain('TOTALS_MISMATCH');
    });

    it('flags a misread IBAN, a changed one, a low confidence and another supplier', () => {
        const misread = IBAN_A.slice(0, 10) + (IBAN_A[10] === '1' ? '2' : '1') + IBAN_A.slice(11);
        expect(readingFlags(read(fixture({ IBAN: `${misread} @9500` })), ctx, hash)).toEqual(['IBAN_INVALID']);
        expect(readingFlags(read(fixture({ IBAN: IBAN_B })), { ...ctx, lastApprovedIbanHash: hash(IBAN_A) }, hash)).toEqual(['IBAN_CHANGED']);
        expect(readingFlags(read(fixture()), { ...ctx, lastApprovedIbanHash: hash(IBAN_A) }, hash)).toEqual([]);
        expect(readingFlags(read(fixture({ NUMBER: '1234 @4000' })), ctx, hash)).toEqual(['LOW_CONFIDENCE']);
        expect(readingFlags(read(fixture({ SUPPLIER_VAT: 'BG999999999' })), ctx, hash)).toEqual(['SUPPLIER_MISMATCH']);
        expect(readingFlags(read(fixture()), { ...ctx, sameNumberElsewhere: true }, hash)).toEqual(['DUPLICATE_NUMBER']);
    });

    it('never stores the bank account, only its last four characters', () => {
        const stored = storedReading(read(fixture()));
        expect(JSON.stringify(stored)).not.toContain(IBAN_A);
        expect(stored.ibanTail.value).toBe(ibanTail(IBAN_A));
        expect(stored.ibanValid).toBe(true);
    });
});

describe('bill rules', () => {
    it('folds bill numbers so a rescan matches', () => {
        expect(billNumberKey('0000001234')).toBe('1234');
        expect(billNumberKey('No 1234')).toBe('NO1234');
        expect(billNumberKey(' 12-34 ')).toBe('1234');
        expect(billNumberKey('0000')).toBe('0');
        expect(billNumberKey('')).toBeNull();
    });

    it('checks IBAN check digits', () => {
        expect(ibanValid(IBAN_A)).toBe(true);
        expect(ibanValid(IBAN_A.replace(/^BG\d\d/, 'BG00'))).toBe(false);
        expect(ibanValid('not an iban')).toBe(false);
    });

    it('compares totals per rate as the sales side prices them', () => {
        expect(totalsAgree([{ vatRateBp: 2000, netMinor: 10000 }], { netMinor: null, vatMinor: null, grossMinor: 12000 })).toBe(true);
        expect(totalsAgree([{ vatRateBp: 900, netMinor: 333 }], { netMinor: 333, vatMinor: 30, grossMinor: 363 })).toBe(true);
        expect(totalsAgree([{ vatRateBp: 2000, netMinor: 10000 }], { netMinor: null, vatMinor: null, grossMinor: 1200 })).toBe(false);
    });

    it('records which confirmed fields the reviewer corrected', () => {
        const stored = storedReading(read(fixture({ TOTAL: '1200.00' })));
        expect(correctedFields(stored, {
            billNumber: '1234', documentDay: '2026-02-10', dueDay: '2026-03-12', currency: 'EUR',
            lines: [{ vatRateBp: 2000, netMinor: 10000 }], grossMinor: 12000, ibanTail: ibanTail(IBAN_A),
        })).toEqual(['total']);
    });
});
