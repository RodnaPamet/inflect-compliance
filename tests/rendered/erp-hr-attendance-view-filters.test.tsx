/**
 * Attendance has three views, each with filters of its own. Another view starts
 * without the last one's: Absences was read with the status that somebody had
 * chosen for Shifts, and the address did not say so. The router below keeps
 * Next's own rule, by which the fault came about.
 */
import * as React from 'react';
import { act, fireEvent, render } from '@testing-library/react';

jest.mock('next-intl', () => jest.requireActual('../helpers/erp-hr-time-doubles').intlDouble);

/** What the router holds as the address, and who reads it. */
const mockRouter: { search: string; readers: Set<() => void> } = { search: '', readers: new Set() };
const mockTell = (url: string) => {
    mockRouter.search = url.split('?')[1] ?? '';
    mockRouter.readers.forEach((read) => read());
};
jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    usePathname: () => '/t/acme/erp/hr/attendance',
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), prefetch: jest.fn() }),
    useSearchParams: () => {
        const { useSyncExternalStore, useMemo } = jest.requireActual<typeof React>('react');
        const search = useSyncExternalStore(
            (read) => {
                mockRouter.readers.add(read);
                return () => void mockRouter.readers.delete(read);
            },
            () => mockRouter.search,
        );
        return useMemo(() => new URLSearchParams(search), [search]);
    },
}));
jest.mock('@/lib/tenant-context-provider', () => ({
    ...jest.requireActual('@/lib/tenant-context-provider'),
    ...jest.requireActual('../helpers/erp-hr-time-doubles').tenantDouble,
}));
const mockReads: string[] = [];
jest.mock('@/lib/hooks/use-tenant-swr', () => ({
    ...jest.requireActual('../helpers/erp-hr-time-doubles').swrDouble,
    useTenantSWR: (path: string | null) => {
        if (path) mockReads.push(path);
        return { data: undefined, isLoading: true, mutate: async () => undefined };
    },
}));
jest.mock('@/components/ui/tooltip', () => jest.requireActual('../helpers/erp-hr-time-doubles').tooltipDouble);

import { AttendanceClient } from '@/app/t/[tenantSlug]/(app)/erp/hr/attendance/AttendanceClient';
import { hrAccess, resetApi } from '../helpers/erp-hr-time-doubles';

const replaceState = window.history.replaceState;
afterEach(() => {
    window.history.replaceState = replaceState;
});

it('reads Absences without the status that was chosen for Shifts', () => {
    const address = '/t/acme/erp/hr/attendance?status=PLANNED';
    resetApi(address);
    mockTell(address);
    // An entry that is written with the router's own state is one it knows already, so it is not told.
    window.history.replaceState = function (this: History, state, unused, url) {
        replaceState.call(this, state, unused, url);
        if (!(state as { __NA?: boolean } | null)?.__NA) mockTell(String(url));
    };
    window.history.replaceState({ __NA: true }, '', address);

    render(<AttendanceClient access={hrAccess({})} today="2027-02-20" initialLocation={{ view: 'shifts', month: '2027-02' }} initialFilters={{ status: 'PLANNED' }} />);
    expect(mockReads.filter((path) => path.includes('status=PLANNED'))).not.toHaveLength(0);
    mockReads.length = 0;
    act(() => void fireEvent.click(document.getElementById('hr-attendance-view-absences')!));

    expect(window.location.search).toBe('?view=absences');
    const absences = mockReads.filter((path) => path.includes('absences'));
    expect(absences).not.toHaveLength(0);
    expect(absences.at(-1)).not.toContain('status=');
});
