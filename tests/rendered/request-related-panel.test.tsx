/**
 * Infleqt Audit 4Uo (#6458) — related requests, the Related tab of the
 * auditor's request page (owner decisions 160-163).
 *
 *   - each related request is a link to its own page, with its status and audit;
 *   - somebody who may link picks a request from any audit, never this one or
 *     one already related, and the pick is sent;
 *   - Unlink goes through the undo toast, so nothing is sent until its window
 *     closes;
 *   - somebody who may not link sees the list only, and the picker never
 *     fetches the workspace's requests;
 *   - at the cap the picker gives way to a sentence.
 */
import * as React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn(), refresh: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/audits/requests/r-1',
    useSearchParams: () => new URLSearchParams(),
}));

const swr = jest.fn();
jest.mock('@/lib/hooks/use-tenant-swr', () => ({
    useTenantSWR: (key: string | null) => swr(key),
}));
jest.mock('@/lib/tenant-context-provider', () => ({
    useTenantApiUrl: () => (path: string) => `/api/t/acme${path}`,
}));

const toast = { success: jest.fn(), error: jest.fn(), info: jest.fn(), warning: jest.fn(), dismiss: jest.fn() };
const undo = jest.fn();
jest.mock('@/components/ui/hooks', () => ({
    ...jest.requireActual('@/components/ui/hooks'),
    useToast: () => toast,
    useToastWithUndo: () => undo,
}));

import {
    RequestRelatedPanel,
    relatableOptions,
} from '@/app/t/[tenantSlug]/(app)/audits/requests/_components/RequestRelatedPanel';
import type { RelatedRequestsPayload } from '@/app/t/[tenantSlug]/(app)/audits/requests/_components/request-types';
import en from '../../messages/en.json';

const m = en.requestPage.related;
const RELATED_KEY = '/audits/evidence-requests/r-1/related';
const LIST_KEY = '/audits/evidence-requests';

const RELATED: RelatedRequestsPayload['related'] = [
    {
        id: 'r-2',
        label: 'ER-2',
        title: 'Bank statements 2025',
        status: 'ACCEPTED',
        dueDate: '2025-03-01T00:00:00.000Z',
        auditId: 'a-0',
        auditTitle: 'FY2025 audit',
        linkedAt: '2026-12-21T09:00:00.000Z',
        linkedBy: { id: 'u-1', name: 'Paula Partner' },
    },
];

const LIST = {
    truncated: false,
    requests: [
        { id: 'r-1', label: 'ER-1', title: 'Bank statements 2026', auditTitle: 'FY2026 audit' },
        { id: 'r-2', label: 'ER-2', title: 'Bank statements 2025', auditTitle: 'FY2025 audit' },
        { id: 'r-3', label: 'ER-3', title: 'Leaver list', auditTitle: 'FY2026 audit' },
    ],
};

let mutate: jest.Mock;

function serve(payload: RelatedRequestsPayload) {
    mutate = jest.fn(async () => undefined);
    swr.mockImplementation((key: string | null) =>
        key === RELATED_KEY
            ? { data: payload, error: undefined, isLoading: false, mutate }
            : key === LIST_KEY
              ? { data: LIST, error: undefined, isLoading: false, mutate: jest.fn() }
              : { data: undefined, isLoading: false, mutate: jest.fn() },
    );
}

beforeEach(() => {
    jest.clearAllMocks();
});
afterEach(cleanup);

describe('the Related tab', () => {
    it('lists each related request as a link to its page, with its status and audit', () => {
        serve({ related: RELATED, editable: false, cap: 20 });
        render(<RequestRelatedPanel tenantSlug="acme" requestId="r-1" />);
        const link = screen.getByRole('link', { name: 'ER-2 · Bank statements 2025' });
        expect(link).toHaveAttribute('href', '/t/acme/audits/requests/r-2');
        expect(screen.getByText('FY2025 audit')).toBeInTheDocument();
        expect(screen.getByText(en.audits.evidenceRequests.status.ACCEPTED)).toBeInTheDocument();
    });

    it('offers nothing to change, and fetches no picker list, to somebody who may not link', () => {
        serve({ related: RELATED, editable: false, cap: 20 });
        render(<RequestRelatedPanel tenantSlug="acme" requestId="r-1" />);
        expect(screen.queryByRole('button', { name: m.unlink })).toBeNull();
        expect(screen.queryByRole('button', { name: m.link })).toBeNull();
        expect(swr).not.toHaveBeenCalledWith(LIST_KEY);
    });

    it('unlinks through the undo toast, sending nothing until it closes', async () => {
        serve({ related: RELATED, editable: true, cap: 20 });
        const fetchMock = jest.fn();
        global.fetch = fetchMock as unknown as typeof fetch;
        render(<RequestRelatedPanel tenantSlug="acme" requestId="r-1" />);
        await act(async () => {
            fireEvent.click(screen.getByRole('button', { name: m.unlink }));
        });
        expect(undo).toHaveBeenCalledTimes(1);
        expect(fetchMock).not.toHaveBeenCalled();
        const call = undo.mock.calls[0][0] as { action: () => Promise<void> };
        fetchMock.mockResolvedValue({ ok: true, json: async () => ({ related: [], editable: true, cap: 20 }) });
        await act(async () => {
            await call.action();
        });
        expect(fetchMock).toHaveBeenCalledWith('/api/t/acme/audits/evidence-requests/r-1/related/r-2', { method: 'DELETE' });
    });

    it('gives way to a sentence at the cap', () => {
        serve({ related: RELATED, editable: true, cap: 1 });
        render(<RequestRelatedPanel tenantSlug="acme" requestId="r-1" />);
        expect(screen.queryByRole('button', { name: m.link })).toBeNull();
        expect(document.getElementById('evidence-request-related-full')).not.toBeNull();
    });
});

describe('the picker', () => {
    it('offers every other request the viewer sees, never this one or one already related', () => {
        expect(relatableOptions(LIST.requests, 'r-1', RELATED).map((o) => o.value)).toEqual(['r-3']);
        expect(relatableOptions(LIST.requests, 'r-1', RELATED)[0].label).toBe('ER-3 · Leaver list · FY2026 audit');
    });
});
