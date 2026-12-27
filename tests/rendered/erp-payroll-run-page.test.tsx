/** @jest-environment jsdom */
/**
 * A pay run's own page beyond its approval (Inflect Business P23): handing it
 * over, discarding it with a reason, entering it in the ledger, correcting its
 * month, and what its tabs say about people, changes, checks and payment.
 */
import { fireEvent, render, screen } from '@testing-library/react';
import { api, resetApi, settle } from '../helpers/erp-hr-time-doubles';
import { eur, failing, language, NOTHING_OFFERED, pushed, runOf } from '../helpers/erp-payroll-screens';
import { bindDateLocale } from '@inflect/ui/lib/format-date';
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
const show = (initialTab: PayRunTab = 'overview', viewer = { bank: true, treasury: false, records: false }) =>
    render(<PayRunClient runId="run-1" viewer={viewer} initialTab={initialTab} today="2026-07-31" />);
const press = async (id: string) => {
    fireEvent.click(byId(id)!);
    await settle();
};
const offering = (step: keyof typeof NOTHING_OFFERED, over = {}) => runOf({ can: { ...NOTHING_OFFERED, [step]: true }, ...over });

beforeEach(() => {
    language.now = 'en';
    bindDateLocale('en');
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

    it('says a payslip changed at the same net pay, never a net change of zero', () => {
        const run = runOf();
        const now = run.people[0].totals!;
        const line = { key: 'x', code: 'EMPLOYER_COST', fund: null, componentId: null, label: null, beforeMinor: 1, afterMinor: 2 };
        api.stored.set(PATH, run);
        api.stored.set(`${PATH}/comparison`, {
            periodCode: '2026-07', previousPeriodCode: '2026-06', now, previous: now,
            people: [{ employmentId: 'e-1', employmentNumber: 'HR-0001', name: 'Mila Georgieva', now, previous: now, lines: [line] }],
        });
        show('changes');
        expect(byId('erp-payroll-changes')).toHaveTextContent('Net pay the same');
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
            runId: 'run-1', outcome: 'REPRODUCED', rulesSame: true, totalsSame: true,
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
            runId: 'run-1', outcome: 'DIFFERENT', rulesSame: false, totalsSame: false,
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

describe('a pay run another version of the calculation worked out', () => {
    it('is not called different: nothing was compared', async () => {
        api.stored.set(PATH, runOf());
        api.stored.set(`${PATH}/verification`, { runId: 'run-1', outcome: 'ENGINE_CHANGED', rulesSame: true, totalsSame: false, payslips: [] });
        show('checks');
        await press('erp-payroll-verify');
        expect(byId('erp-payroll-verify-engine')).toHaveTextContent('Not compared');
        expect(byId('erp-payroll-verify-differs')).toBeNull();
        expect(byId('erp-payroll-verify-same')).toBeNull();
    });
});

describe('the payment list', () => {
    const list = (over = {}) => ({
        contract: 'c', runId: 'run-1', periodCode: '2026-07', runKind: 'REGULAR', currency: 'EUR',
        instructions: [{ id: 'i-1', version: 1, instructionKey: 'k', employmentId: 'e-1', amount: '812.34', iban: 'BG80BNBG96611020345678', payee: 'Mila Georgieva', payOn: '2026-08-05', accountChangedSinceApproval: false }],
        missingBankDetails: [], notInstructed: [], laterRun: [], withdrawFirst: [], notPayable: [], completedByAnother: false, recoveries: [], withdrawn: [], ...over,
    });

    it.each([
        ['somebody who may not read bank details', { bank: false, treasury: false, records: false }, 'APPROVED'],
        ['a run nobody approved', { bank: true, treasury: true, records: true }, 'SUBMITTED'],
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
        api.stored.set(PATH, offering('completeInstructions', { status: 'APPROVED' }));
        api.stored.set(`${PATH}/instructions`, list({ instructions: [], missingBankDetails: ['e-2'], notInstructed: ['e-1'] }));
        show('payment');
        await press('erp-payroll-payment-show');
        expect(byId('erp-payroll-payment-missingBank')).toHaveTextContent('Ivan Petrov');
        expect(byId('erp-payroll-payment-waiting')).toHaveTextContent('Mila Georgieva');
        api.answers.push({ status: 201, body: { written: 1 } });
        api.stored.set(`${PATH}/instructions`, list());
        await press('erp-payroll-payment-complete');
        expect(api.sent[0]).toMatchObject({ url: `/api/t/acme${PATH}/instructions`, method: 'POST' });
        expect(api.reread).toEqual(expect.arrayContaining([PATH, `${PATH}/instructions`]));
        expect(byId('erp-payroll-payment-waiting')).toBeNull();
        expect(byId('erp-payroll-payment-list')).toHaveTextContent('Mila Georgieva');
    });

    it('offers neither adding nor withdrawing where the server does not', async () => {
        api.stored.set(PATH, runOf({ status: 'APPROVED', can: NOTHING_OFFERED }));
        api.stored.set(`${PATH}/instructions`, list({ notInstructed: ['e-2'] }));
        show('payment');
        await press('erp-payroll-payment-show');
        expect(byId('erp-payroll-payment-waiting')).toHaveTextContent('Ivan Petrov');
        expect(byId('erp-payroll-payment-complete')).toBeNull();
        expect(screen.queryByRole('button', { name: /^Withdraw/ })).toBeNull();
    });

    it('says who was paid too much, who is owed more, and whom a later pay run pays', async () => {
        api.stored.set(PATH, runOf({ status: 'APPROVED', can: NOTHING_OFFERED }));
        api.stored.set(`${PATH}/instructions`, list({ recoveries: ['e-1'], withdrawFirst: ['e-2'], laterRun: ['e-3'] }));
        show('payment');
        await press('erp-payroll-payment-show');
        expect(byId('erp-payroll-payment-recoveries')).toHaveTextContent('Mila Georgieva. If it was already paid, agree with them how the difference is returned.');
        expect(byId('erp-payroll-payment-withdrawFirst')).toHaveTextContent('Ivan Petrov');
        expect(byId('erp-payroll-payment-laterRun')).toHaveTextContent('Elena Dimova');
    });

    it('keeps what asks for too much off the list to pay, and still lets it be withdrawn', async () => {
        const held = { id: 'i-2', version: 1, instructionKey: 'k2', employmentId: 'e-2', amount: '999.99', iban: 'BG18RZBB91550123456789', payee: 'Ivan Petrov', payOn: '2026-08-05', accountChangedSinceApproval: false };
        api.stored.set(PATH, offering('withdrawInstruction', { status: 'APPROVED' }));
        api.stored.set(`${PATH}/instructions`, list({ notPayable: [held], withdrawFirst: ['e-2'] }));
        show('payment');
        await press('erp-payroll-payment-show');
        expect(byId('erp-payroll-payment-list')).toHaveTextContent('Mila Georgieva');
        expect(byId('erp-payroll-payment-list')).not.toHaveTextContent('Ivan Petrov');
        expect(byId('erp-payroll-payment-held')).toHaveTextContent('On the list for too much');
        expect(byId('erp-payroll-payment-held-list')).toHaveTextContent('999.99');
        expect(byId('erp-payroll-payment-withdrawFirst')).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Withdraw the payment to Ivan Petrov' }));
        expect(byId('erp-payroll-withdraw')).toHaveTextContent('BG18RZBB91550123456789');
    });

    it('marks an account that is not the one that was approved', async () => {
        const [same] = list().instructions;
        api.stored.set(PATH, runOf({ status: 'APPROVED', can: NOTHING_OFFERED }));
        api.stored.set(`${PATH}/instructions`, list({ instructions: [same, { ...same, id: 'i-2', instructionKey: 'k2', employmentId: 'e-2', payee: 'Ivan Petrov', accountChangedSinceApproval: true }] }));
        show('payment');
        await press('erp-payroll-payment-show');
        expect(document.querySelector('[data-account-changed="e-2"]')).toHaveTextContent('This account was not on the list that was approved.');
        expect(document.querySelectorAll('[data-account-changed]')).toHaveLength(1);
    });

    it('tells whoever withdrew a payment that another person puts it back', async () => {
        api.stored.set(PATH, runOf({ status: 'APPROVED', can: NOTHING_OFFERED }));
        api.stored.set(`${PATH}/instructions`, list({ instructions: [], notInstructed: ['e-1'], completedByAnother: true }));
        show('payment');
        await press('erp-payroll-payment-show');
        expect(byId('erp-payroll-payment-another')).toHaveTextContent('You withdrew one of these payments, so another person adds them to the list.');
        expect(byId('erp-payroll-payment-complete')).toBeNull();
    });

    it('withdraws a payment only with a reason and a word that it was not paid', async () => {
        api.stored.set(PATH, offering('withdrawInstruction', { status: 'APPROVED' }));
        api.stored.set(`${PATH}/instructions`, list());
        show('payment');
        await press('erp-payroll-payment-show');
        fireEvent.click(screen.getByRole('button', { name: 'Withdraw the payment to Mila Georgieva' }));
        expect(byId('erp-payroll-withdraw')).toHaveTextContent('BG80BNBG96611020345678');
        await press('erp-payroll-withdraw-submit');
        expect(byId('erp-payroll-withdraw-error')).toHaveTextContent('Choose a reason.');
        fireEvent.change(screen.getByTestId('erp-payroll-withdraw-code'), { target: { value: 'WRONG_ACCOUNT' } });
        await press('erp-payroll-withdraw-submit');
        expect(byId('erp-payroll-withdraw-error')).toHaveTextContent('Confirm that the payment was not made.');
        expect(api.sent).toEqual([]);

        fireEvent.click(byId('erp-payroll-withdraw-not-paid')!);
        api.answers.push({ status: 200, body: { id: 'i-1', status: 'WITHDRAWN', version: 2 } });
        api.stored.set(`${PATH}/instructions`, list({
            instructions: [], notInstructed: ['e-1'],
            withdrawn: [{ instructionKey: 'k', employmentId: 'e-1', withdrawalCode: 'WRONG_ACCOUNT', withdrawnAt: '2026-08-04T09:00:00.000Z' }],
        }));
        await press('erp-payroll-withdraw-submit');
        expect(api.sent).toEqual([
            { url: `/api/t/acme${PATH}/instructions/i-1/withdrawal`, method: 'POST', body: { expectedVersion: 1, withdrawalCode: 'WRONG_ACCOUNT', confirmNotPaid: true } },
        ]);
        expect(byId('erp-payroll-withdraw')).toBeNull();
        expect(byId('erp-payroll-payment-list')).toBeNull();
        expect(byId('erp-payroll-payment-withdrawn')).toHaveTextContent('Mila Georgieva');
        expect(byId('erp-payroll-payment-withdrawn')).toHaveTextContent('The bank account is wrong.');
        expect(api.reread).toContain(PATH);
    });

    it('offers no second withdrawal once somebody else took the payment off the list', async () => {
        api.stored.set(PATH, offering('withdrawInstruction', { status: 'APPROVED' }));
        api.stored.set(`${PATH}/instructions`, list());
        show('payment');
        await press('erp-payroll-payment-show');
        fireEvent.click(screen.getByRole('button', { name: 'Withdraw the payment to Mila Georgieva' }));
        fireEvent.change(screen.getByTestId('erp-payroll-withdraw-code'), { target: { value: 'WRONG_AMOUNT' } });
        fireEvent.click(byId('erp-payroll-withdraw-not-paid')!);
        api.answers.push({ status: 409, reason: 'ERP_STALE_VERSION' });
        api.stored.set(`${PATH}/instructions`, list({ instructions: [] }));
        await press('erp-payroll-withdraw-submit');
        expect(byId('erp-payroll-withdraw')).toHaveTextContent('Mila Georgieva');
        expect(byId('erp-payroll-withdraw-submit')).toBeDisabled();
    });

    it('says the server\'s reason when the list is refused', async () => {
        api.stored.set(PATH, runOf({ status: 'APPROVED', can: NOTHING_OFFERED }));
        failing.set(`${PATH}/instructions`, new ApiClientError('x', 'CONFLICT', 409, undefined, undefined, 'The list no longer matches the approved pay run.'));
        show('payment');
        await press('erp-payroll-payment-show');
        expect(byId('erp-payroll-payment-failed')).toHaveTextContent('The list no longer matches the approved pay run.');
    });
});

it('names the employer, and the later months a correction moved', () => {
    api.stored.set(PATH, runOf({ runKind: 'DELTA', laterMonthsToReview: ['2026-08', '2026-10'] }));
    show();
    expect(screen.getByText('BG01 Synthetic Books')).toBeInTheDocument();
    expect(byId('erp-payroll-later-months')).toHaveTextContent('August 2026, October 2026');
});

it('writes the month in lower case inside a Bulgarian sentence, and keeps its year together', () => {
    language.now = 'bg';
    bindDateLocale('bg');
    api.stored.set(PATH, runOf({ runKind: 'DELTA', laterMonthsToReview: ['2026-08', '2026-10'] }));
    show();
    expect(byId('erp-payroll-later-months')!.textContent).toContain('август 2026\u00a0г., октомври 2026\u00a0г.');
});

describe('what the overview says depends on where the pay run stands', () => {
    const PREPARE = 'prepare the pay run again';
    const CORRECT = 'correct this month';
    it.each([
        ['PREPARED', PREPARE, CORRECT],
        ['SUBMITTED', PREPARE, CORRECT],
        ['APPROVED', CORRECT, PREPARE],
    ] as const)('tells how to pay somebody left out of a %s run', (status, says, never) => {
        api.stored.set(PATH, runOf({ status, can: NOTHING_OFFERED }));
        show();
        expect(byId('erp-payroll-left-out')).toHaveTextContent(says);
        expect(byId('erp-payroll-left-out')).not.toHaveTextContent(never);
    });

    it('offers no way back into a discarded run', () => {
        api.stored.set(PATH, runOf({ status: 'DISCARDED', can: NOTHING_OFFERED }));
        show();
        expect(byId('erp-payroll-left-out')).not.toHaveTextContent('Once the cause is put right');
    });

    it('gives a discarded run no deadline, and no empty row where the actions were', () => {
        const liabilities = runOf().liabilities.map((l) => ({ ...l, amountMinor: 100, dueOn: '2026-08-25' }));
        api.stored.set(PATH, runOf({ status: 'DISCARDED', can: NOTHING_OFFERED, liabilities }));
        const { container } = show();
        expect(byId('erp-payroll-liabilities')).not.toHaveTextContent('Due by');
        expect(container.querySelector('[data-testid="page-header-actions"]')).toBeNull();
    });

    it('counts a correction as the people who changed, not out of everybody employed', () => {
        api.stored.set(PATH, runOf({ runKind: 'DELTA' }));
        show();
        expect(screen.getByText('Only the people whose pay changed')).toBeInTheDocument();
        expect(screen.queryByText(/employed$/)).toBeNull();
    });

    it('says whose own pay is on it: the reader\'s before the approval, the approver\'s after', () => {
        api.stored.set(PATH, runOf({ approverIsPaid: true }));
        const { unmount } = show();
        expect(byId('erp-payroll-approver-paid')).toHaveTextContent('Your own pay is on this pay run');
        unmount();
        api.stored.set(PATH, runOf({ approverIsPaid: true, status: 'APPROVED', can: NOTHING_OFFERED }));
        show();
        expect(byId('erp-payroll-approver-paid')).toHaveTextContent('Whoever approved this pay run is also paid by it.');
    });

    it('keeps what the approver confirmed, and that they entered some of the pay', () => {
        api.stored.set(PATH, runOf({ approverEnteredPay: true }));
        const { unmount } = show();
        expect(byId('erp-payroll-approver-entered')).toHaveTextContent('You entered some of the pay this pay run uses');
        expect(screen.queryByText('Confirmed at approval')).toBeNull();
        unmount();
        api.stored.set(PATH, runOf({ approverEnteredPay: true, isolatedAcknowledged: true, smallGroupAcknowledged: true, status: 'APPROVED', can: NOTHING_OFFERED }));
        show();
        expect(byId('erp-payroll-approver-entered')).toHaveTextContent('Whoever approved this pay run also entered some of the pay it uses.');
        expect(screen.getByText('Confirmed at approval')).toBeInTheDocument();
        expect(screen.getByText('Who is left out was seen. The totals can show one person’s pay to everybody who may read the books.')).toBeInTheDocument();
    });

    it('gives a deadline only for money that is owed', () => {
        const liabilities = runOf().liabilities.map((l) => ({ ...l, amountMinor: l.liability === 'NET_PAY' ? 100 : 0, dueOn: '2026-08-25' }));
        api.stored.set(PATH, runOf({ liabilities }));
        show();
        expect(byId('erp-payroll-liabilities')!.textContent!.match(/Due by/g)).toHaveLength(1);
    });
});
