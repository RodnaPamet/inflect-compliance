/**
 * Infleqt Audit 4Uo (#6458) — related requests, the Related tab of the
 * auditor's request page (owner decisions 160-163).
 *
 *   - each related request is a link to its own page, with its status and audit;
 *   - somebody who may link picks a request from any audit, never this one or
 *     one already related, and the pick is sent;
 *   - Unlink goes through the undo toast, so nothing is sent until its window
 *     closes, and a request related again inside that window stays related;
 *   - somebody who may not link sees the list only, and the picker never
 *     fetches the workspace's requests;
 *   - at the cap the picker gives way to a sentence, and a picker that does not
 *     hold every request says so.
 */
import * as React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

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

function serve(payload: RelatedRequestsPayload, list = LIST) {
    mutate = jest.fn(async () => undefined);
    swr.mockImplementation((key: string | null) =>
        key === RELATED_KEY
            ? { data: payload, error: undefined, isLoading: false, mutate }
            : key === LIST_KEY
              ? { data: list, error: undefined, isLoading: false, mutate: jest.fn() }
              : { data: undefined, isLoading: false, mutate: jest.fn() },
    );
}

beforeEach(() => {
    jest.clearAllMocks();
});
afterEach(cleanup);

describe('a picker that does not hold every request (4UH)', () => {
    it("lets the audit be chosen, and then offers that audit's requests", async () => {
        const OLD_KEY = `${LIST_KEY}?auditIds=a-0`;
        serve({ related: [], editable: true, cap: 20 });
        const base = swr.getMockImplementation()!;
        swr.mockImplementation((key: string | null) =>
            key === LIST_KEY
                ? {
                      data: { truncated: true, requests: [LIST.requests[0], LIST.requests[2]], audits: [{ id: 'a-1', title: 'FY2026 audit' }, { id: 'a-0', title: 'FY2025 audit' }] },
                      isLoading: false,
                      mutate: jest.fn(),
                  }
                : key === OLD_KEY
                  ? { data: { truncated: false, requests: [LIST.requests[1]] }, isLoading: false, mutate: jest.fn() }
                  : base(key),
        );
        const user = userEvent.setup();
        render(<RequestRelatedPanel tenantSlug="acme" requestId="r-1" />);
        expect(document.getElementById('evidence-request-related-truncated')).not.toBeNull();
        await user.click(document.getElementById('evidence-request-related-pick')!);
        expect(screen.queryByRole('option', { name: /Bank statements 2025/ })).toBeNull();
        await user.keyboard('{Escape}');

        await user.click(document.getElementById('evidence-request-related-audit')!);
        await user.click(await screen.findByRole('option', { name: 'FY2025 audit' }));
        await user.click(document.getElementById('evidence-request-related-pick')!);
        await user.click(await screen.findByRole('option', { name: /Bank statements 2025/ }));
        const fetchMock = jest.fn(async () => ({ ok: true, json: async () => ({ related: RELATED, editable: true, cap: 20 }) }));
        global.fetch = fetchMock as unknown as typeof fetch;
        await user.click(screen.getByRole('button', { name: m.link }));
        expect(JSON.parse((fetchMock.mock.calls[0] as unknown as [string, { body: string }])[1].body)).toEqual({ requestId: 'r-2' });
    });
});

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

    it('a request related again during its undo window stays: nothing is sent, and the delayed action does nothing', async () => {
        serve({ related: RELATED, editable: true, cap: 20 });
        undo.mockReturnValue('toast-1');
        const fetchMock = jest.fn();
        global.fetch = fetchMock as unknown as typeof fetch;
        const user = userEvent.setup();
        render(<RequestRelatedPanel tenantSlug="acme" requestId="r-1" />);
        await user.click(screen.getByRole('button', { name: m.unlink }));
        expect(document.getElementById('evidence-request-related-r-2')).toBeNull();

        await user.click(screen.getByRole('combobox'));
        await user.click(await screen.findByRole('option', { name: /ER-2 · Bank statements 2025/ }));
        await user.click(screen.getByRole('button', { name: m.link }));
        expect(document.getElementById('evidence-request-related-r-2')).not.toBeNull();
        expect(toast.dismiss).toHaveBeenCalledWith('toast-1');

        const call = undo.mock.calls[0][0] as { action: () => Promise<void> };
        await act(async () => {
            await call.action();
        });
        expect(fetchMock).not.toHaveBeenCalled();
        expect(document.getElementById('evidence-request-related-r-2')).not.toBeNull();
    });

    it('Undo shows the link again', async () => {
        serve({ related: RELATED, editable: true, cap: 20 });
        render(<RequestRelatedPanel tenantSlug="acme" requestId="r-1" />);
        await act(async () => {
            fireEvent.click(screen.getByRole('button', { name: m.unlink }));
        });
        expect(document.getElementById('evidence-request-related-r-2')).toBeNull();
        await act(async () => {
            (undo.mock.calls[0][0] as { undoAction: () => void }).undoAction();
        });
        expect(document.getElementById('evidence-request-related-r-2')).not.toBeNull();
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

    it('says when it does not hold every request, and only then', () => {
        serve({ related: RELATED, editable: true, cap: 20 });
        render(<RequestRelatedPanel tenantSlug="acme" requestId="r-1" />);
        expect(document.getElementById('evidence-request-related-truncated')).toBeNull();
        cleanup();

        serve({ related: RELATED, editable: true, cap: 20 }, { ...LIST, truncated: true });
        render(<RequestRelatedPanel tenantSlug="acme" requestId="r-1" />);
        expect(document.getElementById('evidence-request-related-truncated')).toHaveTextContent(
            m.truncated.replace('{count}', String(LIST.requests.length)),
        );
    });
});
