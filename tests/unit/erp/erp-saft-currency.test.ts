/**
 * Money the documents state in another currency (Inflect Business P19): what
 * goes beside the euro amount, how a document's lines are brought to the euro
 * its entry holds, and the month codes the browser's copy of the rules uses.
 */
import { convertDocument, type DocumentPart } from '@/app-layer/usecases/erp/saft/sections/document-amounts';
import { nextPeriodCode, periodBounds } from '@/lib/erp/books';
import { salesPostingPlan } from '@/lib/erp/document-posting';
import { convertMinor } from '@/lib/erp/ledger';
import { euroPerUnit, saleInEuro } from '@/lib/erp/pricing';
import { lastDayOf, nextPeriodOf, previousPeriodOf } from '@/lib/erp/saft/months';
import { writeInvoice } from '@/lib/erp/saft/write-monthly';
import { exchangeRateText, SaftXmlWriter } from '@/lib/erp/saft/xml-writer';
import { CREDIT_NOTE } from '../../helpers/erp-saft-files';

const part = (netMinor: number, vatMinor = 0, over: Partial<DocumentPart> = {}): DocumentPart => ({ netMinor, vatMinor, decidedVatMinor: null, selfCharged: false, ...over });
const booked = (minor: number, statedMinor: number, vatMinor: number | null = null, rate = '0.9') => ({ party: { minor, statedMinor, currency: 'USD', rate }, vatMinor });
const textOf = (w: SaftXmlWriter) => w.take().replace(/>\n/g, '>');

describe('a rate in the four digits the format has', () => {
    it.each([
        ['0.9', '0.9000'],
        ['1', '1.0000'],
        ['1.95583', '1.9558'],
        ['0.00625', '0.0063'],
        ['0.99999', '1.0000'],
        ['12.123449999', '12.1234'],
    ])('%s is written %s', (rate, text) => expect(exchangeRateText(rate)).toBe(text));

    it('is left out where four digits would say nothing at all', () => {
        expect(exchangeRateText('0.000049')).toBeNull();
        const w = new SaftXmlWriter().begin();
        w.amount('DebitAmount', 5, 'EUR', { currency: 'LBP', amountMinor: 120_000, rate: '0.000049' });
        expect(textOf(w)).toContain('<nsSAFT:Amount>0.05</nsSAFT:Amount><nsSAFT:CurrencyCode>LBP</nsSAFT:CurrencyCode><nsSAFT:CurrencyAmount>1200.00</nsSAFT:CurrencyAmount></nsSAFT:DebitAmount>');
    });
});

describe('a document brought to the euro its entry holds', () => {
    it('gives the last cent to the largest line, so the lines are the entry', () => {
        // 0.05, 0.05 and 10.05 at 0.9: 0.045 and 9.045 each round up, one cent too many in all.
        const out = convertDocument('USD', [part(5), part(5), part(1_005)], booked(914, 1_015));
        expect(out?.map((p) => p.netMinor)).toEqual([5, 5, 904]);
        expect(out?.[2].netStated).toEqual({ currency: 'USD', amountMinor: 1_005, rate: '0.9' });
    });

    it('takes the tax the entry holds, and leaves the rest to the lines', () => {
        const out = convertDocument('USD', [part(1_000, 200)], booked(1_080, 1_200, 180));
        expect(out).toEqual([expect.objectContaining({ netMinor: 900, vatMinor: 180, vatStated: { currency: 'USD', amountMinor: 200, rate: '0.9' } })]);
    });

    it('prefers the tax the VAT return holds for each line', () => {
        const out = convertDocument('USD', [part(1_000, 200, { decidedVatMinor: 181 })], booked(1_080, 1_200, 180));
        expect(out?.[0]).toMatchObject({ netMinor: 899, vatMinor: 181 });
    });

    it('never says a tax the company charges itself was on the document', () => {
        const out = convertDocument('USD', [part(1_000, 0, { decidedVatMinor: 180, selfCharged: true })], booked(900, 1_000));
        expect(out?.[0]).toMatchObject({ netMinor: 900, vatMinor: 180, vatStated: null });
    });

    it('refuses an entry that does not hold the document as it reads', () => {
        expect(convertDocument('USD', [part(1_000)], booked(900, 1_001))).toBeNull();
        expect(convertDocument('GBP', [part(1_000)], booked(900, 1_000))).toBeNull();
        expect(convertDocument('USD', [part(1_000)], { party: null, vatMinor: null })).toBeNull();
    });
});

describe('an issued sale in another currency', () => {
    const eurRate = '1.17';
    const rate = euroPerUnit(eurRate);

    /** What its entry holds, read as the file reads the ledger: the customer's account and the tax. */
    function bookedSale(lines: readonly { netMinor: number; vatMinor: number; vatRateBp: number }[], kind: 'INVOICE' | 'CREDIT_NOTE' = 'INVOICE') {
        const netMinor = lines.reduce((a, l) => a + l.netMinor, 0);
        const vatMinor = lines.reduce((a, l) => a + l.vatMinor, 0);
        const inEuro = { rate, vatMinor: saleInEuro(lines, eurRate).vatMinor };
        const r = salesPostingPlan(
            { kind, advance: false, taxPointDay: '2027-02-10', documentNumber: '0000000001', customerId: 'c1', currency: 'USD', netMinor, vatMinor, grossMinor: netMinor + vatMinor, inEuro },
            { receivable: '411', revenue: '703', vat: '4532', accrual: null }, '2027-02-10',
        );
        if (!('plan' in r)) throw new Error(r.refused);
        const minorOf = (code: string) => r.plan[0].lines.filter((l) => l.accountCode === code).map((l) => ({ ...l, minor: Math.round(Number(l.amount) * 100) }));
        const [owed] = minorOf('411');
        return {
            booked: {
                party: { minor: convertMinor(owed.minor, owed.rate as string), statedMinor: owed.minor, currency: owed.currency as string, rate: owed.rate as string },
                vatMinor: vatMinor === 0 ? null : minorOf('4532')[0].minor,
            },
            inEuro,
        };
    }

    it.each([
        ['with VAT', [{ netMinor: 40_000, vatMinor: 8_000, vatRateBp: 2000 }], 'INVOICE' as const],
        ['with two lines that round apart', [{ netMinor: 333, vatMinor: 67, vatRateBp: 2000 }, { netMinor: 1_001, vatMinor: 200, vatRateBp: 2000 }], 'INVOICE' as const],
        ['with no VAT, to a business abroad', [{ netMinor: 100_001, vatMinor: 0, vatRateBp: 0 }], 'INVOICE' as const],
        ['that lowers another', [{ netMinor: 12_345, vatMinor: 2_469, vatRateBp: 2000 }], 'CREDIT_NOTE' as const],
    ])('%s is written in the file as it was entered, with the euro VAT the document states', (_name, lines, kind) => {
        const { booked: entry, inEuro } = bookedSale(lines, kind);
        const out = convertDocument('USD', lines.map((l) => part(l.netMinor, l.vatMinor)), entry);
        if (!out) throw new Error('the file left the sale out');
        expect(out.reduce((a, l) => a + l.vatMinor, 0)).toBe(inEuro.vatMinor);
        expect(out.reduce((a, l) => a + l.netMinor + l.vatMinor, 0)).toBe(entry.party.minor);
        expect(out[0].netStated).toEqual({ currency: 'USD', amountMinor: lines[0].netMinor, rate });
    });
});

it('a credit note states both amounts without a sign, the euro one first', () => {
    const w = new SaftXmlWriter().begin();
    const [line] = CREDIT_NOTE.lines;
    writeInvoice(w, { ...CREDIT_NOTE, lines: [{ ...line, netMinor: -900, vatMinor: 0, netStated: { currency: 'USD', amountMinor: -1_000, rate: '0.9' } }] }, 'EUR');
    expect(textOf(w)).toContain('<nsSAFT:InvoiceLineAmount><nsSAFT:Amount>9.00</nsSAFT:Amount><nsSAFT:CurrencyCode>USD</nsSAFT:CurrencyCode><nsSAFT:CurrencyAmount>10.00</nsSAFT:CurrencyAmount><nsSAFT:ExchangeRate>0.9000</nsSAFT:ExchangeRate></nsSAFT:InvoiceLineAmount>');
});

it('counts months as the ledger does', () => {
    let code = '2025-11';
    for (let i = 0; i < 40; i += 1) {
        expect(nextPeriodOf(code)).toBe(nextPeriodCode(code));
        expect(previousPeriodOf(nextPeriodOf(code))).toBe(code);
        expect(lastDayOf(code)).toBe(periodBounds(code).endsOn);
        code = nextPeriodCode(code);
    }
});
