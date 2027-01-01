import {
    amountText, approvalBody, billListPath, billProblem, billTotals, defaultAccount, draftOf, dueDayBy, flagGroups, ibanLooksRight,
    inEuro, needsRate, protocolFigures, protocolListPath, supplierPickerPath, type BillDraft, type BillWire,
} from '@/lib/erp/bills-ui';
import { ibanValid } from '@/lib/erp/bills';

const empty = { value: null, confidenceBp: 0 };
const nothingRead = {
    provider: 'TEXT_1', supplierVat: empty, billNumber: empty, documentDay: empty, dueDay: empty, currency: empty,
    ibanTail: empty, ibanValid: null, lines: empty, totalNetMinor: empty, totalVatMinor: empty, totalGrossMinor: empty,
} as unknown as BillWire['reading'];
const read = {
    ...nothingRead,
    billNumber: { value: 'INV-7', confidenceBp: 9000 }, documentDay: { value: '2026-12-03', confidenceBp: 9000 },
    lines: { value: [{ vatRateBp: 2000, netMinor: 10_000 }, { vatRateBp: 900, netMinor: 5_000 }], confidenceBp: 9000 },
    totalGrossMinor: { value: 17_450, confidenceBp: 9000 },
} as unknown as BillWire['reading'];
const supplier = (countryCode: string, paymentTermsDays = 14) =>
    ({ id: 's1', supplierNumber: 1, legalName: 'Supplier', countryCode, paymentTermsDays }) as BillWire['supplier'];

const good: BillDraft = {
    billNumber: 'INV-7', documentDay: '2026-12-03', dueDay: '2026-12-17', dueDayChosen: false, currency: 'EUR', eurRate: '', eurRateDay: '', eurRateSource: 'TYPED',
    lines: [{ key: 'a', vatRateBp: 2000, net: '1 200,50' }], total: '1440,60', iban: '', expenseAccountCode: '602',
};
const none: ReadonlySet<string> = new Set();

describe('the paths the bill screens read', () => {
    it('names the book first and only the filters that are set', () => {
        expect(billListPath({ bookId: 'b1' })).toBe('/erp/supplier-bills?bookId=b1&limit=50');
        expect(billListPath({ bookId: 'b1', status: 'CAPTURED', supplierId: 's1' }, 'c1')).toBe('/erp/supplier-bills?bookId=b1&status=CAPTURED&supplierId=s1&limit=50&cursor=c1');
        expect(protocolListPath({ bookId: 'b1', status: 'ISSUED' })).toBe('/erp/protocols?bookId=b1&status=ISSUED&limit=50');
        expect(supplierPickerPath(' net ')).toBe('/erp/suppliers?status=ACTIVE&limit=50&q=net');
    });
});

describe('the review form', () => {
    it('starts from the usual account when the book has it, else from the only one', () => {
        const of = (...codes: string[]) => codes.map((value) => ({ value, label: value }));
        expect(defaultAccount(of('601', '602'), '602')).toBe('602');
        expect(defaultAccount(of('609'), '602')).toBe('609');
        expect(defaultAccount(of('601', '609'), '602')).toBe('');
    });

    it('opens with what was read off the file, and a due day by the payment terms', () => {
        const draft = draftOf({ reading: read, supplier: supplier('BG') }, '602');
        expect(draft).toMatchObject({ billNumber: 'INV-7', documentDay: '2026-12-03', dueDay: '2026-12-17', dueDayChosen: false, currency: 'EUR', total: '174.50' });
        expect(draft.lines.map((l) => [l.vatRateBp, l.net])).toEqual([[2000, '100.00'], [900, '50.00']]);
    });

    it('opens blank with one row when nothing was read: 20 % at home, no VAT from abroad', () => {
        expect(draftOf({ reading: nothingRead, supplier: supplier('BG') }, '602').lines).toEqual([{ key: 'first', vatRateBp: 2000, net: '' }]);
        const abroad = draftOf({ reading: nothingRead, supplier: supplier('US') }, '');
        expect(abroad.lines[0].vatRateBp).toBe(0);
        expect(abroad).toMatchObject({ documentDay: '', dueDay: '', total: '' });
        expect(dueDayBy('2026-12-31', 1)).toBe('2027-01-01');
    });

    it('checks the total against the lines to the cent, as the server does', () => {
        expect(billTotals(good)).toMatchObject({ priced: { netMinor: 120_050, vatMinor: 24_010, grossMinor: 144_060 }, differenceMinor: 0 });
        expect(billTotals({ ...good, total: '1440.61' })?.differenceMinor).toBe(1);
        expect(billTotals({ ...good, total: '' })?.differenceMinor).toBeNull();
        expect(billTotals({ ...good, lines: [{ key: 'a', vatRateBp: 0, net: 'x' }] })).toBeNull();
    });

    it('names the first field the server would refuse', () => {
        expect(billProblem(good, [], none)).toBeNull();
        expect(billProblem({ ...good, billNumber: '—' }, [], none)).toBe('billNumber');
        expect(billProblem({ ...good, documentDay: '' }, [], none)).toBe('documentDay');
        expect(billProblem({ ...good, dueDay: '2026-12-02' }, [], none)).toBe('dueDay');
        expect(billProblem({ ...good, currency: 'USD' }, [], none)).toBe('eurRate');
        expect(billProblem({ ...good, currency: 'USD', eurRate: '1,0815' }, [], none)).toBe('eurRateDay');
        expect(billProblem({ ...good, currency: 'USD', eurRate: '1,0815', eurRateDay: '2027-02-01' }, [], none)).toBe('eurRateDay');
        expect(billProblem({ ...good, lines: [{ key: 'a', vatRateBp: 0, net: '' }] }, [], none)).toBe('lines');
        expect(billProblem({ ...good, total: '1' }, [], none)).toBe('total');
        expect(billProblem({ ...good, iban: 'BG00' }, [], none)).toBe('iban');
        expect(billProblem({ ...good, expenseAccountCode: '' }, [], none)).toBe('expenseAccountCode');
        expect(billProblem(good, ['IBAN_CHANGED'], none)).toBe('flags');
        expect(billProblem(good, ['IBAN_CHANGED'], new Set(['IBAN_CHANGED']))).toBeNull();
    });

    it('sends the amounts with a dot, and a rate only for a currency that needs one', () => {
        expect(approvalBody({ ...good, iban: 'bg80 bnbg 9661 1020 3456 78' }, 1, new Set(['LOW_CONFIDENCE']))).toEqual({
            expectedVersion: 1, billNumber: 'INV-7', documentDay: '2026-12-03', dueDay: '2026-12-17', currency: 'EUR',
            lines: [{ vatRateBp: 2000, net: '1200.50' }], total: '1440.60', iban: 'BG80BNBG96611020345678', expenseAccountCode: '602',
            acknowledgedFlags: ['LOW_CONFIDENCE'],
        });
        expect(approvalBody({ ...good, currency: 'USD', eurRate: '1,0815', eurRateDay: '2026-12-02' }, 1, none)).toMatchObject({ eurRate: '1.0815', eurRateDay: '2026-12-02', iban: null });
        expect(amountText('1\u00a0200,5')).toBe('1200.5');
    });

    it('agrees with the server on what an IBAN is', () => {
        for (const iban of ['BG80 BNBG 9661 1020 3456 78', 'BG81BNBG96611020345678', 'DE89370400440532013000', 'NL91ABNA0417164300', '', 'BG80']) {
            expect(ibanLooksRight(iban)).toBe(ibanValid(iban));
        }
    });
});

describe('what a person is asked to check', () => {
    it('asks one question when nothing could be read, and each of its own otherwise', () => {
        const blank = ['LOW_CONFIDENCE', 'TOTALS_MISMATCH', 'SUPPLIER_MISMATCH'];
        expect(flagGroups([...blank, 'IBAN_CHANGED'], nothingRead)).toEqual([
            { id: 'IBAN_CHANGED', flags: ['IBAN_CHANGED'] },
            { id: 'NOTHING_READ', flags: ['SUPPLIER_MISMATCH', 'TOTALS_MISMATCH', 'LOW_CONFIDENCE'] },
        ]);
        expect(flagGroups(blank, read).map((g) => g.id)).toEqual(['SUPPLIER_MISMATCH', 'TOTALS_MISMATCH', 'LOW_CONFIDENCE']);
        expect(flagGroups([], nothingRead)).toEqual([]);
    });
});

describe('euro amounts', () => {
    it('takes the euro as it is, the lev at its fixed rate and any other at the typed one', () => {
        expect(inEuro(10_000, 'EUR', '')).toBe(10_000);
        expect(inEuro(19_558, 'BGN', '')).toBe(10_000);
        expect(inEuro(10_000, 'USD', '1,25')).toBe(8_000);
        expect(inEuro(10_000, 'USD', '')).toBeNull();
        expect([needsRate('EUR'), needsRate('BGN'), needsRate('USD'), needsRate('')]).toEqual([false, false, true, false]);
    });

    it('works the protocol out line by line', () => {
        const lines = [{ vatRateBp: 0, netMinor: 3_333 }, { vatRateBp: 0, netMinor: 3_333 }] as unknown as BillWire['linesJson'];
        expect(protocolFigures({ currency: 'EUR', eurRate: null, linesJson: lines })).toEqual({ baseMinor: 6_666, vatMinor: 1_334 });
        expect(protocolFigures({ currency: 'USD', eurRate: '1.25', linesJson: lines })).toEqual({ baseMinor: 5_332, vatMinor: 1_066 });
        expect(protocolFigures({ currency: 'USD', eurRate: null, linesJson: lines })).toBeNull();
    });
});
