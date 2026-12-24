/**
 * Infleqt Audit 4Ul (#6455) — a request's restrictions on the client, on the
 * screens (owner decisions 148-151).
 *
 *   - the client's request page lists the restrictions that apply and nothing
 *     when none does; a colleague's file the client may not download is named
 *     without a link; there is no control to change a restriction;
 *   - the firm's request page lists them, offers "Change" only where the
 *     server says the caller may, and the dialog sends the switches chosen;
 *   - the form sends a new request's switches that are on, and an edited
 *     request's only when they changed, and none outside the audit edition.
 */
import * as React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';

jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/client',
    useSearchParams: () => new URLSearchParams(),
}));
jest.mock('@/lib/nav/use-guarded-push', () => ({ useGuardedPush: () => jest.fn() }));
jest.mock('@/lib/tenant-context-provider', () => ({
    ...jest.requireActual('@/lib/tenant-context-provider'),
    useTenantApiUrl: () => (path: string) => `/api/t/acme${path}`,
    useCurrentUserId: () => 'auditor-1',
}));
const toast = { success: jest.fn(), error: jest.fn(), info: jest.fn(), warning: jest.fn(), dismiss: jest.fn() };
jest.mock('@/components/ui/hooks', () => ({ ...jest.requireActual('@/components/ui/hooks'), useToast: () => toast }));

import { ClientRequestDetail } from '@/components/client/ClientRequestDetail';
import type { ClientRequestDetail as Detail } from '@/components/client/client-request-types';
import { RequestRestrictionsField } from '@/app/t/[tenantSlug]/(app)/audits/requests/_components/RequestRestrictions';
import { restrictionsBody } from '@/app/t/[tenantSlug]/(app)/audits/requests/_components/RequestFormPage';
import type { EvidenceRequestRow } from '@/app/t/[tenantSlug]/(app)/audits/requests/_components/request-types';
import { NO_RESTRICTIONS } from '@/lib/audit-evidence-requests/restrictions';
import en from '../../messages/en.json';

const tc = en.clientRequests.restrictions;
const tf = en.audits.evidenceRequests.restrictions;

function clientDetail(over: Partial<Detail> = {}): Detail {
    return {
        id: 'r-1',
        number: 1,
        label: 'R-1',
        title: 'Leaver list',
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
        uploadLimits: { maxBytes: 50 * 1024 * 1024, acceptedTypes: ['application/pdf'] },
        items: [],
        actions: { LINK: true, SUBMIT: true, COMMENT: true, REASSIGN: false, RECALL: false },
        restrictions: NO_RESTRICTIONS,
        ...over,
    };
}

function serve(body: Detail) {
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith('/comments')) {
            return { ok: true, status: 200, json: async () => ({ threads: [], truncated: false, canComment: true }) } as unknown as Response;
        }
        return { ok: true, status: 200, json: async () => body } as unknown as Response;
    }) as unknown as typeof fetch;
}

const item = (id: string, addedBy: string, canDownload: boolean) => ({
    id,
    kind: 'FILE' as const,
    title: `${id}.pdf`,
    url: null,
    fileName: `${id}.pdf`,
    sizeBytes: 10,
    safety: 'AVAILABLE' as const,
    addedBy: { id: addedBy, name: addedBy },
    createdAt: '2026-12-01T09:00:00.000Z',
    accepted: false,
    addedByMe: addedBy === 'me',
    canRemove: addedBy === 'me',
    canDownload,
});

describe('the client’s request page', () => {
    it('lists nothing when no restriction applies', async () => {
        serve(clientDetail());
        render(<ClientRequestDetail tenantSlug="acme" requestId="r-1" />);
        expect(await screen.findByText('Leaver list', { exact: false })).toBeInTheDocument();
        expect(document.getElementById('client-request-restrictions')).toBeNull();
    });

    it('lists each restriction that applies, with no control to change it', async () => {
        serve(clientDetail({ restrictions: { visibility: true, downloads: true, colleagues: false } }));
        render(<ClientRequestDetail tenantSlug="acme" requestId="r-1" />);
        const list = await waitFor(() => {
            const l = document.getElementById('client-request-restrictions');
            if (!l) throw new Error('not yet');
            return l;
        });
        expect(list.textContent).toContain(tc.visibility);
        expect(list.textContent).toContain(tc.downloads);
        expect(list.textContent).not.toContain(tc.colleagues);
        expect(list.querySelector('button, input')).toBeNull();
    });

    it('names a colleague’s file it may not download, and links its own', async () => {
        serve(
            clientDetail({
                restrictions: { visibility: false, downloads: true, colleagues: false },
                items: [item('mine', 'me', true), item('theirs', 'colleague', false)],
            }),
        );
        render(<ClientRequestDetail tenantSlug="acme" requestId="r-1" />);
        const theirs = await waitFor(() => {
            const el = document.getElementById('client-request-items-item-theirs');
            if (!el) throw new Error('not yet');
            return el;
        });
        expect(theirs.querySelector('a')).toBeNull();
        expect(theirs.querySelector('[data-testid="request-item-download-restricted"]')?.textContent).toBe(
            en.requestItems.downloadRestricted,
        );
        const mine = document.getElementById('client-request-items-item-mine')!;
        expect(mine.querySelector('a')?.getAttribute('href')).toBe('/api/t/acme/client/requests/r-1/items/mine/download');
    });
});

function firmRow(over: Partial<EvidenceRequestRow> = {}): EvidenceRequestRow {
    return {
        id: 'r-1',
        auditId: 'a-1',
        auditTitle: 'FY2026',
        number: 1,
        label: 'R-1',
        title: 'Leaver list',
        description: null,
        control: null,
        checklistItem: null,
        dueDate: null,
        overdue: false,
        status: 'SUBMITTED',
        requesters: [{ id: 'auditor-1', name: 'Ana' }],
        requestees: [{ id: 'client-1', name: 'Ben' }],
        evidence: [],
        createdByUserId: 'auditor-1',
        createdAt: '2026-12-01T09:00:00.000Z',
        updatedAt: '2026-12-01T09:00:00.000Z',
        openedAt: null,
        submittedAt: null,
        submittedByUserId: null,
        responseNote: null,
        decidedAt: null,
        decidedByUserId: null,
        returnReason: null,
        cancelledAt: null,
        actions: { edit: false, link: false, transitions: [] },
        clientRestrictions: { set: NO_RESTRICTIONS, editable: true },
        ...over,
    };
}

describe('the firm’s request page', () => {
    it('renders nothing outside the audit edition, where the server sends no restrictions', () => {
        const { container } = render(<RequestRestrictionsField request={firmRow({ clientRestrictions: undefined })} onChanged={jest.fn()} />);
        expect(container.innerHTML).toBe('');
    });

    it('says none apply, and offers no change where the server says the caller may not', () => {
        render(
            <RequestRestrictionsField
                request={firmRow({ clientRestrictions: { set: NO_RESTRICTIONS, editable: false } })}
                onChanged={jest.fn()}
            />,
        );
        expect(document.getElementById('evidence-request-restrictions-none')?.textContent).toBe(tf.none);
        expect(document.getElementById('evidence-request-restrictions-change')).toBeNull();
    });

    it('changes them on a submitted request, sending the switches chosen', async () => {
        const saved = firmRow({ clientRestrictions: { set: { visibility: true, downloads: false, colleagues: true }, editable: true } });
        const fetchMock = jest.fn(async (_url: string, _init: RequestInit) => ({ ok: true, json: async () => saved }));
        (global as unknown as { fetch: unknown }).fetch = fetchMock;
        const onChanged = jest.fn();
        render(
            <RequestRestrictionsField
                request={firmRow({ clientRestrictions: { set: { visibility: false, downloads: false, colleagues: true }, editable: true } })}
                onChanged={onChanged}
            />,
        );
        expect(document.getElementById('evidence-request-restriction-colleagues')?.textContent).toBe(tf.option.colleagues);
        fireEvent.click(document.getElementById('evidence-request-restrictions-change')!);
        const visibility = await waitFor(() => {
            const c = document.getElementById('evidence-request-restrictions-dialog-visibility');
            if (!c) throw new Error('not yet');
            return c;
        });
        fireEvent.click(visibility);
        await act(async () => {
            fireEvent.click(document.getElementById('evidence-request-restrictions-save')!);
        });
        const [url, init] = fetchMock.mock.calls[0];
        expect(url).toBe('/api/t/acme/audits/evidence-requests/r-1/restrictions');
        expect(init).toMatchObject({ method: 'PUT' });
        expect(JSON.parse(String(init.body))).toEqual({
            visibility: true,
            downloads: false,
            colleagues: true,
        });
        expect(onChanged).toHaveBeenCalledWith(saved);
    });
});

describe('what the form sends', () => {
    it('a new request: the switches that are on, and nothing when none is', () => {
        expect(restrictionsBody({ visibility: true, downloads: false, colleagues: true }, null, true)).toEqual({
            restrictions: { visibility: true, colleagues: true },
        });
        expect(restrictionsBody(NO_RESTRICTIONS, null, true)).toEqual({});
    });

    it('an edit: only the switches that changed, so an unrelated save never writes them', () => {
        const existing = { clientRestrictions: { set: { visibility: true, downloads: false, colleagues: false } } };
        expect(restrictionsBody({ visibility: true, downloads: false, colleagues: false }, existing, true)).toEqual({});
        expect(restrictionsBody({ visibility: false, downloads: false, colleagues: false }, existing, true)).toEqual({
            restrictions: { visibility: false },
        });
    });

    it('outside the audit edition: nothing, whatever the form holds', () => {
        expect(restrictionsBody({ visibility: true, downloads: true, colleagues: true }, null, false)).toEqual({});
    });
});
