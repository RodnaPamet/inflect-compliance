/**
 * Infleqt Audit 3c (#6238) — a Client manager's "Colleagues" control on the
 * request page, and an auditor's own switch for request status bells on the
 * notifications page (owner decisions 46, 47, 67-70).
 *
 * The control appears only where the server's `actions.REASSIGN` says the
 * person may add colleagues, and its picker offers only the company's people
 * not yet on the request. The switch appears only where the server says it
 * exists (an audit edition workspace), and saves the person's own choice.
 */
import * as React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/client',
    useSearchParams: () => new URLSearchParams(),
}));
jest.mock('@/lib/nav/use-guarded-push', () => ({ useGuardedPush: () => jest.fn() }));

import { ClientRequestDetail } from '@/components/client/ClientRequestDetail';
import { RequestStatusBellsSwitch } from '@/components/notifications/RequestStatusBellsSwitch';
import type { ClientRequestDetail as Detail } from '@/components/client/client-request-types';
import en from '../../messages/en.json';

const t = en.clientRequests;

function detail(reassign: boolean): Detail {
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
        askedOfMe: false,
        description: null,
        requestees: [{ id: 'u-1', name: 'Ana', primary: true }],
        requesters: [{ id: 'aud', name: 'Ana Auditor', primary: true }],
        history: [],
        submittedAt: null,
        responseNote: null,
        returnReason: null,
        uploadLimits: { maxBytes: 50 * 1024 * 1024, acceptedTypes: ['application/pdf', 'text/csv', 'image/png'] },
        items: [],
        actions: { LINK: false, SUBMIT: false, COMMENT: true, REASSIGN: reassign, RECALL: false },
    };
}

function serve(body: Detail, colleagues: Array<{ id: string; name: string | null }>) {
    const calls: string[] = [];
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        calls.push(url);
        if (url.endsWith('/comments')) {
            return { ok: true, status: 200, json: async () => ({ threads: [], truncated: false, canComment: true }) } as unknown as Response;
        }
        if (url.endsWith('/client/colleagues')) {
            return { ok: true, status: 200, json: async () => ({ colleagues, truncated: false }) } as unknown as Response;
        }
        return { ok: true, status: 200, json: async () => body } as unknown as Response;
    }) as unknown as typeof fetch;
    return calls;
}

describe('the Colleagues control on the request page', () => {
    it('is not offered where the server says the person may not add colleagues', async () => {
        serve(detail(false), []);
        render(<ClientRequestDetail tenantSlug="acme" requestId="r-1" />);
        expect(await screen.findByText('Leaver list', { exact: false })).toBeInTheDocument();
        expect(document.getElementById('client-request-add-colleagues')).toBeNull();
    });

    it('opens a picker over the company’s people, leaving out those already on the request', async () => {
        const calls = serve(detail(true), [{ id: 'u-1', name: 'Ana' }]);
        render(<ClientRequestDetail tenantSlug="acme" requestId="r-1" />);
        const button = await waitFor(() => {
            const b = document.getElementById('client-request-add-colleagues');
            if (!b) throw new Error('not yet');
            return b;
        });
        fireEvent.click(button);
        expect(await screen.findByText(t.colleaguesNone)).toBeInTheDocument();
        expect(calls).toContain('/api/t/acme/client/colleagues');
    });
});

describe('the request status bells switch', () => {
    it('renders nothing where the workspace has no such switch', async () => {
        global.fetch = jest.fn(async () => ({ ok: true, status: 200, json: async () => ({ available: false, on: false }) }) as unknown as Response) as unknown as typeof fetch;
        const { container } = render(<RequestStatusBellsSwitch url="/api/t/acme/notifications/request-status-bells" />);
        await waitFor(() => expect(global.fetch).toHaveBeenCalled());
        expect(container.innerHTML).toBe('');
    });

    it('shows the person’s own setting, off by default, and saves a change', async () => {
        const fetchMock = jest.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
            const on = init?.method === 'PUT' ? (JSON.parse(String(init.body)) as { on: boolean }).on : false;
            return { ok: true, status: 200, json: async () => ({ available: true, on }) } as unknown as Response;
        });
        global.fetch = fetchMock as unknown as typeof fetch;
        render(<RequestStatusBellsSwitch url="/api/t/acme/notifications/request-status-bells" />);
        expect(await screen.findByText(en.notifications.requestStatusBells.off)).toBeInTheDocument();
        fireEvent.click(screen.getByRole('switch'));
        expect(await screen.findByText(en.notifications.requestStatusBells.on)).toBeInTheDocument();
        const put = fetchMock.mock.calls.find(([, init]) => init?.method === 'PUT');
        expect(put?.[1]?.body).toBe(JSON.stringify({ on: true }));
    });
});
