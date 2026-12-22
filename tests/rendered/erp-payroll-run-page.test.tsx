/** @jest-environment jsdom */
/**
 * A pay run's own page beyond its approval (Inflect Business P23): handing it
 * over, discarding it with a reason, entering it in the ledger, correcting its
 * month, and what its tabs say about people, changes, checks and payment.
 */
import { fireEvent, render, screen } from '@testing-library/react';
import { api, resetApi, settle } from '../helpers/erp-hr-time-doubles';
import { eur, failing, language, NOTHING_OFFERED, pushed, runOf } from '../helpers/erp-payroll-screens';
import { ApiClientError } from '@/lib/api-client';
import type { PayRunTab } from '@/app/t/[tenantSlug]/(app)/erp/hr/payroll/[runId]/tabs';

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

import { PayRunClient } from '@/app/t/[tenantSlug]/(app)/erp/hr/payroll/[runId]/PayRunClient';

const PATH = '/erp/hr/payroll/runs/run-1';
const byId = (id: string) => document.getElementById(id);
const show = (initialTab: PayRunTab = 'overview', viewer = { approves: true, bank: true }) =>
    render(<PayRunClient runId="run-1" viewer={viewer} initialTab={initialTab} today="2026-07-31" />);
const press = async (id: string) => {
    fireEvent.click(byId(id)!);
    await settle();
};
const offering = (step: keyof typeof NOTHING_OFFERED, over = {}) => runOf({ can: { ...NOTHING_OFFERED, [step]: true }, ...over });

beforeEach(() => {
    language.now = 'en';
    failing.clear();
    pushed.length = 0;
    resetApi('/t/acme/erp/hr/payroll/run-1');
});

describe('the steps of a pay run', () => {
    it('hands it over on the version shown, then reads it again', async () => {
        api.stored.set(PATH, offering('submit', { status: 'PREPARED', version: 1 }));
        show();
        await press('erp-payroll-open-submit');
        expect(byId('erp-payroll-submit-left-out')).toHaveTextContent('Elena Dimova');
        api.answers.push({ status: 200, body: { id: 'run-1' } });
        await press('erp-payroll-submit-submit');
        expect(api.sent).toEqual([{ url: `/api/t/acme${PATH}/submit`, method: 'POST', body: { expectedVersion: 1 } }]);
        expect(api.reread).toContain(PATH);
        expect(byId('erp-payroll-submit')).toBeNull();
    });

    it('discards only with a reason, and with words when the reason is another', async () => {
        api.stored.set(PATH, offering('discard'));
        show();
        await press('erp-payroll-open-discard');
        await press('erp-payroll-discard-submit');
        expect(byId('erp-payroll-discard-error')).toHaveTextContent('Choose a reason.');
        fireEvent.change(screen.getByTestId('erp-payroll-discard-code'), { target: { value: 'OTHER' } });
        await press('erp-payroll-discard-submit');
        expect(byId('erp-payroll-discard-error')).toHaveTextContent('Say what the reason is.');
        expect(api.sent).toEqual([]);
        fireEvent.change(byId('erp-payroll-discard-note')!, { target: { value: ' The bonus is missing ' } });
        api.answers.push({ status: 200, body: { id: 'run-1' } });
        await press('erp-payroll-discard-submit');
        expect(api.sent[0]).toMatchObject({ url: `/api/t/acme${PATH}/discard`, body: { expectedVersion: 2, discardCode: 'OTHER', note: 'The bonus is missing' } });
    });

    it('says why a discarded run was discarded', () => {
        api.stored.set(PATH, runOf({ status: 'DISCARDED', discardCode: 'DATES_WRONG', can: NOTHING_OFFERED }));
        show();
        expect(byId('erp-payroll-discarded')).toHaveTextContent('One of the dates is wrong.');
    });

    it.each([
        [false, true],
        [true, false],
    ])('enters it in the ledger; posted %s leaves the waiting notice %s', async (posted, waits) => {
        api.stored.set(PATH, offering('post', { status: 'APPROVED' }));
        show();
        await press('erp-payroll-open-post');
        api.answers.push({ status: 200, body: { posted } });
        await press('erp-payroll-post-submit');
        expect(api.sent[0].url).toBe(`/api/t/acme${PATH}/posting`);
        expect(byId('erp-payroll-post-waiting') !== null).toBe(waits);
    });

    it('corrects the same month from its approved run and opens the correction', async () => {
        api.stored.set(PATH, offering('correct', { status: 'APPROVED' }));
        show();
        await press('erp-payroll-open-correct');
        expect(screen.queryByTestId('erp-payroll-prepare-month')).toBeNull();
        fireEvent.change(screen.getByTestId('erp-payroll-prepare-payment'), { target: { value: '2026-09-05' } });
        api.answers.push({ status: 201, body: { id: 'run-2' } });
        await press('erp-payroll-prepare-submit');
        expect(api.sent[0].url).toBe('/api/t/acme/erp/hr/payroll/corrections');
        expect(api.sent[0].body).toMatchObject({ bookId: 'b-1', periodCode: '2026-07', paymentOn: '2026-09-05', withholdingOn: '2026-09-05' });
        expect(pushed).toEqual(['/t/acme/erp/hr/payroll/run-2']);
    });
});

describe('its tabs', () => {
    it('lists everybody in it, those left out too', () => {
        api.stored.set(PATH, runOf());
        show('people');
        const table = screen.getByTestId('erp-payroll-people-table');
        for (const name of ['Mila Georgieva', 'Ivan Petrov', 'Elena Dimova']) expect(table).toHaveTextContent(name);
        expect(table).toHaveTextContent(eur(runOf().people[0].totals!.netPayMinor));
        expect(table).not.toHaveTextContent('PAY_TERMS_MISSING');
    });

    it('compares it with the month before, person by person', () => {
        const run = runOf();
        const now = run.people[0].totals!;
        const before = { ...now, netPayMinor: now.netPayMinor - 10_000 };
        api.stored.set(PATH, run);
        api.stored.set(`${PATH}/comparison`, {
            periodCode: '2026-07',
            previousPeriodCode: '2026-06',
            now,
            previous: before,
            people: [
                { employmentId: 'e-1', employmentNumber: 'HR-0001', name: 'Mila Georgieva', now, previous: before, lines: [{ key: 'NET', code: 'NET_PAY', fund: null, componentId: null, label: null, beforeMinor: before.netPayMinor, afterMinor: now.netPayMinor }] },
                { employmentId: 'e-2', employmentNumber: 'HR-0002', name: 'Ivan Petrov', now, previous: now, lines: [] },
            ],
        });
        show('changes');
        expect(byId('erp-payroll-changes-totals')).toHaveTextContent('100.00');
        expect(byId('erp-payroll-changes')).toHaveTextContent('1 of 2 people.');
        expect(byId('erp-payroll-changes')).toHaveTextContent('Mila Georgieva');
        expect(byId('erp-payroll-changes')).not.toHaveTextContent('Ivan Petrov');
    });

    it('names a failed check, by how much and about whom', () => {
        api.stored.set(PATH, runOf({ reconciled: false, checks: [{ code: 'RUN_TOTALS', ok: false, differenceMinor: 5, employmentIds: ['e-2'] }] }));
        show('checks');
        const check = document.querySelector('[data-check="RUN_TOTALS"]')!;
        expect(check).toHaveTextContent('Does not agree');
        expect(check).toHaveTextContent('0.05');
        expect(check).toHaveTextContent('Ivan Petrov');
        expect(check).not.toHaveTextContent('RUN_TOTALS');
    });

    it('calculates again only when asked, and says that it is the same', async () => {
        api.stored.set(PATH, runOf());
        api.stored.set(`${PATH}/verification`, {
            runId: 'run-1', reproduced: true, rulesSame: true, totalsSame: true, engineSame: true,
            payslips: [{ employmentId: 'e-1', same: true, linesCompared: 12, differences: [] }, { employmentId: 'e-2', same: true, linesCompared: 11, differences: [] }],
        });
        show('checks');
        expect(api.read).not.toContain(`${PATH}/verification`);
        await press('erp-payroll-verify');
        expect(byId('erp-payroll-verify-same')).toHaveTextContent('People: 2. Steps compared: 23.');
    });

    it('says what came out differently', async () => {
        api.stored.set(PATH, runOf());
        api.stored.set(`${PATH}/verification`, {
            runId: 'run-1', reproduced: false, rulesSame: false, totalsSame: false, engineSame: true,
            payslips: [{ employmentId: 'e-1', same: false, linesCompared: 12, differences: [{ key: 'NET', storedMinor: 80_000, againMinor: 79_900 }] }],
        });
        show('checks');
        await press('erp-payroll-verify');
        const said = byId('erp-payroll-verify-differs');
        expect(said).toHaveTextContent('The legal rates kept for that month');
        expect(said).not.toHaveTextContent('another version of the calculation');
        expect(said).toHaveTextContent(`Mila Georgieva: stored ${eur(80_000)}, now ${eur(79_900)}.`);
    });
});

describe('the payment list', () => {
    const list = (over = {}) => ({
        contract: 'c', runId: 'run-1', periodCode: '2026-07', runKind: 'REGULAR', currency: 'EUR',
        instructions: [{ instructionKey: 'k', employmentId: 'e-1', amount: '812.34', iban: 'BG80BNBG96611020345678', payee: 'Mila Georgieva', payOn: '2026-08-05' }],
        missingBankDetails: [], notInstructed: [], recoveries: [], ...over,
    });

    it.each([
        ['somebody who may not read bank details', { approves: true, bank: false }, 'APPROVED'],
        ['a run nobody approved', { approves: true, bank: true }, 'SUBMITTED'],
    ] as const)('is not there for %s', (_, viewer, status) => {
        api.stored.set(PATH, runOf({ status, can: NOTHING_OFFERED }));
        show('payment', viewer);
        expect(byId('erp-payroll-payment-show')).toBeNull();
        expect(screen.queryByRole('tab', { name: 'Payment' })).toBeNull();
    });

    it('is read only when somebody asks, because every read is recorded', async () => {
        api.stored.set(PATH, runOf({ status: 'APPROVED', can: NOTHING_OFFERED }));
        api.stored.set(`${PATH}/instructions`, list());
        show('payment');
        expect(api.read).not.toContain(`${PATH}/instructions`);
        await press('erp-payroll-payment-show');
        expect(byId('erp-payroll-payment-list')).toHaveTextContent('BG80BNBG96611020345678');
        expect(byId('erp-payroll-payment-list')).toHaveTextContent('812.34');
    });

    it('names who has no account, and adds whoever got one since', async () => {
        api.stored.set(PATH, runOf({ status: 'APPROVED', can: NOTHING_OFFERED }));
        api.stored.set(`${PATH}/instructions`, list({ instructions: [], missingBankDetails: ['e-2'], notInstructed: ['e-1'] }));
        show('payment');
        await press('erp-payroll-payment-show');
        expect(byId('erp-payroll-payment-missing')).toHaveTextContent('Ivan Petrov');
        expect(byId('erp-payroll-payment-waiting')).toHaveTextContent('Mila Georgieva');
        api.answers.push({ status: 201, body: { written: 1 } });
        api.stored.set(`${PATH}/instructions`, list());
        await press('erp-payroll-payment-complete');
        expect(api.sent[0]).toMatchObject({ url: `/api/t/acme${PATH}/instructions`, method: 'POST' });
        expect(byId('erp-payroll-payment-waiting')).toBeNull();
        expect(byId('erp-payroll-payment-list')).toHaveTextContent('Mila Georgieva');
    });

    it('says the server\'s reason when the list is refused', async () => {
        api.stored.set(PATH, runOf({ status: 'APPROVED', can: NOTHING_OFFERED }));
        failing.set(`${PATH}/instructions`, new ApiClientError('x', 'CONFLICT', 409, undefined, undefined, 'The list no longer matches the approved pay run.'));
        show('payment');
        await press('erp-payroll-payment-show');
        expect(byId('erp-payroll-payment-failed')).toHaveTextContent('The list no longer matches the approved pay run.');
    });
});
