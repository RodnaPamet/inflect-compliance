/**
 * The attendance page opened with filters in its address (Inflect Business
 * P22): the server must render the filters the browser reads from the URL,
 * or React throws the server's page away and reports a hydration error.
 */
import { render } from '@testing-library/react';

jest.mock('next-intl', () => jest.requireActual('../helpers/erp-hr-time-doubles').intlDouble);
jest.mock('next/navigation', () => jest.requireActual('../helpers/erp-hr-time-doubles').navigationDouble);
jest.mock('@/lib/tenant-context-provider', () => ({
    ...jest.requireActual('@/lib/tenant-context-provider'),
    ...jest.requireActual('../helpers/erp-hr-time-doubles').tenantDouble,
}));
jest.mock('@/lib/hooks/use-tenant-swr', () => jest.requireActual('../helpers/erp-hr-time-doubles').swrDouble);
jest.mock('@/components/ui/tooltip', () => jest.requireActual('../helpers/erp-hr-time-doubles').tooltipDouble);
jest.mock('@/components/ui/filter', () => {
    const actual = jest.requireActual('@/components/ui/filter');
    return { ...actual, useFilterContext: jest.fn(actual.useFilterContext) };
});
jest.mock('@/app-layer/context', () => ({ getTenantCtx: jest.fn(async () => ({})) }));
jest.mock('@/app-layer/usecases/erp/hr/access', () => ({ readHrAccess: jest.fn(async () => ({ view: true })) }));
jest.mock('@/components/ForbiddenPage', () => ({ ForbiddenPage: () => null }));
jest.mock('next-intl/server', () => ({ getTranslations: jest.fn(async () => (key: string) => key) }));

import { AttendanceClient } from '@/app/t/[tenantSlug]/(app)/erp/hr/attendance/AttendanceClient';
import ErpAttendancePage from '@/app/t/[tenantSlug]/(app)/erp/hr/attendance/page';
import { useFilterContext } from '@/components/ui/filter';
import { hrAccess, resetApi } from '../helpers/erp-hr-time-doubles';

beforeEach(() => {
    resetApi('/t/acme/erp/hr/attendance');
    jest.mocked(useFilterContext).mockClear();
});

it('reads the lists filters, and nothing else, from the address on the server', async () => {
    const page = await ErpAttendancePage({
        params: Promise.resolve({ tenantSlug: 'acme' }),
        searchParams: Promise.resolve({ kind: 'WORKED', status: ['APPROVED', 'VOID'], month: '2027-02', other: 'x' }),
    });
    expect(page.props.initialFilters).toEqual({ kind: 'WORKED', status: 'APPROVED' });
});

it.each(['shifts', 'absences'] as const)('gives the %s list those filters for its server render', (view) => {
    const initialFilters = { status: 'APPROVED' };
    render(<AttendanceClient access={hrAccess({})} today="2027-02-20" initialLocation={{ view, month: '2027-02' }} initialFilters={initialFilters} />);
    expect(jest.mocked(useFilterContext).mock.calls[0][2]).toEqual({ serverFilters: initialFilters });
});
