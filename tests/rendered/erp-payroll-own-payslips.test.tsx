/** @jest-environment jsdom */
/**
 * A person's own payslips (Inflect Business P23): the months they were paid,
 * each opening with its steps, and in words when there is nothing to show.
 */
import { fireEvent, render, screen } from '@testing-library/react';
import { api, resetApi, settle } from '../helpers/erp-hr-time-doubles';
import { eur, failing, language, slipOf } from '../helpers/erp-payroll-screens';
import { july } from '../unit/erp/payroll/fixtures';
import { ApiClientError } from '@/lib/api-client';
import { ZERO_TOTALS } from '@/lib/erp/payroll/delta';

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

import { OwnPayslipsClient } from '@/app/t/[tenantSlug]/(app)/erp/hr/payroll/own/OwnPayslipsClient';

const LIST = '/erp/hr/payroll/own-payslips';
const byId = (id: string) => document.getElementById(id);

beforeEach(() => {
    language.now = 'en';
    failing.clear();
    resetApi('/t/acme/erp/hr/payroll/own');
});

const july26 = { id: 'slip-1', periodCode: '2026-07', runKind: 'REGULAR', paymentOn: '2026-08-05' };

it('lists each payslip and opens it with its steps', async () => {
    const { id, runNumber, periodCode, runKind, paymentOn, lines, funds, correction, netChangeMinor } = slipOf(july());
    const totals = slipOf(july()).totals!;
    api.stored.set(LIST, [july26, { ...july26, id: 'slip-2', runKind: 'DELTA' }]);
    // Only what the server sends an employee: no source values and no name.
    const previousMonth = { periodCode: '2026-06', now: totals, previous: totals, lines: [{ key: 'NET', code: 'NET_PAY', label: null, section: 'NET', nowMinor: 80_000, previousMinor: 79_000, differenceMinor: 1_000 }] };
    api.stored.set(`${LIST}/slip-1`, { id, runNumber, periodCode, runKind, paymentOn, lines, totals, funds, correction, netChangeMinor, previousMonth });
    render(<OwnPayslipsClient />);
    expect(byId('erp-own-payslips')).toHaveTextContent('Payslip for July 2026');
    expect(byId('erp-own-payslips')).toHaveTextContent('Correction for July 2026');
    expect(api.read).not.toContain(`${LIST}/slip-1`);
    fireEvent.click(screen.getByRole('button', { name: 'Open: Payslip for July 2026' }));
    await settle();
    expect(byId('erp-own-payslip')).toHaveTextContent(eur(totals.netPayMinor));
    expect(byId('erp-own-payslip')).toHaveTextContent(eur(totals.incomeTaxMinor));
    expect(byId('erp-own-payslip')).toHaveTextContent('June 2026');
    expect(byId('erp-payslip-changes')).toHaveTextContent(eur(79_000));
});

it.each([
    ['nothing', 0, 'Nothing is paid for this month any more.', 'you owe'],
    ['less than nothing', -3_200, `you owe your employer ${eur(3_200)}`, null],
] as const)('says to the person what a correction down to %s means', async (_, net, said, notSaid) => {
    const { input: _input, name: _name, ...slip } = slipOf(july());
    const totals = { ...ZERO_TOTALS, netPayMinor: net };
    const previous = slip.totals!;
    api.stored.set(LIST, [{ ...july26, runKind: 'DELTA' }]);
    api.stored.set(`${LIST}/slip-1`, {
        ...slip, runKind: 'DELTA', lines: [], funds: [], totals, previousMonth: null,
        correction: { previous, difference: { ...ZERO_TOTALS, netPayMinor: net - previous.netPayMinor }, funds: [] },
    });
    render(<OwnPayslipsClient />);
    fireEvent.click(screen.getByRole('button', { name: 'Open: Correction for July 2026' }));
    await settle();
    expect(byId('erp-payslip-correction')).toHaveTextContent('settled is agreed with you');
    expect(byId('erp-payslip-nothing-due')).toHaveTextContent(said);
    if (notSaid) expect(byId('erp-payslip-nothing-due')).not.toHaveTextContent(notSaid);
    expect(byId('erp-own-payslip')).toHaveTextContent('There is no earlier payslip of yours');
});

it('says there are none yet', () => {
    api.stored.set(LIST, []);
    render(<OwnPayslipsClient />);
    expect(screen.getByText('No payslips yet')).toBeInTheDocument();
});

it('says what to do when the account belongs to no employment, not that it failed', () => {
    failing.set(LIST, new ApiClientError('x', 'NOT_FOUND', 404));
    render(<OwnPayslipsClient />);
    expect(byId('erp-own-payslips-not-linked')).toHaveTextContent('Ask whoever keeps the employment records');
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
});

it('offers trying again when it did fail', () => {
    failing.set(LIST, new ApiClientError('x', 'INTERNAL', 500));
    render(<OwnPayslipsClient />);
    expect(byId('erp-own-payslips-not-linked')).toBeNull();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
});

it('reads in Bulgarian', () => {
    language.now = 'bg';
    api.stored.set(LIST, [july26]);
    render(<OwnPayslipsClient />);
    expect(byId('erp-own-payslips')).toHaveTextContent(/фиш/i);
});
