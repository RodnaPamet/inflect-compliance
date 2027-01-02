/**
 * ERP's leave page (Inflect Business P22.3), rendered: requests to decide,
 * one's own leave, and the days the team is away.
 */
import { fireEvent, render, screen, within } from '@testing-library/react';

jest.mock('next-intl', () => jest.requireActual('../helpers/erp-hr-time-doubles').intlDouble);
jest.mock('next/navigation', () => jest.requireActual('../helpers/erp-hr-time-doubles').navigationDouble);
jest.mock('@/lib/tenant-context-provider', () => ({
    ...jest.requireActual('@/lib/tenant-context-provider'),
    ...jest.requireActual('../helpers/erp-hr-time-doubles').tenantDouble,
}));
jest.mock('@/lib/hooks/use-tenant-swr', () => jest.requireActual('../helpers/erp-hr-time-doubles').swrDouble);
jest.mock('@/components/ui/async-combobox', () => jest.requireActual('../helpers/erp-hr-time-doubles').asyncComboboxDouble);
jest.mock('@/components/ui/combobox', () => jest.requireActual('../helpers/erp-hr-time-doubles').comboboxDouble);
jest.mock('@/components/ui/date-picker/date-picker', () => jest.requireActual('../helpers/erp-hr-time-doubles').datePickerDouble);
jest.mock('@/components/ui/tooltip', () => jest.requireActual('../helpers/erp-hr-time-doubles').tooltipDouble);

import { TeamClient } from '@/app/t/[tenantSlug]/(app)/erp/hr/team/TeamClient';
import type { MyLeave, TeamAvailability } from '@/lib/erp/hr/wire';
import { api, resetApi, settle } from '../helpers/erp-hr-time-doubles';

const AVAILABILITY = '/erp/hr/availability?from=2027-02-01&to=2027-02-28';
const MINE = '/erp/hr/my/leave';

function availability(version = 1): TeamAvailability {
    return {
        from: '2027-02-01',
        to: '2027-02-28',
        members: [
            { employmentId: 'e-1', employeeName: 'Mila Georgieva', away: [{ startsOn: '2027-02-10', endsOn: '2027-02-12' }, { startsOn: '2027-02-22', endsOn: '2027-02-22' }] },
            { employmentId: 'e-2', employeeName: 'Petar Kolev', away: [] },
        ],
        requests: [
            { absenceId: 'a-1', employmentId: 'e-2', employeeName: 'Petar Kolev', absenceKind: 'UNPAID_LEAVE', startsOn: '2027-02-15', endsOn: '2027-02-15', workingDays: 1, version },
        ],
    };
}

const MY_LEAVE: MyLeave = {
    employment: { id: 'e-9', employmentNumber: 'E-0009' },
    balance: { employmentId: 'e-9', through: '2027-12-31', opening: 2, earned: 20, taken: 4, requested: 1, available: 17, lapsed: 0, openingRecorded: true, years: [], notices: [] },
    absences: [
        {
            id: 'a-9',
            employmentId: 'e-9',
            employmentNumber: 'E-0009',
            employeeName: 'Ana Petrova',
            absenceKind: 'PAID_LEAVE',
            absenceStatus: 'REQUESTED',
            startsOn: '2027-02-24',
            endsOn: '2027-02-24',
            workingDays: 1,
            version: 7,
            can: { decide: false, cancel: true, readMedical: false, changeRecord: true },
        },
    ],
};

const byId = (id: string) => document.getElementById(id);
const confirm = (label: string) => fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: label }));
function open(mine: MyLeave = MY_LEAVE) {
    api.stored.set(AVAILABILITY, availability());
    api.stored.set(MINE, mine);
    return render(<TeamClient today="2027-02-20" initialMonth="2027-02" />);
}

const originalFetch = global.fetch;
beforeEach(() => resetApi('/t/acme/erp/hr/team'));
afterAll(() => {
    global.fetch = originalFetch;
});

it('shows when each person is away and never why, and asks nothing that would say', () => {
    open();
    const away = byId('hr-team-away')!;
    expect(away.textContent).toMatch(/Mila Georgieva.*10.*12.*22/);
    expect(away.textContent).toContain('Not away this month');
    expect(away.textContent).not.toMatch(/leave|sick|absence|medical/i);
    expect(new Set(api.read)).toEqual(new Set([AVAILABILITY, MINE]));
});

it('reads another month through the URL', () => {
    open();
    fireEvent.click(byId('hr-time-month-previous')!);
    expect(window.location.search).toBe('?month=2027-01');
    expect(api.read).toContain('/erp/hr/availability?from=2027-01-01&to=2027-01-31');
});

it('decides a request against the version on screen; when that moved, reads again and decides only when asked', async () => {
    open();
    const requests = () => within(byId('hr-team-requests')!);
    expect(byId('hr-team-requests')!.textContent).toMatch(/Petar Kolev.*Unpaid leave.*1 working day/);
    api.answers.push({ status: 409, reason: 'ERP_STALE_VERSION' }, { status: 200 });
    api.stored.set(AVAILABILITY, availability(2));
    fireEvent.click(requests().getByRole('button', { name: 'Approve' }));
    confirm('Approve absence');
    await settle();
    expect(api.sent).toHaveLength(1);
    expect(api.reread).toEqual(expect.arrayContaining([AVAILABILITY, MINE]));
    expect(byId('hr-team-notice')!.textContent).toContain('Somebody changed this in the meantime');
    fireEvent.click(requests().getByRole('button', { name: 'Reject' }));
    confirm('Reject absence');
    await settle();
    expect(api.sent.map((s) => [s.url, s.body])).toEqual([
        ['/api/t/acme/erp/hr/absences/a-1/decision', { approve: true, expectedVersion: 1 }],
        ['/api/t/acme/erp/hr/absences/a-1/decision', { approve: false, expectedVersion: 2 }],
    ]);
});

it('shows my balance and cancels my own request where the server allows it', async () => {
    open();
    expect(screen.getByTestId('hr-leave-balance').textContent).toMatch(/Days left17.*Requested1.*Taken4/);
    api.answers.push({ status: 200 });
    fireEvent.click(within(byId('hr-team-mine')!).getByRole('button', { name: 'Cancel absence' }));
    confirm('Cancel absence');
    await settle();
    expect(api.sent).toEqual([{ url: '/api/t/acme/erp/hr/absences/a-9/cancel', method: 'POST', body: { expectedVersion: 7 } }]);
});

it('asks for leave once: the same request sent again after a lost answer keeps its command id', async () => {
    open();
    fireEvent.click(byId('hr-leave-request')!);
    const kinds = within(screen.getByTestId('hr-leave-kind')).getAllByRole('option').map((o) => (o as HTMLOptionElement).value);
    expect(kinds).toEqual(['', 'PAID_LEAVE', 'UNPAID_LEAVE']);
    fireEvent.click(byId('hr-leave-submit')!);
    await settle();
    expect(api.sent).toEqual([]);
    fireEvent.change(screen.getByTestId('hr-leave-from'), { target: { value: '2027-02-25' } });
    fireEvent.change(screen.getByTestId('hr-leave-to'), { target: { value: '2027-02-26' } });
    api.answers.push('lost', { status: 201 });
    fireEvent.click(byId('hr-leave-submit')!);
    await settle();
    fireEvent.click(byId('hr-leave-submit')!);
    await settle();
    const [first, retry] = api.sent.map((s) => s.body);
    expect(first).toEqual({ absenceKind: 'PAID_LEAVE', startsOn: '2027-02-25', endsOn: '2027-02-26', commandId: expect.any(String) });
    expect(retry).toEqual(first);
    expect(byId('hr-leave-submit')).toBeNull();
    expect(byId('hr-team-notice')!.textContent).toBe('Your request is sent to your manager.');
});

it('offers no request to somebody without a linked employment, and says what to do', () => {
    open({ employment: null, balance: null, absences: [] });
    expect(byId('hr-leave-request')).toBeNull();
    expect(byId('hr-team-mine')!.textContent).toContain('Ask HR to link your employment record');
});
