/**
 * "CONNECT MICROSOFT FOR WORK IQ", rendered (Agent 365 Step 5a).
 *
 *   1. It renders nothing unless the workspace's connection names a Work IQ
 *      sign-in app (`availability: AVAILABLE`).
 *   2. It offers Connect only where the server says this viewer may.
 *   3. Connect POSTs and sends the browser to the URL the server returned;
 *      Disconnect DELETEs. It shows when a held sign-in stops working, never
 *      a token.
 *   4. The callback's outcome is one sentence; an unknown one shows nothing.
 */
import * as React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

let search = new URLSearchParams();
jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useSearchParams: () => search,
}));

jest.mock('next-intl', () => {
    const en = require('../../messages/en.json');
    const make = (ns: string) => {
        const dict = ns.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), en) ?? {};
        const t = (key: string, values?: Record<string, string | number>) => {
            const v = key.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), dict);
            if (typeof v !== 'string') return key;
            return values ? v.replace(/\{(\w+)\}/g, (m, name) => (name in values ? String(values[name]) : m)) : v;
        };
        return t;
    };
    return { useTranslations: (ns: string) => make(ns), useLocale: () => 'en' };
});

jest.mock('@/lib/tenant-context-provider', () => ({
    useTenantApiUrl: () => (path: string) => `/api/t/acme${path}`,
}));

let payload: Record<string, unknown> | undefined;
const swrMutate = jest.fn(async () => undefined);
jest.mock('@/lib/hooks/use-tenant-swr', () => ({
    useTenantSWR: () => ({ data: payload, error: undefined, isLoading: !payload, mutate: swrMutate }),
}));

const assign = jest.fn();
jest.mock('@/app/t/[tenantSlug]/(app)/agents/[agentId]/tabs/leave-for-microsoft', () => ({
    leaveForMicrosoft: (url: string) => assign(url),
}));

import { WorkIqConnectSection } from '@/app/t/[tenantSlug]/(app)/agents/[agentId]/tabs/WorkIqConnectSection';


function mockFetch(body: unknown, ok = true) {
    const calls: Array<{ url: string; method?: string }> = [];
    global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
        calls.push({ url, method: init?.method });
        return { ok, json: async () => body } as Response;
    }) as unknown as typeof fetch;
    return calls;
}

beforeEach(() => {
    search = new URLSearchParams();
    assign.mockReset();
    swrMutate.mockClear();
});

describe('WorkIqConnectSection', () => {
    it('renders nothing unless Work IQ is set up', () => {
        payload = { availability: 'NOT_CONFIGURED', staged: null, mayConnect: true };
        const { container } = render(<WorkIqConnectSection agentId="agt_1" />);
        expect(container).toBeEmptyDOMElement();
    });

    it('offers nothing to a viewer the server does not let connect', () => {
        payload = { availability: 'AVAILABLE', staged: null, mayConnect: false };
        render(<WorkIqConnectSection agentId="agt_1" />);
        expect(screen.getByTestId('work-iq-none')).toBeInTheDocument();
        expect(screen.queryByTestId('work-iq-connect')).toBeNull();
    });

    it('Connect POSTs and goes to the URL the server returned', async () => {
        payload = { availability: 'AVAILABLE', staged: null, mayConnect: true };
        const calls = mockFetch({ authorizeUrl: 'https://login.microsoftonline.com/t/oauth2/v2.0/authorize?x=1' });
        render(<WorkIqConnectSection agentId="agt_1" />);
        fireEvent.click(screen.getByTestId('work-iq-connect'));
        await waitFor(() => expect(assign).toHaveBeenCalledWith('https://login.microsoftonline.com/t/oauth2/v2.0/authorize?x=1'));
        expect(calls[0]).toEqual({ url: '/api/t/acme/agent-365/work-iq?agentId=agt_1', method: 'POST' });
    });

    it('shows the server\'s refusal and goes nowhere', async () => {
        payload = { availability: 'AVAILABLE', staged: null, mayConnect: true };
        mockFetch({ error: { message: 'Work IQ is not set up.' } }, false);
        render(<WorkIqConnectSection agentId="agt_1" />);
        fireEvent.click(screen.getByTestId('work-iq-connect'));
        expect(await screen.findByTestId('work-iq-error')).toBeInTheDocument();
        expect(assign).not.toHaveBeenCalled();
    });

    it('shows a held sign-in by its expiry, and Disconnect DELETEs', async () => {
        payload = { availability: 'AVAILABLE', staged: { expiresAt: '2026-12-13T12:00:00.000Z' }, mayConnect: true };
        const calls = mockFetch({ removed: true });
        render(<WorkIqConnectSection agentId="agt_1" />);
        expect(screen.getByTestId('work-iq-staged')).toBeInTheDocument();
        expect(screen.getByTestId('work-iq-connect')).toHaveTextContent('Sign in again');
        fireEvent.click(screen.getByTestId('work-iq-disconnect'));
        await waitFor(() => expect(calls[0]).toEqual({ url: '/api/t/acme/agent-365/work-iq', method: 'DELETE' }));
        await waitFor(() => expect(swrMutate).toHaveBeenCalled());
    });

    it('says how the round trip ended, and ignores an outcome it does not know', () => {
        payload = { availability: 'AVAILABLE', staged: null, mayConnect: true };
        search = new URLSearchParams('workiq=not_your_account');
        const { unmount } = render(<WorkIqConnectSection agentId="agt_1" />);
        expect(screen.getByTestId('work-iq-outcome').textContent).not.toMatch(/outcome\./);
        unmount();
        search = new URLSearchParams('workiq=<script>');
        render(<WorkIqConnectSection agentId="agt_1" />);
        expect(screen.queryByTestId('work-iq-outcome')).toBeNull();
    });
});
