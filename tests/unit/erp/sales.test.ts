/**
 * P16.1 — the pure rules of ERP sales issuance: which settlement needs a
 * fiscal receipt, what holds a sale, how numbers are given, the five-day
 * issue window, a credit note's room per VAT rate, and a rendering that is
 * byte-for-byte the same for the same content.
 */
import { REHEARSAL_MARK } from '@/lib/erp/cutover/test-mark';
import {
    creditNoteExceeds,
    fiscalTreatmentOf,
    formatDocumentNumber,
    issueDayAllowed,
    nextDocumentNumber,
    renderedSha256,
    renderSalesDocument,
    saleHoldFor,
    salesContentHash,
    type SalesContent,
} from '@/lib/erp/sales';

const content: SalesContent = {
    kind: 'INVOICE', advance: false, documentNumber: '0000000001', relatesToNumber: null, noteReason: null,
    taxPointDay: '2026-02-10', issueDay: '2026-02-12', dueDay: '2026-03-14', currency: 'EUR',
    seller: { entityLabel: 'Synthetic Ltd', taxpayerId: '123456789', vatNumber: 'BG123456789' },
    buyer: { customerNumber: 1, legalName: 'Buyer OOD', partyKind: 'COMPANY', countryCode: 'BG', vatNumber: null, companyNumber: '987654321' },
    lines: [{ label: 'Service', netMinor: 10000, vatRateBp: 2000 }],
    vatRegistered: true, paymentChannel: 'BANK_TRANSFER',
};

describe('fiscal treatment (N-18)', () => {
    test('a bank or licensed postal transfer needs no receipt', () => {
        expect(fiscalTreatmentOf('BANK_TRANSFER', 'INVOICE')).toBe('NO_RECEIPT');
        expect(fiscalTreatmentOf('LICENSED_POSTAL_TRANSFER', 'CREDIT_NOTE')).toBe('NO_RECEIPT');
    });
    test('cash, card and courier cash need a receipt, a refund a storno receipt', () => {
        expect(fiscalTreatmentOf('CASH', 'INVOICE')).toBe('FISCAL_RECEIPT');
        expect(fiscalTreatmentOf('CARD', 'DEBIT_NOTE')).toBe('FISCAL_RECEIPT');
        expect(fiscalTreatmentOf('COURIER_CASH', 'INVOICE')).toBe('FISCAL_RECEIPT');
        expect(fiscalTreatmentOf('CARD', 'CREDIT_NOTE')).toBe('STORNO_RECEIPT');
        expect(fiscalTreatmentOf('NOT_CLASSIFIED', 'INVOICE')).toBe('NOT_CLASSIFIED');
    });
});

describe('holds', () => {
    const base = { kind: 'INVOICE' as const, outletRef: null, buyerCountry: 'BG', receiptChannelsActive: false };
    test('an unclassified settlement is held first', () => {
        expect(saleHoldFor({ ...base, channel: 'NOT_CLASSIFIED', buyerCountry: 'DE' })).toBe('PAYMENT_UNCLASSIFIED');
    });
    test('a receipt channel needs an outlet, then the switch', () => {
        expect(saleHoldFor({ ...base, channel: 'CASH' })).toBe('OUTLET_UNCLASSIFIED');
        expect(saleHoldFor({ ...base, channel: 'CASH', outletRef: 'shop-1' })).toBe('FISCAL_RECEIPT_CHANNEL_OFF');
        expect(saleHoldFor({ ...base, channel: 'CASH', outletRef: 'shop-1', receiptChannelsActive: true })).toBeNull();
    });
    test('a buyer outside Bulgaria is held; a transfer within it is not', () => {
        expect(saleHoldFor({ ...base, channel: 'BANK_TRANSFER', buyerCountry: 'DE' })).toBe('CROSS_BORDER_UNSUPPORTED');
        expect(saleHoldFor({ ...base, channel: 'BANK_TRANSFER' })).toBeNull();
        expect(saleHoldFor({ ...base, channel: 'LICENSED_POSTAL_TRANSFER' })).toBeNull();
    });
});

describe('numbering', () => {
    test('ten digits, prefix included', () => {
        expect(formatDocumentNumber('', 1)).toBe('0000000001');
        expect(formatDocumentNumber('A', 42)).toBe('A000000042');
        expect(formatDocumentNumber('', 9_999_999_999)).toBe('9999999999');
        expect(formatDocumentNumber('', 10_000_000_000)).toBeNull();
        expect(formatDocumentNumber('AB', 100_000_000)).toBeNull();
    });
    test('the next number never goes back, and honours the series start', () => {
        expect(nextDocumentNumber(null, 1)).toBe(1);
        expect(nextDocumentNumber(null, 500)).toBe(500);
        expect(nextDocumentNumber(7, 1)).toBe(8);
        expect(nextDocumentNumber(7, 500)).toBe(500);
        expect(nextDocumentNumber(700, 500)).toBe(701);
    });
    test('the next number is past the floor, whichever of the three is highest', () => {
        expect(nextDocumentNumber(null, 1, 900)).toBe(901);
        expect(nextDocumentNumber(7, 1, 900)).toBe(901);
        expect(nextDocumentNumber(950, 1, 900)).toBe(951);
        expect(nextDocumentNumber(7, 1000, 900)).toBe(1000);
        expect(nextDocumentNumber(null, 1, 9_999_999_998)).toBe(9_999_999_999);
    });
    test('issued on the tax point or within five days after it', () => {
        expect(issueDayAllowed('2026-02-27', '2026-02-27')).toBe(true);
        expect(issueDayAllowed('2026-02-27', '2026-03-04')).toBe(true);
        expect(issueDayAllowed('2026-02-27', '2026-03-05')).toBe(false);
        expect(issueDayAllowed('2026-02-27', '2026-02-26')).toBe(false);
    });
});

describe('credit notes', () => {
    const invoice = [
        { label: 'A', netMinor: 10000, vatRateBp: 2000 },
        { label: 'B', netMinor: 1000, vatRateBp: 900 },
    ];
    test('a credit note fits what the invoice and its notes leave, per rate', () => {
        expect(creditNoteExceeds(invoice, [], [{ label: 'x', netMinor: 10000, vatRateBp: 2000 }])).toEqual([]);
        expect(creditNoteExceeds(invoice, [], [{ label: 'x', netMinor: 10001, vatRateBp: 2000 }])).toEqual([2000]);
        expect(creditNoteExceeds(invoice, [], [{ label: 'x', netMinor: 1, vatRateBp: 0 }])).toEqual([0]);
        const history = [
            { kind: 'CREDIT_NOTE' as const, lines: [{ label: 'c', netMinor: 6000, vatRateBp: 2000 }] },
            { kind: 'DEBIT_NOTE' as const, lines: [{ label: 'd', netMinor: 500, vatRateBp: 2000 }] },
        ];
        expect(creditNoteExceeds(invoice, history, [{ label: 'x', netMinor: 4500, vatRateBp: 2000 }])).toEqual([]);
        expect(creditNoteExceeds(invoice, history, [{ label: 'x', netMinor: 4501, vatRateBp: 2000 }])).toEqual([2000]);
    });
});

describe('rendering', () => {
    test('the same content renders the same bytes and hash', () => {
        const a = renderSalesDocument(content);
        expect(renderSalesDocument({ ...content })).toBe(a);
        expect(renderedSha256(a)).toMatch(/^[0-9a-f]{64}$/);
        expect(a).toContain('No 0000000001');
        expect(a).toContain('Общо / Total: 120.00 EUR');
    });
    test('a rehearsal document says at both ends that it is a test, and nothing else changes', () => {
        const real = renderSalesDocument(content);
        const test = renderSalesDocument(content, undefined, true);
        expect(real).not.toContain(REHEARSAL_MARK);
        expect(test).toBe(`${REHEARSAL_MARK}\n${real}${REHEARSAL_MARK}\n`);
        expect(REHEARSAL_MARK).toContain('ТЕСТ');
        expect(REHEARSAL_MARK).toContain('TEST');
    });
    test('a document issued before July 2028 in euro keeps the hash and the bytes it was issued with', () => {
        // Taken from the build before currencies and the account rule: every stored document is rendered again and compared with these.
        expect(salesContentHash(content)).toBe('c7e664ae6af32199933f2fe8dbd5b833b72847b0a635dc13eb59e18f5db09504');
        expect(renderedSha256(renderSalesDocument(content))).toBe('312f22f923e7c4e07a8c625972b0da34513f603c09b835b413cf558efbfee829');
        const withAccount = { ...content, seller: { ...content.seller, iban: 'BG80BNBG96611020345678' } };
        expect(renderedSha256(renderSalesDocument(withAccount))).toBe('312f22f923e7c4e07a8c625972b0da34513f603c09b835b413cf558efbfee829');
    });
    test('another currency prints its rate, its tax base and its VAT in euro', () => {
        const foreign: SalesContent = { ...content, currency: 'USD', eurRate: '1.17', eurRateDay: '2026-02-09', eurRateSource: 'ECB' };
        const text = renderSalesDocument(foreign);
        expect(text).toContain('Общо / Total: 120.00 USD');
        expect(text).toContain('1 EUR = 1.17 USD (2026-02-09');
        expect(text).toContain('основа / net 85.47 EUR | ДДС / VAT 17.09 EUR');
        expect(salesContentHash(foreign)).not.toBe(salesContentHash({ ...foreign, eurRate: '1.18' }));
    });
    test('the account is printed by every document issued from 1 July 2028', () => {
        const seller = { ...content.seller, iban: 'BG80BNBG96611020345678' };
        expect(renderSalesDocument({ ...content, seller, issueDay: '2028-06-30' })).not.toContain('IBAN');
        expect(renderSalesDocument({ ...content, seller, issueDay: '2028-07-01', kind: 'CREDIT_NOTE' })).toContain('IBAN: BG80BNBG96611020345678');
    });
    test('a changed buyer or line changes the content hash', () => {
        const h = salesContentHash(content);
        expect(salesContentHash({ ...content })).toBe(h);
        expect(salesContentHash({ ...content, buyer: { ...content.buyer, legalName: 'Other' } })).not.toBe(h);
        expect(salesContentHash({ ...content, lines: [{ label: 'Service', netMinor: 10001, vatRateBp: 2000 }] })).not.toBe(h);
    });
});
