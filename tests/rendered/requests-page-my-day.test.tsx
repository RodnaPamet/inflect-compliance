/**
 * The request list page and My Day (Infleqt Audit 4UH, owner decision 168):
 * My Day is the audit edition's, and its usecase refuses anybody else, so the
 * page asks for it only there and the list still opens in Inflect Compliance.
 */
import { render, screen } from '@testing-library/react';

const mockEdition = jest.fn<Promise<string | null>, [unknown]>();
const mockMyDay = jest.fn();
jest.mock('@/lib/edition/tenant-edition', () => ({ readTenantEdition: (a: unknown) => mockEdition(a) }));
jest.mock('@/app-layer/usecases/evidence-request-my-day', () => ({ getMyDay: (c: unknown) => mockMyDay(c) }));
jest.mock('@/app-layer/context', () => ({
    getTenantCtx: jest.fn(async () => ({ tenantId: 't1', appPermissions: { audits: { view: true, manage: true } } })),
}));
let mockFieldwork = true;
jest.mock('@/lib/audit-fieldwork', () => ({ mayDoAuditFieldwork: () => mockFieldwork }));
jest.mock('next-intl/server', () => ({ getTranslations: async () => (key: string) => key }));
jest.mock('@/app/t/[tenantSlug]/(app)/audits/requests/RequestsClient', () => ({
    RequestsClient: ({ myDay, startOnMine }: { myDay?: { today: string }; startOnMine: boolean }) => (
        <div data-start-on-mine={startOnMine}>
            <p>{myDay ? `My Day ${myDay.today}` : 'The list alone'}</p>
        </div>
    ),
}));

import EvidenceRequestsPage from '@/app/t/[tenantSlug]/(app)/audits/requests/page';

const open = async (sp: Record<string, string> = {}) =>
    render(await EvidenceRequestsPage({ params: Promise.resolve({ tenantSlug: 'acme' }), searchParams: Promise.resolve(sp) }));

beforeEach(() => {
    jest.clearAllMocks();
    mockFieldwork = true;
    mockMyDay.mockResolvedValue({ today: '2026-12-22' });
});

it.each([['no organization', null], ['a Compliance organization', 'COMPLIANCE']])(
    'with %s: opens the list and never asks for My Day',
    async (_workspace, edition) => {
        mockEdition.mockResolvedValue(edition);
        mockMyDay.mockRejectedValue(new Error('NOT_IN_EDITION'));
        await open();
        expect(screen.getByText('The list alone')).toBeInTheDocument();
        expect(mockMyDay).not.toHaveBeenCalled();
    },
);

it('in an audit firm: passes the auditor their day', async () => {
    mockEdition.mockResolvedValue('AUDIT');
    await open();
    expect(screen.getByText('My Day 2026-12-22')).toBeInTheDocument();
    expect(mockEdition).toHaveBeenCalledWith({ tenantId: 't1' });
});

it.each([
    // What the list does not read narrows nothing, so the person still starts on their own requests.
    ['COMPLIANCE', { owner: 'u-1' }, 'true'],
    ['COMPLIANCE', { tag: 'cash' }, 'true'],
    ['COMPLIANCE', { status: 'OPEN' }, 'false'],
    ['AUDIT', { owner: 'u-1' }, 'false'],
    ['AUDIT', {}, 'true'],
])('without fieldwork in %s, arriving with %j starts on "My requests": %s', async (edition, sp, mine) => {
    mockEdition.mockResolvedValue(edition);
    mockFieldwork = false;
    const { container } = await open(sp as Record<string, string>);
    expect(container.querySelector('[data-start-on-mine]')).toHaveAttribute('data-start-on-mine', mine);
});
