/**
 * НАП's payment codes, and what a return leaves to pay (P31). A code nobody
 * read stays unknown, no account of НАП is anywhere in the product, and a
 * figure that cannot be read offers nothing rather than a zero or a guess.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DECLARED_LIABILITIES } from '@/lib/erp/declarations/payments';
import {
    citDueOf, isNapPaymentCode, NAP_PAYMENT_CODE_NAMES, NAP_PAYMENT_CODES, NAP_PAYMENT_CURRENCY, napCodeForReturn, napCodeForSource,
    PAYABLE_RETURN_KINDS, returnPaymentKey, vatDueOf,
} from '@/lib/erp/nap-payments';
import { amountBody, EMPTY_AMOUNT_FORM, napPaymentToMake, periodWords, takesNapCode, type ObligationWire } from '@/lib/erp/payment-master-ui';
import { repoRelativeFiles } from '../../helpers/repo-files';

describe('the codes', () => {
    it('are the four read from НАП, each named in both languages', () => {
        expect([...NAP_PAYMENT_CODES]).toEqual(['110000', '551111', '561111', '581111']);
        for (const code of NAP_PAYMENT_CODES) {
            expect(NAP_PAYMENT_CODE_NAMES[code].bg).toMatch(/^[А-Я][а-я ]+$/);
            expect(NAP_PAYMENT_CODE_NAMES[code].en).toMatch(/^[A-Z][a-z ]+$/);
        }
        for (const other of ['110001', '11', '', 110000, null, undefined]) expect(isNapPaymentCode(other)).toBe(false);
        expect(NAP_PAYMENT_CURRENCY).toBe('EUR');
    });

    it('give every declared liability its own, and none to the one nobody read', () => {
        expect(Object.fromEntries(DECLARED_LIABILITIES.map((l) => [l, napCodeForSource(l)]))).toEqual({
            STATE_INSURANCE: '551111', HEALTH_INSURANCE: '561111', SUPPLEMENTARY_PENSION: '581111', INCOME_TAX: '110000', PROFESSIONAL_PENSION: null,
        });
        for (const word of ['', 'VAT', 'toString', '__proto__']) expect(napCodeForSource(word)).toBeNull();
    });

    it('send the value added tax and the profit tax to the central budget', () => {
        for (const kind of PAYABLE_RETURN_KINDS) expect(napCodeForReturn(kind)).toBe('110000');
    });

    it('come with no account: none of НАП is written anywhere in the program or its words', () => {
        const files = repoRelativeFiles().filter((f) => f.startsWith('messages/') || (f.startsWith('src/') && /\.(ts|tsx|json)$/.test(f) && /(nap|Nap|payments|payment-master|mandates|declarations)/.test(f)));
        expect(files).toContain('src/lib/erp/nap-payments.ts');
        expect(files).toContain('messages/bg.json');
        // НАП's accounts are all kept by the national bank, whose code starts like this in either spelling.
        const account = /BG\d{2}\s?BNB[GR]|\bBNBGBG[A-Z]{2}\b/i;
        expect('BG00 BNBG 9661').toMatch(account);
        for (const file of files) expect([file, account.test(readFileSync(resolve(__dirname, '../../..', file), 'utf8'))]).toEqual([file, false]);
    });
});

describe('what a return leaves to pay', () => {
    it('is box 71 of a value added tax return, in whole cents', () => {
        expect(vatDueOf({ '50': '20000', '71': '12345' })).toBe(12345);
        // The covered part of box 50 is not asked for again.
        expect(vatDueOf({ '50': '20000', '71': '0' })).toBeNull();
        for (const boxes of [{ '50': '20000' }, { '71': '-5' }, { '71': '12.34' }, { '71': 'x' }, { '71': null }, { '71': '' }, null, 'x', undefined]) expect(vatDueOf(boxes)).toBeNull();
    });

    it('is the balance of a profit tax return and each instalment of the year it declares them for', () => {
        const nextAdvances = { year: 2027, instalments: [{ part: 'Q1', dueDay: '2027-04-15', amountMinor: '50000' }, { part: 'Q2', dueDay: '2027-06-15', amountMinor: '0' }, { part: 'Q3', dueDay: '2027-09-15', amountMinor: '7' }] };
        expect(citDueOf('2026', { balanceMinor: '150000', nextAdvances }, '2027-06-30')).toEqual([
            { kind: 'CIT_ANNUAL_RETURN', period: '2026', amountMinor: 150000, dueDay: '2027-06-30' },
            { kind: 'CIT_ADVANCE', period: '2027-Q1', amountMinor: 50000, dueDay: '2027-04-15' },
            { kind: 'CIT_ADVANCE', period: '2027-Q3', amountMinor: 7, dueDay: '2027-09-15' },
        ]);
        // Overpaid or exactly paid: nothing to pay, and never an amount below zero.
        for (const balanceMinor of ['0', '-4000', 'x']) expect(citDueOf('2026', { balanceMinor, nextAdvances: null }, '2027-06-30')).toEqual([]);
    });

    it('has one key for one return, and never the same for two', () => {
        const keys = PAYABLE_RETURN_KINDS.map((k) => returnPaymentKey(k, '2026'));
        expect(keys).toEqual(['vat:2026', 'cit:2026', 'cit-advance:2026']);
    });
});

describe('on the screens', () => {
    it('reads a period as a month, a quarter or a year, and says nothing of another', () => {
        expect(periodWords('2027-01')).toEqual({ key: 'month', values: { month: '01', year: '2027' } });
        expect(periodWords('2027-Q3')).toEqual({ key: 'quarter', values: { quarter: '3', year: '2027' } });
        expect(periodWords('2026')).toEqual({ key: 'year', values: { year: '2026' } });
        for (const p of ['2027-13', '2027-00', '2027-Q5', '2027-01-01', '']) expect(periodWords(p)).toBeNull();
    });

    it('sends a code for a tax and for nothing else', () => {
        const tax = {
            ...EMPTY_AMOUNT_FORM, obligationKind: 'TAX' as const, label: 'VAT', payeeId: 'p', ledgerAccountId: 'l', amount: '1.00', dueDay: '2027-02-14', sourceKey: 'vat:2027-01', napPaymentCode: '110000' as const,
        };
        expect(takesNapCode(tax)).toBe(true);
        expect(amountBody(tax).body).toMatchObject({ napPaymentCode: '110000' });
        // A kind or a currency changed after the code was picked takes the code off.
        for (const other of [{ ...tax, obligationKind: 'PAYROLL' as const }, { ...tax, currency: 'USD' }]) {
            expect(takesNapCode(other)).toBe(false);
            expect(amountBody(other).body).toMatchObject({ amount: '1.00' });
            expect(amountBody(other).body).not.toHaveProperty('napPaymentCode');
        }
    });

    it('shows the details only while something of the amount is owed, in euro, to somebody who may see it', () => {
        const facts = { code: '110000' as const, taxpayerId: '123456789', document: null };
        const owed = { redacted: false, napPayment: facts, status: 'APPROVED', currency: 'EUR', remaining: '40.00', dueDay: '2027-02-14' } as unknown as ObligationWire;
        expect(napPaymentToMake(owed)).toEqual({ amount: '40.00', dueDay: '2027-02-14', facts });
        const hidden: Array<Partial<Record<keyof ObligationWire, unknown>>> = [
            { redacted: true }, { napPayment: null }, { status: 'WITHDRAWN' }, { status: 'REJECTED' }, { currency: 'USD' }, { remaining: '0.00' }, { remaining: null }, { dueDay: null },
        ];
        for (const change of hidden) expect([change, napPaymentToMake({ ...owed, ...change } as ObligationWire)]).toEqual([change, null]);
    });
});
