/** What the salary payments panel works out from the server's answer (Inflect Business P24.2). */
import en from '../../../messages/en.json';
import bg from '../../../messages/bg.json';
import { SALARY_PAYMENT_EXCLUSIONS, type SalaryPaymentRow, type SalaryPaymentView } from '@/app-layer/usecases/erp/hr/payroll/instruction-payments';
import { fixPathOf, missingAccess, registrationOf, registrationResult, SALARY_EXCLUSIONS, standingOf } from '@/lib/erp/payroll/salary-payments-ui';

const item = (over: Partial<SalaryPaymentView> = {}) => ({ instructionKey: 'k-1', state: 'READY', code: null, duplicates: [], obligation: null, ...over }) as SalaryPaymentView;
const asked = (over = {}) => item({ state: 'ASKED', obligation: { id: 'o-1', version: 1, status: 'PROPOSED', amount: '812.34', inPayments: '0.00', paid: '0.00', ...over } as SalaryPaymentView['obligation'] });

it('knows every reason the server gives, with words in both languages', () => {
    expect([...SALARY_EXCLUSIONS].sort()).toEqual([...SALARY_PAYMENT_EXCLUSIONS].sort());
    for (const messages of [en, bg]) expect(Object.keys(messages.modules.erp.salaryPayments.exclusion).sort()).toEqual([...SALARY_EXCLUSIONS].sort());
});

it('names one kind of missing access at a time', () => {
    expect(missingAccess({ bank: false, treasury: false, records: false })).toBe('PAYMENTS');
    expect(missingAccess({ bank: false, treasury: true, records: true })).toBe('BANK');
    expect(missingAccess({ bank: true, treasury: true, records: false })).toBe('RECORDS');
    expect(missingAccess({ bank: true, treasury: true, records: true })).toBeNull();
});

it('calls a salary paid only once all of it is paid', () => {
    expect(standingOf(item())).toBe('READY');
    expect(standingOf(asked())).toBe('PROPOSED');
    expect(standingOf(asked({ status: 'APPROVED' }))).toBe('APPROVED');
    expect(standingOf(asked({ status: 'APPROVED', inPayments: '812.34' }))).toBe('IN_PAYMENTS');
    expect(standingOf(asked({ status: 'APPROVED', paid: '100.00' }))).not.toBe('PAID');
    expect(standingOf(asked({ status: 'APPROVED', paid: '812.34' }))).toBe('PAID');
});

it('acknowledges only the duplicates of what was chosen, by id', () => {
    const items = [item(), item({ instructionKey: 'k-2', state: 'EXCLUDED', code: 'POSSIBLE_DUPLICATE', duplicates: ['o-9', 'o-8'] }), item({ instructionKey: 'k-3', state: 'EXCLUDED', code: 'PAYEE_MISSING' })];
    expect(registrationOf(items, new Set(['k-1', 'k-3']))).toEqual({ instructionKeys: ['k-1'] });
    expect(registrationOf(items, new Set(['k-1', 'k-2']))).toEqual({ instructionKeys: ['k-1', 'k-2'], acknowledgedDuplicates: ['o-8', 'o-9'] });
});

it('counts what a registration came to, and points to the page that puts a reason right', () => {
    const rows = ['CREATED', 'EXISTING', 'EXCLUDED', 'CREATED'].map((outcome) => ({ outcome })) as SalaryPaymentRow[];
    expect(registrationResult(rows)).toEqual({ created: 2, existing: 1, excluded: 1 });
    expect(fixPathOf(item({ code: 'PAYEE_MISSING' }), 'b-1')).toBe('/erp/payments/payees?book=b-1');
    expect(fixPathOf(item({ code: 'WITHDRAWN' }), 'b-1')).toBeNull();
});
