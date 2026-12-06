/**
 * #6043 (auditor step 14b) — an External auditor's area page: a read-only list
 * over the namespace's GET route, a side sheet holding the record's detail
 * read, and an evidence file's download only where the grant allows it and the
 * record has a file. A LINK's URL is a link only when it is http(s).
 */
import * as React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';

const pushed: string[] = [];
jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/external-audit/evidence',
    useSearchParams: () => new URLSearchParams(),
}));
jest.mock('@/lib/nav/use-guarded-push', () => ({
    useGuardedPush: () => (href: string) => pushed.push(href),
}));

import { ExternalAuditAreaClient } from '@/components/external-audit/ExternalAuditAreaClient';
import { safeHttpUrl } from '@/components/external-audit/area-views';
import en from '../../messages/en.json';

const LIST = {
    items: [
        { id: 'e-file', title: 'Access policy scan', type: 'FILE', status: 'APPROVED', createdAt: '2026-11-01T00:00:00.000Z' },
        { id: 'e-link', title: 'Vendor portal', type: 'LINK', status: 'APPROVED', createdAt: '2026-11-02T00:00:00.000Z' },
    ],
    pageInfo: { hasNextPage: false },
};
const DETAIL: Record<string, unknown> = {
    'e-file': { id: 'e-file', title: 'Access policy scan', type: 'FILE', status: 'APPROVED', fileRecordId: 'f-1', fileName: 'scan.pdf', content: null, controls: [{ code: 'A.5.15', name: 'Access control' }] },
    'e-link': { id: 'e-link', title: 'Vendor portal', type: 'LINK', status: 'APPROVED', fileRecordId: null, content: 'https://example.test/portal', controls: [] },
};

const requested: string[] = [];
beforeEach(() => {
    pushed.length = 0;
    requested.length = 0;
    window.history.replaceState({}, '', '/t/acme/external-audit/evidence');
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        requested.push(url);
        const id = url.split('/').pop()!.split('?')[0];
        const body = id in DETAIL ? DETAIL[id] : LIST;
        return { ok: true, status: 200, json: async () => body } as unknown as Response;
    }) as unknown as typeof fetch;
});

async function openRow(title: string) {
    fireEvent.click(await screen.findByText(title));
    return screen.findByTestId('external-audit-sheet');
}

describe('an External auditor area', () => {
    it('lists the rows the namespace route returns, and nothing offers a write', async () => {
        render(<ExternalAuditAreaClient tenantSlug="acme" area="EVIDENCE" areaSlug="evidence" canDownload />);
        expect(await screen.findByText('Access policy scan')).toBeInTheDocument();
        expect(requested[0]).toBe('/api/t/acme/external-audit/evidence');
        expect(screen.getByText(en.externalAudit.readOnly)).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /^(new|add|create|edit|delete)\b/i })).toBeNull();
    });

    it('opens a row in a sheet with its detail read', async () => {
        render(<ExternalAuditAreaClient tenantSlug="acme" area="EVIDENCE" areaSlug="evidence" canDownload />);
        const sheet = await openRow('Access policy scan');
        await waitFor(() => expect(within(sheet).getByText('A.5.15')).toBeInTheDocument());
        expect(requested).toContain('/api/t/acme/external-audit/evidence/e-file');
    });

    it('offers a FILE download only with the download grant', async () => {
        const { unmount } = render(<ExternalAuditAreaClient tenantSlug="acme" area="EVIDENCE" areaSlug="evidence" canDownload />);
        await openRow('Access policy scan');
        const link = await screen.findByText(en.externalAudit.download);
        expect(link.closest('a')?.getAttribute('href')).toBe('/api/t/acme/external-audit/files/f-1/download');
        unmount();

        render(<ExternalAuditAreaClient tenantSlug="acme" area="EVIDENCE" areaSlug="evidence" canDownload={false} />);
        const sheet = await openRow('Access policy scan');
        await waitFor(() => expect(within(sheet).getByText('A.5.15')).toBeInTheDocument());
        expect(screen.queryByText(en.externalAudit.download)).toBeNull();
    });

    it('a LINK shows its URL as a link, and offers no download', async () => {
        render(<ExternalAuditAreaClient tenantSlug="acme" area="EVIDENCE" areaSlug="evidence" canDownload />);
        const sheet = await openRow('Vendor portal');
        const link = await within(sheet).findByText('https://example.test/portal');
        expect(link.closest('a')?.getAttribute('rel')).toBe('noopener noreferrer');
        expect(screen.queryByText(en.externalAudit.download)).toBeNull();
    });

    it('an audit pack opens its own page, not a sheet', async () => {
        const packs = { items: [{ id: 'p-1', name: 'Q4 pack', status: 'FROZEN', createdAt: '2026-11-01T00:00:00.000Z' }], pageInfo: { hasNextPage: false } };
        global.fetch = jest.fn(async () => ({ ok: true, status: 200, json: async () => packs }) as unknown as Response) as unknown as typeof fetch;
        render(<ExternalAuditAreaClient tenantSlug="acme" area="AUDIT_PACKS" areaSlug="audit-packs" canDownload={false} />);
        fireEvent.click(await screen.findByText('Q4 pack'));
        expect(pushed).toEqual(['/t/acme/external-audit/audit-packs/p-1']);
        expect(screen.queryByTestId('external-audit-sheet')).toBeNull();
    });
});

describe('safeHttpUrl', () => {
    it.each([
        ['https://example.test/a', 'https://example.test/a'],
        ['http://example.test/', 'http://example.test/'],
        ['javascript:alert(1)', null],
        ['data:text/html,x', null],
        ['not a url', null],
        [42, null],
    ])('%p → %p', (input, out) => {
        expect(safeHttpUrl(input)).toBe(out);
    });
});
