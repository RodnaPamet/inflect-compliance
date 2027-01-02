/**
 * ERP's leave page (Inflect Business P22.3), rendered: each decision button
 * says whose request and which days it decides, so two rows of "Approve" are
 * told apart without seeing the row.
 */
import { render, within } from '@testing-library/react';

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
import { api, resetApi } from '../helpers/erp-hr-time-doubles';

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

const originalFetch = global.fetch;
beforeEach(() => resetApi('/t/acme/erp/hr/team'));
afterAll(() => {
    global.fetch = originalFetch;
});

it('describes every decision button by its own request', () => {
    const team = availability();
    team.requests.push({ ...team.requests[0], absenceId: 'a-2', employmentId: 'e-1', employeeName: 'Mila Georgieva', startsOn: '2027-02-18', endsOn: '2027-02-18' });
    api.stored.set(AVAILABILITY, team);
    api.stored.set(MINE, MY_LEAVE);
    render(<TeamClient today="2027-02-20" initialMonth="2027-02" />);
    const list = within(document.getElementById('hr-team-requests')!);
    for (const name of ['Approve', 'Reject']) {
        const [first, second] = list.getAllByRole('button', { name });
        expect(first).toHaveAccessibleDescription(/Petar Kolev.*15/);
        expect(second).toHaveAccessibleDescription(/Mila Georgieva.*18/);
    }
    expect(within(document.getElementById('hr-team-mine')!).getByRole('button', { name: 'Cancel absence' })).toHaveAccessibleDescription(/Paid leave.*24/);
});
