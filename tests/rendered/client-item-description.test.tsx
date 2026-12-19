/**
 * Infleqt Audit 4Um (#6456): a description on each item a client adds to an
 * evidence request (owner decisions 152-155), as the pages show and send it.
 *
 *   - the shared item list shows a description as text under the item's
 *     name, also on a file whose download the firm kept to its uploader;
 *   - "Add description" / "Edit description" is offered only where the server
 *     says `canEditDescription`;
 *   - the client's link form sends the description it was given, and the
 *     dialog saves a changed one to the item's own description route.
 */
import * as React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

jest.mock('next/navigation', () => ({
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn() }),
    usePathname: () => '/t/acme/client/requests/r-1',
    useSearchParams: () => new URLSearchParams(),
}));
jest.mock('@/lib/nav/use-guarded-push', () => ({ useGuardedPush: () => jest.fn() }));

import { ClientRequestDetail } from '@/components/client/ClientRequestDetail';
import { RequestItemList, type RequestItem } from '@/components/evidence-requests/RequestItemList';
import type { ClientRequestDetail as Detail } from '@/components/client/client-request-types';
import en from '../../messages/en.json';

const item = (over: Partial<RequestItem> = {}): RequestItem => ({
    id: 'i-1',
    kind: 'FILE',
    title: 'Payroll December',
    url: null,
    fileName: 'payroll.csv',
    sizeBytes: 100,
    addedBy: { id: 'me', name: 'Me' },
    createdAt: '2026-12-01T00:00:00.000Z',
    accepted: false,
    ...over,
});

describe('the shared item list shows a description', () => {
    it('as text under the name, never as markup', () => {
        render(
            <RequestItemList
                idPrefix="x"
                downloadHref={() => '/d'}
                items={[item({ description: '<b>Exported</b> from the payroll system' })]}
            />,
        );
        const shown = document.getElementById('x-description-i-1');
        expect(shown).toHaveTextContent('<b>Exported</b> from the payroll system');
        expect(shown?.querySelector('b')).toBeNull();
    });

    it('also on a colleague’s file whose download is kept to its uploader (decision 155)', () => {
        render(
            <RequestItemList
                idPrefix="x"
                downloadHref={() => '/d'}
                items={[item({ canDownload: false, description: 'Signed copy' })]}
            />,
        );
        expect(screen.getByTestId('request-item-name-only')).toHaveTextContent('Payroll December');
        expect(document.getElementById('x-description-i-1')).toHaveTextContent('Signed copy');
    });

    it('offers to add or edit it only where the server says so', () => {
        const onEdit = jest.fn();
        render(
            <RequestItemList
                idPrefix="x"
                downloadHref={() => '/d'}
                onEditDescription={onEdit}
                items={[
                    item({ id: 'a', canEditDescription: true }),
                    item({ id: 'b', canEditDescription: true, description: 'Has one' }),
                    item({ id: 'c', canEditDescription: false, description: 'Not mine' }),
                ]}
            />,
        );
        expect(document.getElementById('x-describe-a')).toHaveTextContent(en.requestItems.addDescription);
        expect(document.getElementById('x-describe-b')).toHaveTextContent(en.requestItems.editDescription);
        expect(document.getElementById('x-describe-c')).toBeNull();
        fireEvent.click(document.getElementById('x-describe-b')!);
        expect(onEdit).toHaveBeenCalledWith(expect.objectContaining({ id: 'b' }));
    });
});

function detail(): Detail {
    return {
        id: 'r-1',
        number: 1,
        label: 'R-1',
        title: 'Payroll',
        auditId: 'a-1',
        auditTitle: 'FY2026 audit',
        status: 'OPEN',
        dueDate: null,
        overdue: false,
        askedOfMe: true,
        description: null,
        requestees: [{ id: 'me', name: 'Me', primary: true }],
        requesters: [{ id: 'aud', name: 'Ana Auditor', primary: true }],
        history: [],
        submittedAt: null,
        responseNote: null,
        returnReason: null,
        uploadLimits: { maxBytes: 50 * 1024 * 1024, acceptedTypes: ['text/csv'] },
        items: [
            {
                ...item({ id: 'i-mine', description: 'December run', canRemove: true, canEditDescription: true }),
                addedByMe: true,
                canRemove: true,
            },
        ],
        actions: { LINK: true, SUBMIT: true, COMMENT: true, REASSIGN: false, RECALL: false },
    } as Detail;
}

function serve() {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        calls.push({ url, init });
        if (url.endsWith('/comments')) {
            return { ok: true, status: 200, json: async () => ({ threads: [], truncated: false, canComment: true }) } as unknown as Response;
        }
        return { ok: true, status: 200, json: async () => detail() } as unknown as Response;
    }) as unknown as typeof fetch;
    return calls;
}

const t = en.clientRequests;

describe('the client gives and changes a description', () => {
    it('the link form sends the description it was given', async () => {
        const calls = serve();
        render(<ClientRequestDetail tenantSlug="acme" requestId="r-1" />);
        await screen.findByText('Payroll December');
        fireEvent.change(document.getElementById('client-request-link-url')!, { target: { value: 'https://share.example.test/p' } });
        fireEvent.change(document.getElementById('client-request-link-description')!, { target: { value: 'Signed payslips' } });
        fireEvent.click(screen.getByRole('button', { name: t.addLink }));
        await waitFor(() => expect(calls.some((c) => c.url.endsWith('/links'))).toBe(true));
        const sent = JSON.parse(String(calls.find((c) => c.url.endsWith('/links'))!.init!.body));
        expect(sent).toEqual({ url: 'https://share.example.test/p', title: null, description: 'Signed payslips' });
    });

    it('the dialog saves a changed description to the item’s own route', async () => {
        const calls = serve();
        render(<ClientRequestDetail tenantSlug="acme" requestId="r-1" />);
        await screen.findByText('December run');
        fireEvent.click(document.getElementById('client-request-items-describe-i-mine')!);
        const field = await waitFor(() => {
            const el = document.getElementById('client-request-describe-text');
            expect(el).not.toBeNull();
            return el as HTMLTextAreaElement;
        });
        expect(field.value).toBe('December run');
        expect(field.maxLength).toBe(500);
        fireEvent.change(field, { target: { value: 'December run, final' } });
        fireEvent.click(document.getElementById('client-request-describe-save')!);
        await waitFor(() => expect(calls.some((c) => c.url.endsWith('/items/i-mine/description'))).toBe(true));
        const call = calls.find((c) => c.url.endsWith('/items/i-mine/description'))!;
        expect(call.init?.method).toBe('POST');
        expect(JSON.parse(String(call.init!.body))).toEqual({ description: 'December run, final' });
    });
});
