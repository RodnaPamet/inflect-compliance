/** @jest-environment jsdom */
/**
 * A declared month (Inflect Business P24): payroll beside what was accepted,
 * who still needs something, putting the month on hold, and the amounts to pay
 * proposed from it.
 */
import { fireEvent, render, screen } from '@testing-library/react';
import { api, resetApi, settle } from '../helpers/erp-hr-time-doubles';
import { eur, failing, language } from '../helpers/erp-payroll-screens';
import { BOOKS, declarationOf, disputeOf, monthOf, paymentsOf } from '../helpers/erp-declaration-screens';
import { bindDateLocale } from '@inflect/ui/lib/format-date';

jest.mock('next-intl', () => jest.requireActual('../helpers/erp-payroll-screens').payrollIntlDouble);
jest.mock('next/navigation', () => jest.requireActual('../helpers/erp-payroll-screens').recordedNavigationDouble);
jest.mock('@/lib/tenant-context-provider', () => ({
    ...jest.requireActual('@/lib/tenant-context-provider'),
    ...jest.requireActual('../helpers/erp-hr-time-doubles').tenantDouble,
}));
jest.mock('@/lib/hooks/use-tenant-swr', () => jest.requireActual('../helpers/erp-payroll-screens').swrOrErrorDouble);
jest.mock('@/components/ui/combobox', () => jest.requireActual('../helpers/erp-hr-time-doubles').comboboxDouble);
jest.mock('@/components/ui/tooltip', () => jest.requireActual('../helpers/erp-hr-time-doubles').tooltipDouble);

import { MonthClient } from '@/app/t/[tenantSlug]/(app)/erp/hr/declarations/month/MonthClient';
import { DeclarationClient } from '@/app/t/[tenantSlug]/(app)/erp/hr/declarations/[declarationId]/DeclarationClient';

const MONTH = '/erp/hr/declarations/month?bookId=b-1&declarationKind=CONTRIBUTIONS&periodLabel=2026-07';
const DISPUTES = '/erp/hr/declarations/disputes?bookId=b-1&declarationKind=CONTRIBUTIONS&periodLabel=2026-07';
const PAYMENTS = '/erp/hr/declarations/d-1/payments';
const byId = (id: string) => document.getElementById(id);
const press = async (id: string) => {
    fireEvent.click(byId(id)!);
    await settle();
};
const pick = (id: string, value: string) => fireEvent.change(screen.getByTestId(id), { target: { value } });
const show = () => render(<MonthClient books={BOOKS as never} initialBookId="b-1" initialKind="CONTRIBUTIONS" initialMonth="2026-07" thisMonth="2026-08" />);
const inDoubt = (over = {}) => api.stored.set(DISPUTES, { items: [disputeOf(over)], can: { open: true } });

beforeEach(() => {
    language.now = 'en';
    bindDateLocale('en');
    failing.clear();
    resetApi('/t/acme/erp/hr/declarations/month');
    api.stored.set(DISPUTES, { items: [], can: { open: true } });
});

describe('a month compared', () => {
    it('shows each liability as payroll and the authority have it, and who comes first', () => {
        api.stored.set(MONTH, monthOf());
        show();
        const compared = screen.getByTestId('compared-STATE_INSURANCE');
        for (const minor of [51240, 25620, 50000, 1240]) expect(compared).toHaveTextContent(eur(minor));
        const people = screen.getByTestId('erp-month-people-table');
        expect(people.textContent!.indexOf('Ivan Petrov')).toBeLessThan(people.textContent!.indexOf('Mila Georgieva'));
        expect(people).toHaveTextContent('1207');
        expect(people).toHaveTextContent('2200-77');
        expect(screen.getByText('Not reconciled yet')).toBeInTheDocument();
    });

    it('is reconciled only when the server says so, whatever the difference reads', () => {
        const zero = monthOf();
        api.stored.set(MONTH, { ...zero, liabilities: zero.liabilities.map((l) => ({ ...l, acceptedColumns: '512.40', difference: '0.00' })) });
        show();
        expect(screen.queryByText('Reconciled')).toBeNull();
    });

    it('says that nothing is there rather than that it agrees', () => {
        api.stored.set(MONTH, monthOf({ liabilities: [], people: [], declarations: [] }));
        show();
        expect(screen.getByText('Nothing in this month')).toBeInTheDocument();
        expect(screen.queryByText('Reconciled')).toBeNull();
    });

    it('says a month could not be read', () => {
        failing.set(MONTH, new Error('down'));
        show();
        expect(byId('erp-month-error')).not.toBeNull();
    });
});

describe('a month on hold', () => {
    it('is put there with a reason, and says what stops', async () => {
        api.stored.set(MONTH, monthOf());
        show();
        await press('erp-month-dispute-open');
        await press('erp-dispute-open-submit');
        expect(api.sent).toEqual([]);
        pick('erp-dispute-open-code', 'FIGURES_DIFFER');
        api.answers.push({ status: 201, body: {} });
        inDoubt();
        await press('erp-dispute-open-submit');
        expect(api.sent[0]).toEqual({
            url: '/api/t/acme/erp/hr/declarations/disputes', method: 'POST',
            body: { bookId: 'b-1', declarationKind: 'CONTRIBUTIONS', periodLabel: '2026-07', openCode: 'FIGURES_DIFFER' },
        });
        expect(byId('erp-month-dispute-stopped')).toHaveTextContent('nothing more of it is handed off or proposed for payment');
        expect(api.reread).toContain(MONTH);
    });

    it('is closed with what was checked, on the version shown', async () => {
        api.stored.set(MONTH, monthOf({ disputed: true }));
        inDoubt();
        show();
        await press('erp-month-dispute-close');
        pick('erp-dispute-close-code', 'CORRECTION_NEEDED');
        await press('erp-dispute-close-submit');
        expect(byId('erp-dispute-close-error')).toHaveTextContent('Write what you checked.');
        fireEvent.change(byId('erp-dispute-close-note')!, { target: { value: ' Checked in the portal ' } });
        api.answers.push({ status: 200, body: {} });
        await press('erp-dispute-close-submit');
        expect(api.sent[0]).toMatchObject({ url: '/api/t/acme/erp/hr/declarations/disputes/x-1/close', body: { expectedVersion: 1, closeCode: 'CORRECTION_NEEDED', note: 'Checked in the portal' } });
    });

    it('says who closes it when the reader may not', () => {
        api.stored.set(MONTH, monthOf({ disputed: true }));
        inDoubt({ can: { close: false } });
        show();
        expect(byId('erp-month-dispute-close')).toBeNull();
        expect(byId('erp-month-dispute')).toHaveTextContent('Somebody who approves payroll');
    });
});

describe('what the month owes', () => {
    const PAYEE = { id: 'p-1', status: 'VERIFIED', legalName: 'National Revenue Agency', ibanTail: '4455' };
    const showPayments = (over = {}) => {
        api.stored.set('/erp/hr/declarations/d-1', declarationOf({ status: 'APPROVED', outcome: 'ACCEPTED' }));
        api.stored.set(PAYMENTS, paymentsOf(over));
        render(<DeclarationClient declarationId="d-1" viewer={{ treasury: true }} initialTab="payments" today="2026-08-12" />);
    };
    const payeesRead = () => {
        for (const path of new Set(api.read)) if (path.includes('payees')) api.stored.set(path, { items: [PAYEE], nextCursor: null });
    };

    it('never says that an accepted filing paid anything', () => {
        showPayments();
        expect(byId('erp-declaration-payments')).toHaveTextContent('Filing and paying are separate.');
        expect(screen.getByTestId('owed-STATE_INSURANCE')).toHaveTextContent('Not proposed yet');
    });

    it('stops on a payment that looks the same until a person says it is another', async () => {
        showPayments();
        await press('erp-declaration-payments-propose');
        payeesRead();
        // Read again from the start now that the payees are known.
        fireEvent.click(screen.getByRole('button', { name: 'Close' }));
        await settle();
        await press('erp-declaration-payments-propose');
        api.stored.set('/erp/payment-obligations/o-9', { id: 'o-9', redacted: false, label: 'Contributions July', amount: '512.40', dueDay: '2026-08-25' });
        api.answers.push(
            { status: 409, body: { error: { code: 'CONFLICT', message: 'Looks the same.', details: { reason: 'ERP_DECLARATION_POSSIBLE_DUPLICATE', obligationIds: ['o-9'] } } } },
            { status: 200, body: { results: [{ liability: 'STATE_INSURANCE', outcome: 'PROPOSED' }] } },
        );
        await press('erp-propose-payments-submit');
        expect(byId('erp-propose-payments-twins')).toHaveTextContent('Contributions July');
        await press('erp-propose-payments-submit');
        expect(api.sent).toHaveLength(1);
        await press('erp-propose-twin-o-9');
        await press('erp-propose-payments-submit');
        expect(api.sent.map((s) => s.body)).toEqual([
            { payees: { STATE_INSURANCE: 'p-1' }, commandId: expect.any(String) },
            { payees: { STATE_INSURANCE: 'p-1' }, acknowledgedDuplicates: ['o-9'], commandId: expect.any(String) },
        ]);
        expect(api.sent[1].body.commandId).not.toBe(api.sent[0].body.commandId);
        expect(byId('erp-declaration-payments-results')).toHaveTextContent('proposed for payment');
    });

    it('says when more was asked for than is owed, and offers no more while on hold', () => {
        const base = paymentsOf().liabilities[0];
        showPayments({
            disputed: true, can: { propose: false },
            liabilities: [{
                ...base, outcome: 'OVERPAID', toPropose: '0.00', overpaid: '12.40', withdrawable: [{ id: 'o-2', version: 1 }],
                obligations: [{ id: 'o-2', version: 1, revision: 1, status: 'PROPOSED', amount: '524.80', inPayments: '0.00', paid: '0.00' }],
            }],
        });
        expect(byId('erp-declaration-payments-overpaid')).not.toBeNull();
        expect(byId('erp-declaration-payments-stopped')).not.toBeNull();
        expect(byId('erp-declaration-payments-propose')).toBeNull();
        expect(screen.getByTestId('owed-STATE_INSURANCE')).toHaveTextContent('It can still be withdrawn.');
    });
});

it('reads in Bulgarian', () => {
    language.now = 'bg';
    bindDateLocale('bg');
    api.stored.set(MONTH, monthOf({ disputed: true }));
    inDoubt();
    show();
    expect(byId('erp-month')).toHaveTextContent('Спряно за проверка');
});
