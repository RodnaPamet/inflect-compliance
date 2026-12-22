/**
 * What the payee, amount and limit screens send and read (Inflect Business
 * P21): the lists that mirror the server's, the paths, and how a form becomes
 * the body a strict route takes.
 */
import {
    ErpPayeeBody,
    ErpPaymentLimitBody,
    ErpPaymentLimitsQuery,
    ErpPaymentObligationBody,
    ErpPayeesQuery,
    ErpPaymentObligationsQuery,
} from '@/app-layer/schemas/erp/payment-master.schemas';
import { ERP_PAYMENT_APPROVAL_DAYS_MAX } from '@/app-layer/usecases/erp/payment-limits';
import {
    accountTail,
    amountBody,
    billAccountOf,
    commandFor,
    EMPTY_AMOUNT_FORM,
    EMPTY_LIMIT_FORM,
    EMPTY_PAYEE_FORM,
    groupedIban,
    liabilityAccounts,
    limitBody,
    limitsPath,
    obligationsPath,
    payeeBody,
    payeesForAmount,
    payeesPath,
    paymentAccountsPath,
    PAYMENT_MASTER_RELOAD_REASONS,
    PAYMENT_APPROVAL_DAYS_MAX,
    PAYMENT_LIMIT_STATUSES,
    stillOwed,
} from '@/lib/erp/payment-master-ui';

const IBAN = 'BG80BNBG96611020345678';
const BIC = 'BNBGBGSF';
const COMMAND = { commandId: 'erp-test-0001' };
const queryOf = (path: string) => Object.fromEntries(new URL(path, 'http://x').searchParams);

describe('what mirrors the server', () => {
    it('is the same list and the same bound', () => {
        for (const status of PAYMENT_LIMIT_STATUSES) expect(ErpPaymentLimitsQuery.safeParse({ status }).success).toBe(true);
        const shape = ErpPaymentLimitsQuery.shape.status.unwrap();
        expect([...PAYMENT_LIMIT_STATUSES].sort()).toEqual([...shape.options].sort());
        expect(PAYMENT_APPROVAL_DAYS_MAX).toBe(ERP_PAYMENT_APPROVAL_DAYS_MAX);
    });
});

describe('the paths', () => {
    it('carry only filters the server knows, and its strict query takes them', () => {
        const payees = payeesPath('b1', { status: 'PENDING', kind: 'SUPPLIER' }, 'c9');
        expect(payees).toBe('/erp/books/b1/payees?status=PENDING&payeeKind=SUPPLIER&cursor=c9&limit=100');
        expect(ErpPayeesQuery.safeParse(queryOf(payees)).success).toBe(true);
        expect(payeesPath('b1', { status: 'nonsense', kind: 3 })).toBe('/erp/books/b1/payees?limit=100');
        expect(paymentAccountsPath('b1')).toBe('/erp/books/b1/payment-accounts');
        expect(ErpPaymentLimitsQuery.safeParse(queryOf(limitsPath('b1', { status: 'WITHDRAWN' }))).data?.status).toBe('WITHDRAWN');
        expect(ErpPaymentObligationsQuery.safeParse(queryOf(obligationsPath('b1', { status: 'APPROVED', kind: 'TAX' }))).success).toBe(true);
        expect(ErpPaymentLimitsQuery.safeParse(queryOf(limitsPath('b1', { status: 'IN_FORCE', bankAccountId: 'ba1' }))).success).toBe(true);
    });
});

describe('a refused step', () => {
    it('is read again when a payment took the amount meanwhile', () => {
        expect(PAYMENT_MASTER_RELOAD_REASONS.has('ERP_PAYMENT_OBLIGATION_IN_BATCH')).toBe(true);
        expect(PAYMENT_MASTER_RELOAD_REASONS.has('ERP_PAYMENT_LIMIT_NOT_PROPOSER')).toBe(false);
    });
});

describe('a payee', () => {
    const form = { ...EMPTY_PAYEE_FORM, supplierId: 's1', legalName: ' Боря ООД ', iban: 'bg80 bnbg 9661 1020 3456 78', bic: ' bnbgbgsf ' };

    it('is sent with a checked account and the supplier it stands for', () => {
        const { missing, body } = payeeBody(form);
        expect(missing).toBeNull();
        expect(body).toEqual({ payeeKind: 'SUPPLIER', supplierId: 's1', legalName: 'Боря ООД', iban: IBAN, bic: BIC });
        expect(ErpPayeeBody.safeParse({ ...body, ...COMMAND }).success).toBe(true);
    });

    it('names no supplier when it is not one', () => {
        expect(payeeBody({ ...form, payeeKind: 'TAX_AUTHORITY' }).body).not.toHaveProperty('supplierId');
    });

    it.each([
        ['supplier', { supplierId: '' }],
        ['legalName', { legalName: '   ' }],
        ['legalNameLong', { legalName: 'Щ'.repeat(40) }],
        ['iban', { iban: 'BG80BNBG96611020345679' }],
        ['bic', { bic: 'BNBG' }],
    ] as const)('says %s is missing or wrong', (missing, patch) => {
        expect(payeeBody({ ...form, ...patch })).toEqual({ missing, body: null });
    });

    it('is read out in groups, and by its tail in a list', () => {
        expect(groupedIban(IBAN)).toBe('BG80 BNBG 9661 1020 3456 78');
        expect(accountTail('5678')).toBe('•••• 5678');
    });

    it('is compared with a bill only when it stands for a supplier', () => {
        expect(billAccountOf({ payeeKind: 'SUPPLIER', billAccount: 'DIFFERENT' })).toBe('DIFFERENT');
        expect(billAccountOf({ payeeKind: 'OTHER', billAccount: 'NOT_STATED' })).toBeNull();
    });
});

describe('an amount to pay', () => {
    const form = {
        ...EMPTY_AMOUNT_FORM, label: 'VAT March', sourceKey: 'VAT-2026-03', payeeId: 'p1', ledgerAccountId: 'a1', amount: '1250.40', currency: 'eur', dueDay: '2026-04-14', filingId: 'f1',
    };

    it('is the body the route takes', () => {
        const { missing, body } = amountBody(form);
        expect(missing).toBeNull();
        expect(body).toMatchObject({ obligationKind: 'TAX', amount: '1250.40', currency: 'EUR', sourceRevision: 1, filingId: 'f1' });
        expect(ErpPaymentObligationBody.safeParse({ ...body, ...COMMAND }).success).toBe(true);
    });

    it('carries a declaration only for a tax', () => {
        expect(amountBody({ ...form, obligationKind: 'PAYROLL' }).body).not.toHaveProperty('filingId');
    });

    it.each([
        ['label', { label: '' }],
        ['payee', { payeeId: '' }],
        ['amount', { amount: '0' }],
        ['amount', { amount: '12,50' }],
        ['currency', { currency: 'EU' }],
        ['dueDay', { dueDay: '' }],
        ['ledgerAccount', { ledgerAccountId: '' }],
        ['sourceKey', { sourceKey: 'ДДС март' }],
        ['sourceRevision', { sourceRevision: '0' }],
    ] as const)('says %s is missing or wrong', (missing, patch) => {
        expect(amountBody({ ...form, ...patch })).toEqual({ missing, body: null });
    });

    it('offers payees of its kind that are still in use', () => {
        const payees = [
            { id: 'tax', payeeKind: 'TAX_AUTHORITY', status: 'VERIFIED' },
            { id: 'gone', payeeKind: 'TAX_AUTHORITY', status: 'RETIRED' },
            { id: 'ana', payeeKind: 'EMPLOYEE', status: 'PENDING' },
            { id: 'pool', payeeKind: 'OTHER', status: 'VERIFIED' },
            { id: 'shop', payeeKind: 'SUPPLIER', status: 'VERIFIED' },
        ] as const;
        expect(payeesForAmount(payees, 'TAX').map((p) => p.id)).toEqual(['tax']);
        expect(payeesForAmount(payees, 'PAYROLL').map((p) => p.id)).toEqual(['ana', 'pool']);
    });

    it('offers liability accounts of its currency that anybody may post to', () => {
        const base = { code: '453', label: 'VAT', currency: null, nature: 'CREDIT', restricted: false, requiredDimensions: [] as string[] };
        const accounts = [
            { ...base, id: 'ok' },
            { ...base, id: 'eur', currency: 'EUR' },
            { ...base, id: 'usd', currency: 'USD' },
            { ...base, id: 'debit', nature: 'DEBIT' },
            { ...base, id: 'restricted', restricted: true },
            { ...base, id: 'dimension', requiredDimensions: ['PROJECT'] },
        ];
        expect(liabilityAccounts(accounts, 'EUR').map((a) => a.id)).toEqual(['ok', 'eur']);
    });

    it('is owed only while it may still be paid', () => {
        expect((['PROPOSED', 'APPROVED', 'REJECTED', 'WITHDRAWN'] as const).filter((status) => stillOwed({ status }))).toEqual(['PROPOSED', 'APPROVED']);
    });
});

describe('a payment limit', () => {
    const form = { ...EMPTY_LIMIT_FORM, bankAccountId: 'ba1', debtorBic: BIC, instructionMax: '1000', batchMax: '5000', dayMax: '8000' };

    it('is the body the route takes, with no second approver when none is named', () => {
        const { missing, body } = limitBody(form);
        expect(missing).toBeNull();
        expect(body).toEqual({ bankAccountId: 'ba1', debtorBic: BIC, instructionMax: '1000', batchMax: '5000', dayMax: '8000', secondApproverFrom: null, approvalDays: 5 });
        expect(ErpPaymentLimitBody.safeParse({ ...body, ...COMMAND }).success).toBe(true);
    });

    it.each([
        ['bankAccount', { bankAccountId: '' }],
        ['debtorBic', { debtorBic: 'x' }],
        ['instructionMax', { instructionMax: '' }],
        ['batchMax', { batchMax: '-1' }],
        ['dayMax', { dayMax: 'many' }],
        ['order', { batchMax: '999.99' }],
        ['order', { dayMax: '4999' }],
        ['secondApproverFrom', { secondApproverFrom: 'a lot' }],
        ['approvalDays', { approvalDays: '31' }],
        ['approvalDays', { approvalDays: '0' }],
    ] as const)('says %s is missing or wrong', (missing, patch) => {
        expect(limitBody({ ...form, ...patch })).toEqual({ missing, body: null });
    });
});

describe('the command id', () => {
    it('is kept while the input is the same and renewed when it changes', () => {
        const first = commandFor(null, { a: 1 }, 'erp-payee');
        expect(commandFor(first, { a: 1 }, 'erp-payee')).toBe(first);
        const second = commandFor(first, { a: 2 }, 'erp-payee');
        expect(second.commandId).not.toBe(first.commandId);
    });
});
