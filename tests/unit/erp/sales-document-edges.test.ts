/**
 * The edges of a sales document and of its journal: numbers and days that
 * cannot be, what is printed when a value is missing, a document of tax alone,
 * a rate carried on every line, and values ERP refuses to read.
 */
import { billPostingPlan, salesPostingPlan, type SalesPostingDocument } from '@/lib/erp/document-posting';
import { erpCurrency, erpDecimal, erpPercentToBp, erpRegistrationNumber } from '@/lib/erp/normalize';
import { formatDocumentNumber, issueDayAllowed, renderSalesDocument, type SalesContent } from '@/lib/erp/sales';

const content: SalesContent = {
    kind: 'CREDIT_NOTE', advance: false, documentNumber: '0000000002', relatesToNumber: '0000000001', noteReason: 'Returned goods',
    taxPointDay: '2026-02-10', issueDay: '2026-02-12', dueDay: null, currency: 'EUR',
    seller: { entityLabel: 'Synthetic Ltd', taxpayerId: '123456789', vatNumber: null },
    buyer: { customerNumber: 1, legalName: 'Buyer OOD', partyKind: 'COMPANY', countryCode: 'BG', vatNumber: null, companyNumber: null },
    lines: [{ label: 'Service', netMinor: 10000, vatRateBp: 2000 }], vatRegistered: true, paymentChannel: 'BANK_TRANSFER',
};

describe('a document number', () => {
    it.each<[string, string, number]>([
        ['a prefix in lower case', 'inv', 1], ['a prefix of ten characters', 'ABCDEFGHIJ', 1], ['the number zero', 'A', 0], ['a number below zero', '', -1], ['half a number', '', 1.5],
    ])('is not given for %s', (_name, prefix, n) => {
        expect(formatDocumentNumber(prefix, n)).toBeNull();
    });
});

describe('the issue day', () => {
    it('is not allowed when either day is not one', () => {
        expect([issueDayAllowed('2026-02-10', '2026-02-12'), issueDayAllowed('not a day', '2026-02-12'), issueDayAllowed('2026-02-10', '')]).toEqual([true, false, false]);
    });
});

describe('the printed document', () => {
    it('names the invoice a note corrects and why, and a dash where a value is missing', () => {
        const lineOf = (over: Partial<SalesContent>, starts: string) => renderSalesDocument({ ...content, ...over }).split('\n').find((l) => l.startsWith(starts));
        expect(lineOf({}, 'Към фактура')).toBe('Към фактура / Relates to invoice: 0000000001 (Returned goods)');
        expect(lineOf({ noteReason: null }, 'Към фактура')).toBe('Към фактура / Relates to invoice: 0000000001 (-)');
        expect(lineOf({ documentNumber: null }, 'No ')).toBe('No -');
    });

    it('keeps the minus sign of an amount below one', () => {
        const text = renderSalesDocument({ ...content, lines: [{ label: 'Discount', netMinor: -50, vatRateBp: 0 }] });
        expect(text).toContain('Общо / Total: -0.50 EUR');
    });
});

describe('the journal of a document', () => {
    const doc: SalesPostingDocument = {
        kind: 'INVOICE', advance: false, taxPointDay: '2026-02-10', documentNumber: '0000000001', customerId: 'cust-1', currency: 'USD', netMinor: 40000, vatMinor: 8000, grossMinor: 48000,
    };
    const accounts = { receivable: '411', revenue: '703', vat: '4532', accrual: '499' };
    const planned = (over: Partial<SalesPostingDocument>, day = doc.taxPointDay, rate?: string) => {
        const r = salesPostingPlan({ ...doc, ...over }, accounts, day, rate);
        if ('refused' in r) throw new RangeError(r.refused);
        return r.plan;
    };

    it('carries the rate on every line, and no rate when there is none', () => {
        const rated = planned({}, '2026-03-15', '0.92').flatMap((p) => p.lines.map((l) => l.rate));
        expect(rated).toEqual(['0.92', '0.92', '0.92', '0.92', '0.92']);
        expect(planned({}).flatMap((p) => p.lines).some((l) => 'rate' in l)).toBe(false);
    });

    it('has no revenue line, and nothing to recognise, for a document of tax alone', () => {
        const taxOnly = { netMinor: 0, vatMinor: 8000, grossMinor: 8000 };
        for (const day of [doc.taxPointDay, '2026-03-15']) {
            const plan = planned(taxOnly, day);
            expect(plan.map((p) => p.effectType)).toEqual(['BILLING']);
            expect(plan[0].lines.map((l) => [l.accountCode, l.side, l.amount])).toEqual([['411', 'DEBIT', '80.00'], ['4532', 'CREDIT', '80.00']]);
        }
    });

    it('has no expense line for a bill of recoverable tax alone, and an expense when the tax is not recoverable', () => {
        const bill = { documentDay: '2026-02-10', billNumber: 'B-1', supplierId: 's1', currency: 'EUR', netMinor: 0, vatMinor: 2000, grossMinor: 2000 };
        const linesOf = (recoverable: boolean) => {
            const r = billPostingPlan(bill, { expense: '602', payable: '401', vat: '4531' }, recoverable, '1.1');
            if ('refused' in r) throw new RangeError(r.refused);
            return r.plan.lines.map((l) => [l.accountCode, l.side, l.amount, l.rate]);
        };
        expect(linesOf(true)).toEqual([['4531', 'DEBIT', '20.00', '1.1'], ['401', 'CREDIT', '20.00', '1.1']]);
        expect(linesOf(false)).toEqual([['602', 'DEBIT', '20.00', '1.1'], ['401', 'CREDIT', '20.00', '1.1']]);
    });
});

describe('a value ERP is not given, or cannot keep', () => {
    it('is null, never an empty or a rounded one', () => {
        expect([erpCurrency(null), erpCurrency(undefined), erpCurrency('eu')]).toEqual([null, null, null]);
        expect([erpDecimal(null), erpDecimal(undefined), erpDecimal('')]).toEqual([null, null, null]);
        expect([erpRegistrationNumber(null, 'BG'), erpRegistrationNumber(undefined, 'BG')]).toEqual([null, null]);
        expect([erpPercentToBp('20.55'), erpPercentToBp('20.555'), erpPercentToBp(null), erpPercentToBp('100.01')]).toEqual([2055, null, null, null]);
    });
});
