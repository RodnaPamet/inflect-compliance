/** @jest-environment jsdom */
/**
 * Approving a pay run (Inflect Business P23): it is offered only where the
 * server offers it, whoever may not approve is told why, and the approval
 * shows the totals, who is left out, when the totals give one person away and
 * that the approver is paid by the run, and names the figures on screen.
 */
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { api, resetApi, settle } from '../helpers/erp-hr-time-doubles';
import type { PayRunApproveBlock } from '@/app-layer/usecases/erp/hr/payroll/approval-check';
import type { PayRunView } from '@/app-layer/usecases/erp/hr/payroll/run-views';
import { eur, language, NOTHING_OFFERED, runOf } from '../helpers/erp-payroll-screens';

jest.mock('next-intl', () => jest.requireActual('../helpers/erp-payroll-screens').payrollIntlDouble);
jest.mock('next/navigation', () => jest.requireActual('../helpers/erp-hr-time-doubles').navigationDouble);
jest.mock('@/lib/tenant-context-provider', () => ({
    ...jest.requireActual('@/lib/tenant-context-provider'),
    ...jest.requireActual('../helpers/erp-hr-time-doubles').tenantDouble,
}));
jest.mock('@/lib/hooks/use-tenant-swr', () => jest.requireActual('../helpers/erp-hr-time-doubles').swrDouble);
jest.mock('@/components/ui/combobox', () => jest.requireActual('../helpers/erp-hr-time-doubles').comboboxDouble);
jest.mock('@/components/ui/date-picker/date-picker', () => jest.requireActual('../helpers/erp-hr-time-doubles').datePickerDouble);
jest.mock('@/components/ui/tooltip', () => jest.requireActual('../helpers/erp-hr-time-doubles').tooltipDouble);

import { PayRunClient } from '@/app/t/[tenantSlug]/(app)/erp/hr/payroll/[runId]/PayRunClient';

const PATH = '/erp/hr/payroll/runs/run-1';
const byId = (id: string) => document.getElementById(id);
const show = () => render(<PayRunClient runId="run-1" viewer={{ bank: false, treasury: false, records: false }} initialTab="overview" today="2026-07-31" />);
const press = async (id: string) => {
    fireEvent.click(byId(id)!);
    await settle();
};

beforeEach(() => {
    language.now = 'en';
    resetApi('/t/acme/erp/hr/payroll/run-1');
});

describe('what a pay run offers', () => {
    it.each(['submit', 'approve', 'post', 'correct', 'discard'] as const)('offers %s only as the server says', (step) => {
        api.stored.set(PATH, runOf({ can: { ...NOTHING_OFFERED, [step]: true } }));
        show();
        for (const other of ['submit', 'approve', 'post', 'correct', 'discard']) {
            expect([other, byId(`erp-payroll-open-${other}`) !== null]).toEqual([other, other === step]);
        }
    });

    it('says on every run that nothing is paid or filed', () => {
        api.stored.set(PATH, runOf());
        show();
        expect(byId('erp-payroll-nothing-leaves')).toHaveTextContent(/pays nobody|nobody is paid|pays anybody/i);
        expect(byId('erp-payroll-nothing-leaves')).toHaveTextContent(/files nothing|filed|sends nothing/i);
    });

    describe('says in words, where the button would be, why it cannot be approved', () => {
        /** Exhaustive by type: a reason added on the server has to be given its sentence. */
        const REASONS: Record<Exclude<PayRunApproveBlock, 'ALREADY_DECIDED'>, true> = {
            NO_APPROVE_KEY: true, PREPARED_BY_YOU: true, SUBMITTED_BY_YOU: true, NOT_SUBMITTED: true, BOOK_CLOSED: true,
            NOBODY_CALCULATED: true, SOURCE_CHANGED: true, RESULTS_CHANGED: true, NOT_RECONCILED: true,
        };
        const blocked = (approveBlockedBecause: PayRunApproveBlock, over: Partial<PayRunView> = {}) => {
            api.stored.set(PATH, runOf({ can: NOTHING_OFFERED, approveBlockedBecause, ...over }));
            show();
            expect(byId('erp-payroll-open-approve')).toBeNull();
            return byId(`erp-payroll-blocked-${approveBlockedBecause}`);
        };

        it.each(['en', 'bg'] as const)('has a sentence of its own for every reason, in %s', (lang) => {
            language.now = lang;
            const said = (Object.keys(REASONS) as PayRunApproveBlock[]).map((code) => {
                const { textContent } = blocked(code)!;
                cleanup();
                return textContent;
            });
            expect(new Set(said).size).toBe(Object.keys(REASONS).length);
        });

        it('tells whoever prepared it that another person has to', () => {
            expect(blocked('PREPARED_BY_YOU')).toHaveTextContent('You prepared this pay run, so another person has to approve it.');
        });

        it('tells somebody without the right who may not decide it, each named once', () => {
            expect(blocked('NO_APPROVE_KEY')).toHaveTextContent('but not the person who prepared it or handed it over: Petya Ivanova.');
            cleanup();
            expect(blocked('NO_APPROVE_KEY', { submittedByName: 'Boris Kolev' })).toHaveTextContent('Petya Ivanova, Boris Kolev.');
        });

        it('names everything that changed since it was prepared', () => {
            const said = blocked('SOURCE_CHANGED', { sourceChanged: ['CONTRACT', 'PEOPLE'] });
            expect([...said!.querySelectorAll('li')].map((li) => li.textContent)).toEqual([
                'A contract, or what is carried over from an earlier month',
                'Who is employed in the month',
            ]);
        });

        it('still warns whoever may not approve it that the run cannot stand', () => {
            blocked('PREPARED_BY_YOU', { timeCurrent: false, reconciled: false, isolatedCount: 3 });
            for (const key of ['timeMoved', 'NOT_RECONCILED', 'NOBODY_CALCULATED']) expect([key, byId(`erp-payroll-blocked-${key}`) !== null]).toEqual([key, true]);
        });

        it('says nothing on a run already decided', () => {
            blocked('ALREADY_DECIDED', { status: 'APPROVED', timeCurrent: false });
            expect(document.querySelectorAll('[id^="erp-payroll-blocked-"]')).toHaveLength(0);
        });
    });

    it('lists everybody left out with the reason in words', () => {
        api.stored.set(PATH, runOf());
        show();
        const list = byId('erp-payroll-left-out');
        expect(list).toHaveTextContent('Elena Dimova');
        expect(list).toHaveTextContent('How this person is insured is not recorded for the month.');
        expect(list).not.toHaveTextContent('PAY_TERMS_MISSING');
        expect(list).not.toHaveTextContent('Mila Georgieva');
    });
});

describe('the approval', () => {
    const open = async (over = {}) => {
        api.stored.set(PATH, runOf(over));
        show();
        await press('erp-payroll-open-approve');
    };

    it('shows the totals and who is left out, and waits for that to be acknowledged', async () => {
        await open();
        const run = runOf();
        expect(byId('erp-payroll-approve-totals')).toHaveTextContent(eur(run.totals.netPayMinor));
        expect(byId('erp-payroll-approve-totals')).toHaveTextContent(eur(run.totals.employerCostMinor));
        expect(byId('erp-payroll-approve-left-out')).toHaveTextContent('Elena Dimova');
        await press('erp-payroll-approve-submit');
        expect(byId('erp-payroll-approve-error')).toHaveTextContent('Confirm that you have seen who is left out.');
        expect(api.sent).toEqual([]);

        api.answers.push({ status: 200, body: { id: 'run-1' } });
        fireEvent.click(byId('erp-payroll-ack-isolated')!);
        await press('erp-payroll-approve-submit');
        expect(api.sent).toEqual([
            { url: '/api/t/acme/erp/hr/payroll/runs/run-1/approve', method: 'POST', body: { expectedVersion: 2, resultsHash: 'a'.repeat(64), acknowledgeIsolated: true } },
        ]);
        expect(byId('erp-payroll-approve')).toBeNull();
        expect(api.reread).toEqual([PATH]);
    });

    it('warns when the totals give one person away, and waits for that too', async () => {
        await open({ isolatedCount: 0, peopleCount: 1, needs: { acknowledgeIsolated: false, acknowledgeSmallGroup: true }, people: [] });
        expect(byId('erp-payroll-approve-small-group')).toHaveTextContent('everybody who may read the books can work out what one of them earns, also without access to payroll');
        expect(byId('erp-payroll-ack-isolated')).toBeNull();
        await press('erp-payroll-approve-submit');
        expect(byId('erp-payroll-approve-error')).toHaveTextContent('Confirm that everybody who may read the books will be able to read these totals.');
        expect(api.sent).toEqual([]);
        api.answers.push({ status: 200 });
        fireEvent.click(byId('erp-payroll-ack-small-group')!);
        await press('erp-payroll-approve-submit');
        expect(api.sent[0].body).toEqual({ expectedVersion: 2, resultsHash: 'a'.repeat(64), acknowledgeSmallGroup: true });
    });

    it('asks for nothing that does not apply', async () => {
        await open({ needs: { acknowledgeIsolated: false, acknowledgeSmallGroup: false }, people: [] });
        expect(document.querySelectorAll('[role="checkbox"]')).toHaveLength(0);
        api.answers.push({ status: 200 });
        await press('erp-payroll-approve-submit');
        expect(api.sent[0].body).toEqual({ expectedVersion: 2, resultsHash: 'a'.repeat(64) });
    });

    it('says when the approver is paid by the run', async () => {
        await open({ approverIsPaid: true });
        expect(byId('erp-payroll-approve-paid')).toHaveTextContent('Your own pay is on this pay run');
    });

    it.each([
        ['en', 'You entered some of the pay this pay run uses'],
        ['bg', 'Вие сте въвели част от възнагражденията в тази ведомост'],
    ] as const)('says when the approver entered pay it uses, and still lets them approve, in %s', async (lang, says) => {
        language.now = lang;
        await open({ approverEnteredPay: true, needs: { acknowledgeIsolated: false, acknowledgeSmallGroup: false }, people: [] });
        expect(byId('erp-payroll-approve-entered')).toHaveTextContent(says);
        api.answers.push({ status: 200 });
        await press('erp-payroll-approve-submit');
        expect(api.sent).toHaveLength(1);
        cleanup();
        await open();
        expect(byId('erp-payroll-approve-entered')).toBeNull();
    });

    it('reads a changed run again and asks again, naming the version it then shows', async () => {
        await open();
        fireEvent.click(byId('erp-payroll-ack-isolated')!);
        api.stored.set(PATH, runOf({ version: 5 }));
        api.answers.push({ status: 409, reason: 'ERP_STALE_VERSION' }, { status: 200 });
        await press('erp-payroll-approve-submit');
        expect(byId('erp-payroll-approve-stale')).not.toBeNull();
        expect(api.reread).toEqual([PATH]);
        expect(api.sent).toHaveLength(1);
        await press('erp-payroll-approve-submit');
        expect(api.sent.map((s) => s.body.expectedVersion)).toEqual([2, 5]);
    });

    it('stops offering the approval when the run read again no longer allows it', async () => {
        await open();
        fireEvent.click(byId('erp-payroll-ack-isolated')!);
        api.stored.set(PATH, runOf({ version: 5, status: 'DISCARDED', discardCode: 'SOURCE_WRONG', can: NOTHING_OFFERED }));
        api.answers.push({ status: 409, reason: 'ERP_STALE_VERSION' });
        await press('erp-payroll-approve-submit');
        expect(byId('erp-payroll-approve-submit')).toBeDisabled();
        expect(screen.queryByText('This pay run was discarded')).not.toBeNull();
    });
});
