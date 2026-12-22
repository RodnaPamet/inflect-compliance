/**
 * A decision on an evidence request is made on the submission the page showed.
 *
 *   - Accept and Return send that submission's time, so the server can refuse
 *     a decision on another one;
 *   - when the page reads the request again and it was submitted again, the
 *     dialog in progress closes, the page says so, and neither is offered until
 *     the person asks to see what was submitted, which opens Documents;
 *   - when the server refuses the decision because the request changed, the page
 *     reads the request again.
 */
import * as React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';

jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn(), refresh: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/audits/requests/r-1',
    useSearchParams: () => new URLSearchParams('tab=discussion'),
}));
jest.mock('@/lib/nav/use-guarded-push', () => ({ useGuardedPush: () => jest.fn() }));

const swr = jest.fn();
jest.mock('@/lib/hooks/use-tenant-swr', () => ({ useTenantSWR: (key: string | null) => swr(key) }));
jest.mock('@/lib/tenant-context-provider', () => ({
    ...jest.requireActual('@/lib/tenant-context-provider'),
    useTenantApiUrl: () => (path: string) => `/api/t/acme${path}`,
    useTenantHref: () => (path: string) => `/t/acme${path}`,
    useCurrentUserId: () => 'auditor-1',
    useStoredEdition: () => 'AUDIT',
}));
const toast = { success: jest.fn(), error: jest.fn(), info: jest.fn(), warning: jest.fn(), dismiss: jest.fn() };
jest.mock('@/components/ui/hooks', () => ({ ...jest.requireActual('@/components/ui/hooks'), useToast: () => toast }));
jest.mock('@/components/comments/LazyCommentThread', () => ({ LazyCommentThread: () => <div data-testid="comment-thread" /> }));

import { RequestDetailClient } from '@/app/t/[tenantSlug]/(app)/audits/requests/[requestId]/RequestDetailClient';
import type { EvidenceRequestRow } from '@/app/t/[tenantSlug]/(app)/audits/requests/_components/request-types';
import en from '../../messages/en.json';

const KEY = '/audits/evidence-requests/r-1';
const FIRST = '2026-12-02T10:00:00.000Z';
const SECOND = '2026-12-02T11:30:00.000Z';
const m = en.audits.evidenceRequests.resubmitted;

function submitted(at: string, itemTitle: string): EvidenceRequestRow {
    return {
        id: 'r-1',
        auditId: 'a-1',
        auditTitle: 'FY2026 audit',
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
        clientItems: [
            {
                id: `i-${at}`,
                kind: 'LINK',
                title: itemTitle,
                url: 'https://share.example.com/x',
                fileName: null,
                sizeBytes: null,
                addedBy: { id: 'client-1', name: 'Ben' },
                createdAt: at,
                promotedEvidenceId: null,
            },
        ],
        createdByUserId: 'auditor-1',
        createdAt: '2026-12-01T09:00:00.000Z',
        updatedAt: at,
        openedAt: '2026-12-01T09:05:00.000Z',
        submittedAt: at,
        submittedByUserId: 'client-1',
        responseNote: null,
        decidedAt: null,
        decidedByUserId: null,
        returnReason: null,
        cancelledAt: null,
        actions: { edit: false, link: false, transitions: ['ACCEPT', 'RETURN', 'CANCEL'] },
    };
}

const byId = (id: string) => document.getElementById(id);
const page = <RequestDetailClient tenantSlug="acme" requestId="r-1" />;
let mutate: jest.Mock;
let fetchMock: jest.Mock;

/** What the next read of the request answers. */
function serve(row: EvidenceRequestRow) {
    swr.mockImplementation((key: string | null) =>
        key === KEY ? { data: row, error: undefined, isLoading: false, mutate } : { data: undefined, isLoading: false, mutate: jest.fn() },
    );
}
const sentBody = () => JSON.parse(fetchMock.mock.calls[0][1].body as string);

beforeEach(() => {
    jest.clearAllMocks();
    mutate = jest.fn(async () => undefined);
    fetchMock = jest.fn(async () => ({ ok: true, status: 200, json: async () => submitted(FIRST, 'First list') }));
    global.fetch = fetchMock as unknown as typeof fetch;
});

describe('a decision names the submission the page showed', () => {
    it('Accept sends its time', async () => {
        serve(submitted(FIRST, 'First list'));
        render(page);
        fireEvent.click(byId('evidence-request-accept')!);
        await act(async () => {
            fireEvent.click(await screen.findByRole('button', { name: en.audits.evidenceRequests.transition.ACCEPT, hidden: false }));
        });
        expect(sentBody()).toEqual({ transition: 'ACCEPT', expectedSubmittedAt: FIRST });
    });

    it('Return sends its time with the reason', async () => {
        serve(submitted(FIRST, 'First list'));
        render(page);
        fireEvent.click(byId('evidence-request-return')!);
        await waitFor(() => expect(byId('evidence-request-act-text')).not.toBeNull());
        fireEvent.change(byId('evidence-request-act-text')!, { target: { value: 'Wrong quarter' } });
        await act(async () => {
            fireEvent.click(byId('evidence-request-act-confirm')!);
        });
        expect(sentBody()).toEqual({ transition: 'RETURN', reason: 'Wrong quarter', expectedSubmittedAt: FIRST });
    });
});

describe('a request submitted again while the page is open', () => {
    it('closes the decision in progress, says so, and offers none until what was submitted is shown', async () => {
        serve(submitted(FIRST, 'First list'));
        const { rerender } = render(page);
        expect(screen.queryByText(m.title)).toBeNull();
        fireEvent.click(byId('evidence-request-accept')!);
        await screen.findByRole('dialog');

        serve(submitted(SECOND, 'Second list'));
        rerender(<RequestDetailClient tenantSlug="acme" requestId="r-1" />);
        expect(screen.getByText(m.title)).toBeInTheDocument();
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
        expect(byId('evidence-request-accept')).toBeNull();
        expect(byId('evidence-request-return')).toBeNull();
        expect(screen.queryByText('Second list')).toBeNull();

        fireEvent.click(byId('evidence-request-show-resubmitted')!);
        expect(screen.getByText('Second list')).toBeInTheDocument();
        expect(screen.queryByText(m.title)).toBeNull();
        fireEvent.click(byId('evidence-request-accept')!);
        await act(async () => {
            fireEvent.click(await screen.findByRole('button', { name: en.audits.evidenceRequests.transition.ACCEPT, hidden: false }));
        });
        expect(sentBody()).toEqual({ transition: 'ACCEPT', expectedSubmittedAt: SECOND });
    });

    it('is read again when the server refuses the decision', async () => {
        serve(submitted(FIRST, 'First list'));
        render(page);
        fetchMock.mockResolvedValue({
            ok: false,
            status: 409,
            json: async () => ({ error: { message: 'changed', details: { reason: 'EVIDENCE_REQUEST_CHANGED' } } }),
        });
        fireEvent.click(byId('evidence-request-accept')!);
        await act(async () => {
            fireEvent.click(await screen.findByRole('button', { name: en.audits.evidenceRequests.transition.ACCEPT, hidden: false }));
        });
        expect(mutate).toHaveBeenCalledWith();
        expect(toast.error).toHaveBeenCalledWith('changed');
    });
});
