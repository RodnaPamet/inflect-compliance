/**
 * WHERE AN AGENT PUBLISHES ITS SIGNING KEYS, rendered inside its Spending
 * authority card (Agent Pay 2.4, over `/admin/agents/:agentId/signing-directory`).
 *
 *   1. THE STATE IS SAID IN WORDS: not recorded, valid with the key ids and the
 *      time, or not usable with the reason. "Not recorded" is not a failure,
 *      and Valid says what it does not prove.
 *   2. A WRITE IS OFFERED ONLY WHERE THE SERVER TAKES IT.
 *   3. Recording PUTs the address and keeps the form open over a refusal;
 *      "Check now" POSTs; removing DELETEs only after the undo window, and while
 *      it waits nothing else is offered.
 */
import * as React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), back: jest.fn() }),
    usePathname: () => '/t/acme/agents/agt_1',
    useSearchParams: () => new URLSearchParams(),
}));

jest.mock('next-intl', () => {
    const en = require('../../messages/en.json');
    const make = (ns: string) => {
        const dict = (en as Record<string, unknown>)[ns] ?? {};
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

type ToastFactory = (id: number) => React.ReactElement;
const mockCustomToasts: ToastFactory[] = [];
const mockToast = {
    success: jest.fn(),
    error: jest.fn(),
    dismiss: jest.fn(),
    custom: (factory: ToastFactory) => mockCustomToasts.push(factory),
};
jest.mock('sonner', () => ({ toast: mockToast, Toaster: () => null }));

let directoryPayload: Record<string, unknown> | undefined;
let directoryError: Error | undefined;
const directoryMutate = jest.fn(async () => undefined);
jest.mock('@/lib/hooks/use-tenant-swr', () => ({
    useTenantSWR: (path: string) =>
        path.endsWith('/signing-directory')
            ? { data: directoryPayload, error: directoryError, isLoading: !directoryPayload, mutate: directoryMutate }
            : {
                  data: { agentId: 'agt_1', agentStatus: 'DRAFT', viewerMayDeclare: true, envelopes: [] },
                  error: undefined,
                  isLoading: false,
                  mutate: jest.fn(),
              },
}));

import { SpendingAuthorityCard } from '@/app/t/[tenantSlug]/(app)/agents/[agentId]/tabs/SpendingAuthorityCard';
import { __resetPendingUndoToastsForTest } from '@/components/ui/hooks/use-toast-with-undo';
import { SIGNING_DIRECTORY_OUTCOMES } from '@/lib/agentic/signing-directory';

const API = '/api/t/acme/admin/agents/agt_1/signing-directory';
const KEY = 'poqkLGiymh_W0uP6PZFw-dvez3QJT5SolqXBCW38r0U';

const directory = (over: Record<string, unknown> = {}) => ({
    origin: 'https://agent.example',
    directoryUrl: 'https://agent.example/.well-known/http-message-signatures-directory',
    setByUserId: 'u_recorder',
    setAt: '2026-12-20T09:00:00.000Z',
    outcome: 'VALID',
    httpStatus: null,
    lastCheckedAt: '2026-12-22T06:19:00.000Z',
    lastValidAt: '2026-12-22T06:19:00.000Z',
    keyIds: [KEY],
    ...over,
});

const answered = (row: ReturnType<typeof directory> | null, over: Record<string, unknown> = {}) => ({
    agentId: 'agt_1',
    directory: row,
    holdsSpendingAuthority: false,
    viewerMayWrite: true,
    ...over,
});

function mockFetch(response: { ok: boolean; error?: string } = { ok: true }) {
    const calls: Array<{ url: string; method?: string; body: unknown }> = [];
    global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
        calls.push({ url, method: init?.method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
        return { ok: response.ok, json: async () => (response.ok ? {} : { error: { message: response.error } }) } as Response;
    }) as unknown as typeof fetch;
    return calls;
}

const renderCard = (canManageRegistry = true) =>
    render(
        <SpendingAuthorityCard
            tenantSlug="acme"
            agentId="agt_1"
            canManageRegistry={canManageRegistry}
            people={[{ id: 'u_recorder', label: 'Rae Recorder' }]}
        />,
    );
const section = () => screen.getByTestId('agent-signing-directory');
const writes = ['edit', 'check', 'remove'].map((act) => `agent-signing-directory-${act}`);

beforeEach(() => {
    jest.clearAllMocks();
    mockCustomToasts.length = 0;
    __resetPendingUndoToastsForTest();
    directoryPayload = answered(directory());
    directoryError = undefined;
});

describe('what the section says', () => {
    it('says a directory is not recorded, as no failure, and offers to record one', () => {
        directoryPayload = answered(null, { holdsSpendingAuthority: true });
        renderCard();
        expect(screen.getByTestId('agent-signing-directory-state')).toHaveTextContent('Not recorded');
        expect(screen.getByTestId('agent-signing-directory-none')).toBeInTheDocument();
        expect(within(section()).queryByRole('alert')).not.toBeInTheDocument();
        expect(screen.getByTestId('agent-signing-directory-edit')).toHaveTextContent('Record directory');
        expect(screen.queryByTestId('agent-signing-directory-check')).not.toBeInTheDocument();
        expect(screen.queryByTestId('agent-signing-directory-remove')).not.toBeInTheDocument();
    });

    it('says a valid one is valid, with its site, its key ids and who recorded it, and what that does not prove', () => {
        renderCard();
        expect(screen.getByTestId('agent-signing-directory-state')).toHaveTextContent('Valid');
        expect(section()).toHaveTextContent('https://agent.example');
        expect(section()).toHaveTextContent('Rae Recorder');
        expect(screen.getByTestId('agent-signing-directory-keys')).toHaveTextContent(KEY);
        expect(section()).toHaveTextContent("it does not prove that the keys are this agent's");
        expect(screen.queryByTestId('agent-signing-directory-reason')).not.toBeInTheDocument();
    });

    it('names every way a directory fails, in a sentence of its own', () => {
        const said = new Set<string>();
        for (const outcome of SIGNING_DIRECTORY_OUTCOMES.filter((o) => o !== 'VALID')) {
            directoryPayload = answered(directory({ outcome, httpStatus: outcome === 'HTTP_ERROR' ? 404 : null }));
            const view = renderCard();
            expect(screen.getByTestId('agent-signing-directory-state')).toHaveTextContent('Not usable');
            const reason = screen.getByTestId('agent-signing-directory-reason').textContent ?? '';
            expect(reason).not.toContain('agentDetail.');
            if (outcome === 'HTTP_ERROR') expect(reason).toContain('404');
            said.add(reason);
            view.unmount();
        }
        expect(said.size).toBe(SIGNING_DIRECTORY_OUTCOMES.length - 1);
    });

    it('says the keys of a failing directory are the last valid read’s, and names the finding only for a spending agent', () => {
        directoryPayload = answered(directory({ outcome: 'MALFORMED', lastValidAt: '2026-12-10T06:19:00.000Z' }));
        const view = renderCard();
        expect(section()).toHaveTextContent('Key IDs at the last valid read');
        expect(screen.getByTestId('agent-signing-directory-reason')).not.toHaveTextContent('finding');
        view.unmount();

        directoryPayload = answered(directory({ outcome: 'MALFORMED' }), { holdsSpendingAuthority: true });
        renderCard();
        expect(screen.getByTestId('agent-signing-directory-reason')).toHaveTextContent('is raised as a finding');
    });

    it('shows a few of many keys and counts the rest', () => {
        directoryPayload = answered(directory({ keyIds: Array.from({ length: 12 }, (_, i) => `key-${i}`) }));
        renderCard();
        const list = screen.getByTestId('agent-signing-directory-keys');
        expect(list).toHaveTextContent('key-4');
        expect(list).not.toHaveTextContent('key-5');
        expect(list).toHaveTextContent('and 7 more');
    });

    it('says a read that failed, rather than "not recorded"', () => {
        directoryPayload = undefined;
        directoryError = new Error('down');
        renderCard();
        expect(section()).toHaveTextContent("Couldn't load the agent's signing key directory.");
        expect(screen.queryByTestId('agent-signing-directory-none')).not.toBeInTheDocument();
    });
});

describe('a write is offered only where the server takes it', () => {
    it.each([
        ['the page’s register gate refuses the viewer', false, true],
        ['the server says this viewer may not write', true, false],
    ])('offers nothing when %s', (_why, canManageRegistry, viewerMayWrite) => {
        directoryPayload = answered(directory(), { viewerMayWrite });
        renderCard(canManageRegistry);
        for (const id of writes) expect(screen.queryByTestId(id)).not.toBeInTheDocument();
    });
});

describe('the acts', () => {
    it('records the address the person typed, and reads the section again', async () => {
        directoryPayload = answered(null);
        const calls = mockFetch();
        renderCard();
        fireEvent.click(screen.getByTestId('agent-signing-directory-edit'));
        const form = await screen.findByTestId('agent-signing-directory-form');
        fireEvent.change(within(form).getByLabelText(/Site address/), { target: { value: ' https://agent.example ' } });
        fireEvent.click(screen.getByTestId('agent-signing-directory-save'));
        await waitFor(() => expect(screen.queryByTestId('agent-signing-directory-form')).not.toBeInTheDocument());
        expect(calls).toEqual([{ url: API, method: 'PUT', body: { directoryUrl: 'https://agent.example' } }]);
        expect(directoryMutate).toHaveBeenCalled();
    });

    it("keeps the form open over the server's refusal, and says it", async () => {
        mockFetch({ ok: false, error: 'Enter the https address of the site that publishes the keys.' });
        renderCard();
        fireEvent.click(screen.getByTestId('agent-signing-directory-edit'));
        fireEvent.click(await screen.findByTestId('agent-signing-directory-save'));
        expect(await screen.findByTestId('agent-signing-directory-form-error')).toHaveTextContent(
            'Enter the https address of the site that publishes the keys.',
        );
        expect(screen.getByTestId('agent-signing-directory-form')).toBeInTheDocument();
        expect(mockToast.success).not.toHaveBeenCalled();
    });

    it('checks now with a POST, and says a refusal on the page', async () => {
        const calls = mockFetch({ ok: false, error: 'Too many requests' });
        renderCard();
        fireEvent.click(screen.getByTestId('agent-signing-directory-check'));
        expect(await screen.findByTestId('agent-signing-directory-error')).toHaveTextContent('Too many requests');
        expect(calls).toEqual([{ url: API, method: 'POST', body: undefined }]);
    });

    describe('removing', () => {
        beforeEach(() => jest.useFakeTimers());
        afterEach(() => jest.useRealTimers());

        it('deletes only after the undo window, and offers nothing else while it waits', async () => {
            const calls = mockFetch();
            renderCard();
            fireEvent.click(screen.getByTestId('agent-signing-directory-remove'));
            expect(screen.getByTestId('agent-signing-directory-state')).toHaveTextContent('Not recorded');
            // A directory recorded now would be the one the delayed DELETE clears.
            for (const id of writes) expect(screen.queryByTestId(id)).not.toBeInTheDocument();
            expect(calls).toHaveLength(0);

            await act(async () => {
                await jest.advanceTimersByTimeAsync(5_000);
            });
            expect(calls).toEqual([{ url: API, method: 'DELETE', body: undefined }]);
            expect(directoryMutate).toHaveBeenCalled();
            expect(screen.getByTestId('agent-signing-directory-edit')).toBeInTheDocument();
        });

        it('undo sends nothing and brings the directory back', async () => {
            const calls = mockFetch();
            renderCard();
            fireEvent.click(screen.getByTestId('agent-signing-directory-remove'));
            const undo = render(mockCustomToasts[0](1));
            fireEvent.click(undo.getByRole('button', { name: 'Undo' }));
            await act(async () => {
                await jest.advanceTimersByTimeAsync(10_000);
            });
            expect(calls).toHaveLength(0);
            expect(screen.getByTestId('agent-signing-directory-state')).toHaveTextContent('Valid');
        });

        it('a refused removal brings the directory back and says why', async () => {
            mockFetch({ ok: false, error: 'A retired agent signs nothing.' });
            renderCard();
            fireEvent.click(screen.getByTestId('agent-signing-directory-remove'));
            await act(async () => {
                await jest.advanceTimersByTimeAsync(5_000);
            });
            expect(mockToast.error.mock.calls.map(([message]) => message)).toEqual(['A retired agent signs nothing.']);
            expect(screen.getByTestId('agent-signing-directory-state')).toHaveTextContent('Valid');
        });
    });
});
