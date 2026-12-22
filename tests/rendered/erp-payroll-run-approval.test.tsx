/** @jest-environment jsdom */
/**
 * Approving a pay run (Inflect Business P23): it is offered only where the
 * server offers it, whoever may not approve is told why, and the approval
 * shows the totals, who is left out, when the totals give one person away and
 * that the approver is paid by the run, and names the figures on screen.
 */
import { fireEvent, render, screen } from '@testing-library/react';
import { api, resetApi, settle } from '../helpers/erp-hr-time-doubles';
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
const show = (viewer = { approves: true, bank: false }) => render(<PayRunClient runId="run-1" viewer={viewer} initialTab="overview" today="2026-07-31" />);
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

    it('tells whoever prepared the run why they cannot approve it', () => {
        api.stored.set(PATH, runOf({ can: NOTHING_OFFERED }));
        show();
        expect(byId('erp-payroll-approver-other')).toHaveTextContent('You prepared or handed over this pay run, so somebody else has to approve it.');
        expect(byId('erp-payroll-open-approve')).toBeNull();
    });

    it('tells somebody without the right who prepared it and that others decide', () => {
        api.stored.set(PATH, runOf({ can: NOTHING_OFFERED }));
        show({ approves: false, bank: false });
        expect(byId('erp-payroll-approver-other')).toHaveTextContent('other than whoever prepared it: Petya Ivanova.');
        expect(byId('erp-payroll-approver-other')).not.toHaveTextContent('You prepared');
    });

    it.each([
        ['timeMoved', { timeCurrent: false }],
        ['notReconciled', { reconciled: false }],
        ['nobodyCalculated', { isolatedCount: 3 }],
    ] as const)('names what stands in the way instead: %s', (key, over) => {
        api.stored.set(PATH, runOf({ can: NOTHING_OFFERED, ...over }));
        show();
        expect(byId(`erp-payroll-blocked-${key}`)).not.toBeNull();
        expect(byId('erp-payroll-approver-other')).toBeNull();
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
        expect(byId('erp-payroll-approve-small-group')).toHaveTextContent('can work out what one of them earns');
        expect(byId('erp-payroll-ack-isolated')).toBeNull();
        await press('erp-payroll-approve-submit');
        expect(byId('erp-payroll-approve-error')).toHaveTextContent('one person’s pay');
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
