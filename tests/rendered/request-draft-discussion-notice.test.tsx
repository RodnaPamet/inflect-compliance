/**
 * The Discussion tab of a draft says who will read it.
 *
 * Comments on a request are visible to both sides, and a draft is seen by the
 * firm alone until it is opened. In an audit firm's client workspace the tab
 * says so while the request is a draft: the client reads these comments once it
 * is opened, and the firm's own Notes stay the firm's. Any other status, and a
 * workspace with no client side, shows the thread alone.
 */
import * as React from 'react';
import { render, screen } from '@testing-library/react';

jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn(), refresh: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/audits/requests/r-1',
    useSearchParams: () => new URLSearchParams('tab=discussion'),
}));
jest.mock('@/lib/nav/use-guarded-push', () => ({ useGuardedPush: () => jest.fn() }));

let edition: 'AUDIT' | null = 'AUDIT';
const swr = jest.fn();
jest.mock('@/lib/hooks/use-tenant-swr', () => ({ useTenantSWR: (key: string | null) => swr(key) }));
jest.mock('@/lib/tenant-context-provider', () => ({
    ...jest.requireActual('@/lib/tenant-context-provider'),
    useTenantApiUrl: () => (path: string) => `/api/t/acme${path}`,
    useTenantHref: () => (path: string) => `/t/acme${path}`,
    useCurrentUserId: () => 'auditor-1',
    useStoredEdition: () => edition,
}));
jest.mock('@/components/comments/LazyCommentThread', () => ({ LazyCommentThread: () => <div data-testid="comment-thread" /> }));

import { RequestDetailClient } from '@/app/t/[tenantSlug]/(app)/audits/requests/[requestId]/RequestDetailClient';
import type { EvidenceRequestRow } from '@/app/t/[tenantSlug]/(app)/audits/requests/_components/request-types';
import en from '../../messages/en.json';

const m = en.audits.evidenceRequests.draftDiscussion;

function request(status: EvidenceRequestRow['status']): EvidenceRequestRow {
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
        status,
        requesters: [{ id: 'auditor-1', name: 'Ana' }],
        requestees: [{ id: 'client-1', name: 'Ben' }],
        evidence: [],
        createdByUserId: 'auditor-1',
        createdAt: '2026-12-01T09:00:00.000Z',
        updatedAt: '2026-12-01T09:00:00.000Z',
        openedAt: status === 'DRAFT' ? null : '2026-12-01T09:05:00.000Z',
        submittedAt: null,
        submittedByUserId: null,
        responseNote: null,
        decidedAt: null,
        decidedByUserId: null,
        returnReason: null,
        cancelledAt: null,
        actions: { edit: true, link: false, transitions: [] },
    };
}

function open(status: EvidenceRequestRow['status']) {
    swr.mockImplementation((key: string | null) =>
        key === '/audits/evidence-requests/r-1'
            ? { data: request(status), error: undefined, isLoading: false, mutate: jest.fn() }
            : { data: undefined, isLoading: false, mutate: jest.fn() },
    );
    render(<RequestDetailClient tenantSlug="acme" requestId="r-1" />);
    expect(screen.getByTestId('comment-thread')).toBeInTheDocument();
}

beforeEach(() => {
    edition = 'AUDIT';
});

describe('the discussion of a draft', () => {
    it('says the client will read it once the request is opened, and where the firm keeps its own notes', () => {
        open('DRAFT');
        const notice = document.getElementById('evidence-request-draft-discussion');
        expect(notice).toHaveTextContent(m.title);
        expect(notice).toHaveTextContent(m.body);
    });

    it.each(['OPEN', 'RETURNED', 'ACCEPTED'] as const)('says nothing more once the request is %s', (status) => {
        open(status);
        expect(document.getElementById('evidence-request-draft-discussion')).toBeNull();
    });

    it('says nothing in a workspace with no client side', () => {
        edition = null;
        open('DRAFT');
        expect(document.getElementById('evidence-request-draft-discussion')).toBeNull();
    });
});
