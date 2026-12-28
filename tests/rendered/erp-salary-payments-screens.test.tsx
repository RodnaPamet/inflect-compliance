/** @jest-environment jsdom */
/**
 * Paying the salaries of an approved pay run (Inflect Business P24.2): who may
 * see it, how each payment stands, and what asking for it sends.
 */
import { fireEvent, render, screen } from '@testing-library/react';
import { bindDateLocale } from '@inflect/ui/lib/format-date';
import type { SalaryPaymentView } from '@/app-layer/usecases/erp/hr/payroll/instruction-payments';
import { SALARY_EXCLUSIONS, type SalaryPaymentsViewer } from '@/lib/erp/payroll/salary-payments-ui';
import { api, resetApi, settle } from '../helpers/erp-hr-time-doubles';
import { eur, language } from '../helpers/erp-payroll-screens';

jest.mock('next-intl', () => jest.requireActual('../helpers/erp-payroll-screens').payrollIntlDouble);
jest.mock('next/navigation', () => jest.requireActual('../helpers/erp-payroll-screens').recordedNavigationDouble);
jest.mock('@/lib/tenant-context-provider', () => ({
    ...jest.requireActual('@/lib/tenant-context-provider'),
    ...jest.requireActual('../helpers/erp-hr-time-doubles').tenantDouble,
}));
jest.mock('@/lib/hooks/use-tenant-swr', () => jest.requireActual('../helpers/erp-payroll-screens').swrOrErrorDouble);
jest.mock('@/components/ui/tooltip', () => jest.requireActual('../helpers/erp-hr-time-doubles').tooltipDouble);

import { SalaryPaymentsPanel } from '@/app/t/[tenantSlug]/(app)/erp/hr/payroll/[runId]/SalaryPaymentsPanel';

const PATH = '/erp/hr/payroll/runs/run-1/payments';
const EVERYTHING: SalaryPaymentsViewer = { bank: true, treasury: true, records: true };
const byId = (id: string) => document.getElementById(id);
const press = async (id: string) => {
    fireEvent.click(byId(id)!);
    await settle();
};
const row = (employmentId: string) => document.querySelector(`[data-salary-payment="${employmentId}"]`)!;

const item = (at: number, over: Partial<SalaryPaymentView> = {}): SalaryPaymentView => ({
    instructionKey: `k-${at}`, employmentId: `e-${at}`, payee: `Person ${at}`, amount: `${at}00.00`, payOn: '2026-08-05', accountChangedSinceApproval: false,
    state: 'READY', code: null, duplicates: [], paid: '0.00', obligation: null, ...over,
});
const asked = (over: Partial<NonNullable<SalaryPaymentView['obligation']>> = {}): Partial<SalaryPaymentView> => ({
    state: 'ASKED', obligation: { id: 'o-1', version: 1, status: 'PROPOSED', amount: '300.00', inPayments: '0.00', paid: '0.00', ...over },
});
async function show(items: SalaryPaymentView[], { register = true, viewer = EVERYTHING } = {}) {
    api.stored.set(PATH, { bookId: 'b-1', currency: 'EUR', items, can: { register } });
    render(<SalaryPaymentsPanel runId="run-1" viewer={viewer} />);
    if (byId('erp-salary-payments-show')) await press('erp-salary-payments-show');
}

beforeEach(() => {
    language.now = 'en';
    bindDateLocale('en');
    resetApi('/t/acme/erp/hr/payroll/run-1');
});

describe('who may see the salary payments', () => {
    it.each([
        ['PAYMENTS', { ...EVERYTHING, treasury: false }, 'You need access to payments'],
        ['BANK', { ...EVERYTHING, bank: false }, 'You need access to bank details'],
        ['RECORDS', { ...EVERYTHING, records: false }, 'Somebody who keeps the accounting records asks for them.'],
    ])('says in words that access is missing: %s', async (code, viewer, words) => {
        await show([item(1)], { viewer, register: false });
        expect(byId(`erp-salary-payments-missing-${code}`)).toHaveTextContent(words);
        // No name of a permission is shown.
        expect(document.body.textContent).not.toMatch(/erp[._]/);
        expect(byId('erp-salary-payments-register')).toBeNull();
        expect(api.read.length > 0).toBe(viewer.treasury);
    });

    it('reads nobody’s pay until somebody asks for it', () => {
        render(<SalaryPaymentsPanel runId="run-1" viewer={EVERYTHING} />);
        expect(api.read).toEqual([]);
    });
});

describe('how each salary stands', () => {
    it('tells asked for, approved, in payments and paid apart', async () => {
        await show([
            item(1), item(2, asked()), item(3, asked({ status: 'APPROVED' })), item(4, asked({ status: 'APPROVED', inPayments: '300.00' })), item(5, asked({ status: 'APPROVED', paid: '300.00' })),
        ]);
        expect(row('e-1')).toHaveTextContent('Ready');
        expect(row('e-1')).toHaveTextContent(eur(10000));
        expect(row('e-2')).toHaveTextContent('Waiting for approval');
        expect(row('e-3')).toHaveTextContent('Approved for payment');
        expect(row('e-3')).not.toHaveTextContent('Paid');
        expect(row('e-4')).toHaveTextContent('In payments');
        expect(row('e-5')).toHaveTextContent('Paid');
        expect(row('e-2').querySelector('a')).toHaveAttribute('href', '/t/acme/erp/payments/amounts?book=b-1&amount=o-1');
    });

    it.each(['en', 'bg'] as const)('gives every reason in words, %s', async (lang) => {
        language.now = lang;
        bindDateLocale(lang);
        await show(SALARY_EXCLUSIONS.map((code, i) => item(i + 1, { state: 'EXCLUDED', code })), { register: false });
        const said = SALARY_EXCLUSIONS.map((_, i) => row(`e-${i + 1}`).querySelector('p')!.textContent);
        expect(new Set(said).size).toBe(SALARY_EXCLUSIONS.length);
        expect(row('e-6').querySelector('a')).toHaveAttribute('href', '/t/acme/erp/payments/payees?book=b-1');
        if (lang === 'bg') expect(said.join(' ')).not.toMatch(/[A-Za-z]{3,}/);
    });
});

describe('asking for payment', () => {
    it('sends every ready one, and says who acts next', async () => {
        await show([item(2), item(1), item(3, asked())]);
        await press('erp-salary-payments-register');
        api.answers.push({ status: 200, body: { items: [{ instructionKey: 'k-1', outcome: 'CREATED' }, { instructionKey: 'k-2', outcome: 'CREATED' }] } });
        await press('salary-register-submit');
        expect(api.sent).toEqual([{ url: `/api/t/acme${PATH}`, method: 'POST', body: { instructionKeys: ['k-1', 'k-2'], commandId: expect.any(String) } }]);
        expect(byId('erp-salary-payments-result')).toHaveTextContent('2 payments were asked for');
        expect(byId('erp-salary-payments-result')).toHaveTextContent('Another person approves them in payments.');
        expect(api.reread).toContain(PATH);
    });

    it('leaves a possible duplicate out until it is ticked, then names what it repeats', async () => {
        await show([item(1), item(2, { state: 'EXCLUDED', code: 'POSSIBLE_DUPLICATE', duplicates: ['o-8', 'o-7'] })]);
        await press('erp-salary-payments-register');
        expect(byId('salary-register-twice')).not.toBeNull();
        fireEvent.click(byId('salary-register-e-1')!);
        await press('salary-register-submit');
        expect(byId('salary-register-error')).toHaveTextContent('Choose at least one person.');
        expect(api.sent).toEqual([]);
        fireEvent.click(byId('salary-register-e-2')!);
        api.answers.push({ status: 200, body: { items: [{ instructionKey: 'k-2', outcome: 'EXCLUDED', code: 'PAYEE_NOT_VERIFIED' }] } });
        await press('salary-register-submit');
        expect(api.sent[0].body).toMatchObject({ instructionKeys: ['k-2'], acknowledgedDuplicates: ['o-7', 'o-8'] });
        expect(byId('erp-salary-payments-result')).toHaveTextContent('Nothing new was asked for');
        expect(byId('erp-salary-payments-result')).toHaveTextContent('1 was not asked for.');
    });

    it('keeps the command when no answer came, and makes a new one for another choice', async () => {
        await show([item(1), item(2)]);
        await press('erp-salary-payments-register');
        api.answers.push('lost', 'lost', 'lost');
        await press('salary-register-submit');
        expect(byId('salary-register-no-answer')).not.toBeNull();
        await press('salary-register-submit');
        fireEvent.click(byId('salary-register-e-2')!);
        await press('salary-register-submit');
        const [first, again, other] = api.sent.map((s) => s.body);
        expect(again).toEqual(first);
        expect(other.instructionKeys).toEqual(['k-1']);
        expect(other.commandId).not.toBe(first.commandId);
    });
});

it('has a title in both languages', () => {
    language.now = 'bg';
    render(<SalaryPaymentsPanel runId="run-1" viewer={EVERYTHING} />);
    expect(screen.getByRole('heading', { level: 2 }).textContent).toMatch(/^[^A-Za-z]+$/);
});
