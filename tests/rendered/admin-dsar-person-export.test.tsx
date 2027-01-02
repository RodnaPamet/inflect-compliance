/**
 * F4 step 8 — the one-person export on the register's request sheet: counts
 * only, the one-time link shown once after release, a preparer offered release
 * only where the owner allows one person, and the setting switched only by an
 * owner.
 */
import * as React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

const mockCtx: { userId: string; appPermissions: { admin?: { owner_management?: boolean } } } = { userId: 'u-handler', appPermissions: {} };
jest.mock('@/lib/tenant-context-provider', () => ({
    useTenantContext: () => mockCtx,
}));

import { PersonExportPanel, type PersonExportRow } from '@/app/t/[tenantSlug]/(app)/admin/dsar-requests/PersonExportPanel';
import en from '../../messages/en.json';

const ex = en.admin.dsar.export;

const row = (over: Partial<PersonExportRow> = {}): PersonExportRow => ({
    id: 'x-1',
    status: 'PREPARED',
    preparedByUserId: 'u-other',
    preparedAt: '2027-01-02T00:00:00.000Z',
    releasedByUserId: null,
    releasedAt: null,
    releasedAlone: false,
    linkExpiresAt: null,
    deliveredAt: null,
    deliveredBy: null,
    sealedBy: ['erp.payroll_view'],
    summary: { totalRows: 12, truncated: false },
    ...over,
});

let calls: { url: string; method: string }[] = [];
function stubFetch(exportsNow: () => PersonExportRow[], setting = { onePersonMayRelease: false, version: 0 }) {
    calls = [];
    global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
        const method = init?.method ?? 'GET';
        calls.push({ url, method });
        if (url.endsWith('/export-setting')) {
            return { ok: true, status: 200, json: async () => (method === 'PUT' ? { ...setting, onePersonMayRelease: true, version: 1 } : setting) } as Response;
        }
        if (url.endsWith('/release')) return { ok: true, status: 200, json: async () => ({ url: 'https://app.test/api/dsar-export/dsx_abc' }) } as Response;
        return { ok: true, status: 200, json: async () => ({ exports: exportsNow() }) } as Response;
    }) as unknown as typeof fetch;
}

const renderPanel = (canManage = true, mayPrepare = true) =>
    render(<PersonExportPanel tenantSlug="acme" requestId="r-1" canManage={canManage} mayPrepare={mayPrepare} />);

beforeEach(() => {
    mockCtx.userId = 'u-handler';
    mockCtx.appPermissions = {};
});

it('offers to prepare when the request has no export', async () => {
    stubFetch(() => []);
    renderPanel();
    expect(await screen.findByText(ex.none)).toBeInTheDocument();
    fireEvent.click(document.getElementById('dsar-export-prepare') as HTMLElement);
    await waitFor(() => expect(calls.some((c) => c.method === 'POST' && c.url.endsWith('/r-1/exports'))).toBe(true));
});

it('shows counts and sealed parts, and the link once after release', async () => {
    stubFetch(() => [row()]);
    renderPanel();
    expect(await screen.findByText('Records found: 12')).toBeInTheDocument();
    expect(screen.getByText(/pay/)).toBeInTheDocument();
    expect(document.getElementById('dsar-export-prepare')).toBeNull();
    fireEvent.click(document.getElementById('dsar-export-release-x-1') as HTMLElement);
    expect(await screen.findByTestId('dsar-export-link')).toHaveTextContent('dsx_abc');
});

it('offers its own preparer no release unless one person may do both', async () => {
    stubFetch(() => [row({ preparedByUserId: 'u-handler' })]);
    renderPanel();
    await screen.findByText('Records found: 12');
    expect(document.getElementById('dsar-export-release-x-1')).toBeNull();
    expect(document.getElementById('dsar-export-discard-x-1')).not.toBeNull();
});

it('lets only an owner switch who may release', async () => {
    stubFetch(() => []);
    const { unmount } = renderPanel();
    await screen.findByText(ex.none);
    expect(document.getElementById('dsar-export-one-person')).toBeDisabled();
    unmount();
    mockCtx.appPermissions = { admin: { owner_management: true } };
    stubFetch(() => []);
    renderPanel();
    await screen.findByText(ex.none);
    const sw = document.getElementById('dsar-export-one-person') as HTMLElement;
    expect(sw).not.toBeDisabled();
    fireEvent.click(sw);
    await waitFor(() => expect(calls.some((c) => c.method === 'PUT' && c.url.endsWith('/export-setting'))).toBe(true));
});

it('shows a reader the exports and no control', async () => {
    stubFetch(() => [row()]);
    renderPanel(false);
    await screen.findByText('Records found: 12');
    expect(document.getElementById('dsar-export-release-x-1')).toBeNull();
    expect(document.getElementById('dsar-export-prepare')).toBeNull();
});
