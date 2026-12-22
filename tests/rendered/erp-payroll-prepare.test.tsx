/** @jest-environment jsdom */
/**
 * Preparing a pay run (Inflect Business P23): offered only where the server
 * offers it, one command per form however often it is sent, and a month that
 * already has a run leads to that run instead of making a second.
 */
import { fireEvent, render, screen } from '@testing-library/react';
import { api, resetApi, settle } from '../helpers/erp-hr-time-doubles';
import { language, pushed, summaryOf } from '../helpers/erp-payroll-screens';

jest.mock('next-intl', () => jest.requireActual('../helpers/erp-payroll-screens').payrollIntlDouble);
jest.mock('next/navigation', () => jest.requireActual('../helpers/erp-payroll-screens').recordedNavigationDouble);
jest.mock('@/lib/tenant-context-provider', () => ({
    ...jest.requireActual('@/lib/tenant-context-provider'),
    ...jest.requireActual('../helpers/erp-hr-time-doubles').tenantDouble,
}));
jest.mock('@/lib/hooks/use-tenant-swr', () => jest.requireActual('../helpers/erp-payroll-screens').swrOrErrorDouble);
jest.mock('@/components/ui/combobox', () => jest.requireActual('../helpers/erp-hr-time-doubles').comboboxDouble);
jest.mock('@/components/ui/date-picker/date-picker', () => jest.requireActual('../helpers/erp-hr-time-doubles').datePickerDouble);
jest.mock('@/components/ui/tooltip', () => jest.requireActual('../helpers/erp-hr-time-doubles').tooltipDouble);

import { PayrollClient } from '@/app/t/[tenantSlug]/(app)/erp/hr/payroll/PayrollClient';

const LIST = '/erp/hr/payroll/runs?bookId=b-1&pageSize=50';
const byId = (id: string) => document.getElementById(id);
const BOOKS = [{ id: 'b-1', code: 'MAIN', label: 'Main book' }];
const show = (books = BOOKS) => render(<PayrollClient books={books} initialBookId={books[0]?.id ?? null} initialView="runs" initialFilters={{}} today="2026-07-31" />);
const press = async (id: string) => {
    fireEvent.click(byId(id)!);
    await settle();
};
const day = (field: string, value: string) => fireEvent.change(screen.getByTestId(`erp-payroll-prepare-${field}`), { target: { value } });

beforeEach(() => {
    language.now = 'en';
    pushed.length = 0;
    resetApi('/t/acme/erp/hr/payroll');
    api.stored.set(LIST, { items: [summaryOf()], nextCursor: null, can: { prepare: true } });
});

describe('the list of pay runs', () => {
    it.each([true, false])('offers a new pay run exactly when the server does: %s', (prepare) => {
        api.stored.set(LIST, { items: [summaryOf()], nextCursor: null, can: { prepare } });
        show();
        expect(byId('erp-payroll-prepare-open') !== null).toBe(prepare);
        expect(screen.getByTestId('erp-payroll-runs-table')).toHaveTextContent('Petya Ivanova');
    });

    it('reads in Bulgarian', () => {
        language.now = 'bg';
        show();
        const table = screen.getByTestId('erp-payroll-runs-table');
        expect(table).toHaveTextContent(/ведомост/i);
        expect(table).not.toHaveTextContent('REGULAR');
        expect(table).not.toHaveTextContent('SUBMITTED');
    });
});

describe('preparing one', () => {
    const open = async () => {
        show();
        await press('erp-payroll-prepare-open');
    };

    it('asks for the dates and refuses one before the month', async () => {
        await open();
        await press('erp-payroll-prepare-submit');
        expect(byId('erp-payroll-prepare-error')).toHaveTextContent('Choose the payment date');
        day('payment', '2026-06-30');
        await press('erp-payroll-prepare-submit');
        expect(byId('erp-payroll-prepare-error')).toHaveTextContent('before the month being paid');
        expect(api.sent).toEqual([]);
    });

    it('sends a lost command again as the same one, and a changed form as another', async () => {
        await open();
        day('payment', '2026-08-05');
        api.answers.push('lost', 'lost', { status: 201, body: { id: 'run-9' } });
        await press('erp-payroll-prepare-submit');
        expect(byId('erp-payroll-prepare-no-answer')).not.toBeNull();
        await press('erp-payroll-prepare-submit');
        day('withholding', '2026-08-06');
        await press('erp-payroll-prepare-submit');
        const [first, again, changed] = api.sent.map((s) => s.body);
        expect(first).toMatchObject({ bookId: 'b-1', periodCode: '2026-07', paymentOn: '2026-08-05', withholdingOn: '2026-08-05' });
        expect(first.commandId).toBeTruthy();
        expect(again).toEqual(first);
        expect(changed.commandId).not.toBe(first.commandId);
        expect(changed.withholdingOn).toBe('2026-08-06');
        expect(pushed).toEqual(['/t/acme/erp/hr/payroll/run-9']);
    });

    it('leads to the run the month already has', async () => {
        await open();
        day('payment', '2026-08-05');
        api.answers.push({ status: 409, body: { error: { code: 'CONFLICT', message: 'This month already has a pay run.', details: { reason: 'ERP_PAY_RUN_EXISTS', runId: 'run-1' } } } });
        await press('erp-payroll-prepare-submit');
        expect(byId('erp-payroll-prepare-error')).toHaveTextContent('This month already has a pay run.');
        await press('erp-payroll-prepare-existing');
        expect(pushed).toEqual(['/t/acme/erp/hr/payroll/run-1']);
    });
});
