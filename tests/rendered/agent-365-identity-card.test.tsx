/**
 * THE AGENT'S MICROSOFT AGENT 365 IDENTITY, rendered (#6337, the card for
 * `/admin/agents/:agentId/agent-365`).
 *
 *   1. IT OFFERS ONLY WHAT THE SERVER OFFERS: Register, Remove and "Disable in
 *      Entra" follow the payload's `offers`, ANDed with the page's register
 *      gate; a viewer without it is offered nothing whatever `offers` says.
 *   2. Register POSTs, the retry PATCHes, and Remove DELETEs only after its
 *      confirmation; a refusal is the server's sentence.
 *   3. It says why nothing can be done: no connection, two connections, and a
 *      retired agent whose identity Entra has not confirmed disabled.
 */
import * as React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';

jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), back: jest.fn() }),
    usePathname: () => '/t/acme/agents/agt_1',
    useSearchParams: () => new URLSearchParams(),
}));

jest.mock('next-intl', () => {
    const en = require('../../messages/en.json');
    const make = (ns: string) => {
        const dict = ns.split('.').reduce<unknown>(
            (o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined),
            en,
        ) ?? {};
        const t = (key: string, values?: Record<string, string | number>) => {
            const v = key.split('.').reduce<unknown>(
                (o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined),
                dict,
            );
            if (typeof v !== 'string') return key;
            return values ? v.replace(/\{(\w+)\}/g, (m, name) => (name in values ? String(values[name]) : m)) : v;
        };
        t.rich = t;
        return t;
    };
    return { useTranslations: (ns: string) => make(ns), useLocale: () => 'en' };
});

jest.mock('@/lib/tenant-context-provider', () => ({
    useTenantApiUrl: () => (path: string) => `/api/t/acme${path}`,
    useTenantHref: () => (path: string) => `/t/acme${path}`,
}));

const mockToast = { success: jest.fn(), error: jest.fn(), info: jest.fn(), warning: jest.fn(), dismiss: jest.fn() };
jest.mock('sonner', () => ({ toast: mockToast, Toaster: () => null }));

let payload: Record<string, unknown> | undefined;
const swrMutate = jest.fn(async () => undefined);
jest.mock('@/lib/hooks/use-tenant-swr', () => ({
    useTenantSWR: () => ({ data: payload, error: undefined, isLoading: !payload, mutate: swrMutate }),
}));

import { Agent365IdentityCard } from '@/app/t/[tenantSlug]/(app)/agents/[agentId]/tabs/Agent365IdentityCard';

const OBJECT_ID = '0f0f0f0f-1111-4222-8333-444444444444';
const NO_OFFERS = { register: false, remove: false, retryDisable: false };
const view = (over: Record<string, unknown> = {}) => ({
    identity: { state: 'NONE', entraObjectId: null, registeredAt: null, disabledAt: null, deletedAt: null },
    connection: 'CONNECTED',
    agentRetired: false,
    offers: NO_OFFERS,
    ...over,
});
const active = { state: 'ACTIVE', entraObjectId: OBJECT_ID, registeredAt: '2026-12-12T10:00:00.000Z', disabledAt: null, deletedAt: null };

function mockFetch(response: { ok: boolean; error?: string } = { ok: true }) {
    const calls: Array<{ url: string; method?: string }> = [];
    global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
        calls.push({ url, method: init?.method });
        return { ok: response.ok, json: async () => (response.ok ? {} : { error: response.error }) } as Response;
    }) as unknown as typeof fetch;
    return calls;
}

const renderCard = (canManageRegistry = true) =>
    render(<Agent365IdentityCard tenantSlug="acme" agentId="agt_1" canManageRegistry={canManageRegistry} />);
const URL = '/api/t/acme/admin/agents/agt_1/agent-365';

beforeEach(() => {
    jest.clearAllMocks();
    payload = view();
});

describe('what it offers', () => {
    it('offers Register when the server does, and POSTs it', async () => {
        payload = view({ offers: { ...NO_OFFERS, register: true } });
        const calls = mockFetch();
        renderCard();
        expect(screen.getByTestId('agent-365-state')).toHaveTextContent('Not registered');
        expect(screen.queryByTestId('agent-365-remove')).not.toBeInTheDocument();
        fireEvent.click(screen.getByTestId('agent-365-register'));
        await waitFor(() => expect(calls).toEqual([{ url: URL, method: 'POST' }]));
        await waitFor(() => expect(swrMutate).toHaveBeenCalled());
    });

    it('offers nothing to a viewer without the register gate, whatever the payload says', () => {
        payload = view({ offers: { register: true, remove: true, retryDisable: true } });
        renderCard(false);
        expect(screen.queryByRole('button')).not.toBeInTheDocument();
    });

    it("shows the server's refusal sentence", async () => {
        payload = view({ offers: { ...NO_OFFERS, register: true } });
        mockFetch({ ok: false, error: "The agent's owner was not found in the Microsoft Entra directory." });
        renderCard();
        fireEvent.click(screen.getByTestId('agent-365-register'));
        expect(await screen.findByTestId('agent-365-error')).toHaveTextContent('owner was not found');
    });

    it('removes only after the confirmation', async () => {
        payload = view({ identity: active, offers: { ...NO_OFFERS, remove: true } });
        const calls = mockFetch();
        renderCard();
        expect(screen.getByTestId('agent-365-state')).toHaveTextContent('Registered');
        expect(screen.getByTestId('agent-365-identity')).toHaveTextContent(OBJECT_ID);
        fireEvent.click(screen.getByTestId('agent-365-remove'));
        expect(calls).toHaveLength(0);
        const dialog = await screen.findByRole('dialog');
        fireEvent.click(within(dialog).getByRole('button', { name: 'Remove identity' }));
        await waitFor(() => expect(calls).toEqual([{ url: URL, method: 'DELETE' }]));
    });

    it('offers the retry for a retired agent whose identity is still enabled, and PATCHes it', async () => {
        payload = view({ identity: active, agentRetired: true, offers: { ...NO_OFFERS, remove: true, retryDisable: true } });
        const calls = mockFetch();
        renderCard();
        expect(screen.getByTestId('agent-365-retired-still-enabled')).toBeInTheDocument();
        fireEvent.click(screen.getByTestId('agent-365-retry-disable'));
        await waitFor(() => expect(calls).toEqual([{ url: URL, method: 'PATCH' }]));
    });
});

describe('why nothing can be done', () => {
    it('points to Integrations when no connection exists', () => {
        payload = view({ connection: 'NONE' });
        renderCard();
        expect(screen.getByTestId('agent-365-no-connection')).toHaveTextContent('Admin → Integrations');
        expect(screen.queryByRole('button')).not.toBeInTheDocument();
    });

    it('says two connections are one too many', () => {
        payload = view({ connection: 'AMBIGUOUS' });
        renderCard();
        expect(screen.getByTestId('agent-365-ambiguous')).toBeInTheDocument();
    });

    it('shows a disabled identity with its date', () => {
        payload = view({
            identity: { ...active, state: 'DISABLED', disabledAt: '2026-12-13T08:00:00.000Z' },
            agentRetired: true,
        });
        renderCard();
        expect(screen.getByTestId('agent-365-state')).toHaveTextContent('Disabled (agent retired)');
        expect(screen.getByTestId('agent-365-identity')).toHaveTextContent('Disabled in Entra');
    });
});
