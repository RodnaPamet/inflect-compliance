/**
 * Infleqt Audit 4UH (#6460): the auditors' request list when the workspace
 * holds more requests than one read returns.
 *
 *   - while the list is complete, one read is all, and the count is exact;
 *   - when the server cut it, the statuses chosen (at first, everything not yet
 *     finished) are read again from the server, so rows the first read left
 *     out come back;
 *   - until that read answers the list says it is loading, never that there are
 *     none, and a failure is said; the filters offer what it brought back;
 *   - the notice that some are missing goes once that read holds them all, and
 *     the header never states a total nobody counted.
 */
import { render, screen } from '@testing-library/react';

jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn(), refresh: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/audits/requests',
    useSearchParams: () => new URLSearchParams(),
}));
jest.mock('@/lib/nav/use-guarded-push', () => ({ useGuardedPush: () => jest.fn() }));
const swr = jest.fn();
jest.mock('@/lib/hooks/use-tenant-swr', () => ({ useTenantSWR: (key: string | null, options?: unknown) => swr(key, options) }));
jest.mock('@/lib/tenant-context-provider', () => ({
    ...jest.requireActual('@/lib/tenant-context-provider'),
    useTenantHref: () => (path: string) => `/t/acme${path}`,
    useTenantApiUrl: () => (path: string) => `/api/t/acme${path}`,
    useCurrentUserId: () => 'auditor-1',
    useStoredEdition: () => 'AUDIT',
}));

import { RequestsClient } from '@/app/t/[tenantSlug]/(app)/audits/requests/RequestsClient';

const row = (id: string, over: Record<string, unknown> = {}) => ({
    id,
    auditId: 'new',
    auditTitle: 'FY2026',
    number: 1,
    label: id,
    title: `Request ${id}`,
    description: null,
    control: null,
    checklistItem: null,
    dueDate: null,
    overdue: false,
    status: 'OPEN',
    requesters: [],
    requestees: [],
    evidence: [],
    createdByUserId: 'auditor-1',
    createdAt: '2026-12-01T09:00:00.000Z',
    actions: { edit: true, link: false, transitions: [] },
    ...over,
});

const LIST = '/audits/evidence-requests';
const answers = (byKey: Record<string, unknown>) =>
    swr.mockImplementation((key: string | null) => ({ data: key ? byKey[key] : undefined, isLoading: false, mutate: jest.fn() }));

const keysRead = () => [...new Set(swr.mock.calls.map(([key]) => key as string | null).filter((k) => k?.startsWith(LIST)))];

beforeEach(() => {
    swr.mockReset();
    window.localStorage.clear();
});

it('reads once and counts exactly while the list is complete', () => {
    answers({ [LIST]: { requests: [row('R-1'), row('R-2')], truncated: false } });
    render(<RequestsClient tenantSlug="acme" startOnMine={false} />);
    expect(keysRead()).toEqual([LIST]);
    expect(screen.queryByTestId('evidence-requests-truncated')).toBeNull();
    expect(screen.queryByText(/^More than/)).toBeNull();
});

it('reads what is chosen again when the server cut the list, and says only what is still missing', () => {
    const narrowed = `${LIST}?statuses=DRAFT%2COPEN%2CSUBMITTED%2CRETURNED`;
    const old = row('R-9', { auditId: 'old', auditTitle: 'FY2024', title: 'Left out at first' });
    answers({
        [LIST]: { requests: [row('R-1')], truncated: true, audits: [{ id: 'new', title: 'FY2026' }, { id: 'old', title: 'FY2024' }] },
        [narrowed]: { requests: [row('R-1'), old], truncated: false },
    });
    render(<RequestsClient tenantSlug="acme" startOnMine={false} />);
    expect(keysRead()).toEqual([LIST, narrowed]);
    expect(screen.getAllByText(/Left out at first/).length).toBeGreaterThan(0);
    // Everything asked for is here, so nothing is said to be missing.
    expect(screen.queryByTestId('evidence-requests-truncated')).toBeNull();
    expect(screen.getAllByText('More than 1 requests').length).toBeGreaterThan(0);
});

it('says so while even the narrowed list is cut', () => {
    answers({
        [LIST]: { requests: [row('R-1')], truncated: true, audits: [] },
        [`${LIST}?statuses=DRAFT%2COPEN%2CSUBMITTED%2CRETURNED`]: { requests: [row('R-1')], truncated: true },
    });
    render(<RequestsClient tenantSlug="acme" startOnMine={false} />);
    expect(screen.getByTestId('evidence-requests-truncated')).toBeTruthy();
});

const NARROWED = `${LIST}?statuses=DRAFT%2COPEN%2CSUBMITTED%2CRETURNED`;
/** One first read, cut, holding only an accepted request, which the list hides. */
const onlyFinished = { data: { requests: [row('R-1', { status: 'ACCEPTED' })], truncated: true, audits: [] }, isLoading: false, mutate: jest.fn() };

it('does not say there are none while the narrowed list is on its way, and says when it failed', () => {
    let narrowed: Record<string, unknown> = { data: undefined, isLoading: true, mutate: jest.fn() };
    swr.mockImplementation((key: string | null) => (key === LIST ? onlyFinished : key === NARROWED ? narrowed : { data: undefined, isLoading: false }));
    const { unmount } = render(<RequestsClient tenantSlug="acme" startOnMine={false} />);
    expect(screen.queryByText('No evidence requests')).toBeNull();
    // Another filter's answer must not stand in for this one's.
    expect(swr).toHaveBeenCalledWith(NARROWED, expect.objectContaining({ keepPreviousData: false }));
    unmount();

    narrowed = { data: undefined, isLoading: false, error: new Error('offline'), mutate: jest.fn() };
    render(<RequestsClient tenantSlug="acme" startOnMine={false} />);
    expect(screen.queryByText('No evidence requests')).toBeNull();
    expect(screen.getByTestId('evidence-requests-truncated')).toBeTruthy();
});

it('offers the tags of the rows the narrowed list brought back', () => {
    const built = jest.spyOn(jest.requireActual('@/app/t/[tenantSlug]/(app)/audits/requests/filter-defs'), 'buildRequestFilters');
    const old = row('R-9', { auditId: 'old', auditTitle: 'FY2024', tags: [{ id: 't', key: 'legacy', label: 'Legacy' }] });
    answers({
        [LIST]: { requests: [row('R-1')], truncated: true, audits: [{ id: 'old', title: 'FY2024' }] },
        [NARROWED]: { requests: [row('R-1'), old], truncated: false },
    });
    render(<RequestsClient tenantSlug="acme" startOnMine={false} />);
    expect(built.mock.calls.at(-1)?.[4]).toEqual([{ key: 'legacy', label: 'Legacy' }]);
    built.mockRestore();
});
