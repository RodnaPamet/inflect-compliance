/**
 * The Memory page (agent memory, Step 9): the index, the sheet it opens from
 * `?agent=`, and what a delete did once the sheet is closed or opened again.
 *
 * The DELETE is sent when the Undo window closes, so the page, not the sheet,
 * holds which memories are gone and which delete failed. These tests run the
 * toast's commit by hand, after the sheet has moved.
 */
import * as React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';

jest.setTimeout(120_000);

jest.mock('next-intl', () => {
    const { createTranslator } = jest.requireActual('../../__mocks__/next-intl.js');
    const messages = jest.requireActual('../../messages/en.json');
    const cache = new Map<string, unknown>();
    return {
        useTranslations: (namespace: string) => {
            if (!cache.has(namespace)) cache.set(namespace, createTranslator({ locale: 'en', messages, namespace }));
            return cache.get(namespace);
        },
        useLocale: () => 'en',
    };
});

/** The URL's query, as the router and `useSearchParams` share it. */
let mockQuery = '';
const mockListeners = new Set<() => void>();
const mockGo = (url: string) => {
    mockQuery = url.split('?')[1] ?? '';
    mockListeners.forEach((l) => l());
};
const mockRouter = { push: mockGo, replace: mockGo, back: jest.fn(), refresh: jest.fn(), prefetch: jest.fn() };
jest.mock('next/navigation', () => {
    const { useMemo, useSyncExternalStore } = jest.requireActual('react');
    const subscribe = (l: () => void) => {
        mockListeners.add(l);
        return () => mockListeners.delete(l);
    };
    return {
        useParams: () => ({ tenantSlug: 'acme' }),
        useRouter: () => mockRouter,
        usePathname: () => '/t/acme/agents/memory',
        useSearchParams: () => {
            const query = useSyncExternalStore(subscribe, () => mockQuery);
            return useMemo(() => new URLSearchParams(query), [query]);
        },
    };
});
const mockApiUrl = (path: string) => `/api/t/acme${path}`;
jest.mock('@/lib/tenant-context-provider', () => ({
    ...jest.requireActual('@/lib/tenant-context-provider'),
    useTenantApiUrl: () => mockApiUrl,
}));
const undo = jest.fn();
const mockToast = { success: jest.fn(), error: jest.fn() };
jest.mock('@/components/ui/hooks', () => ({
    ...jest.requireActual('@/components/ui/hooks'),
    useToastWithUndo: () => undo,
    useToast: () => mockToast,
}));

import { TooltipProvider } from '@/components/ui/tooltip';
import { MemoryClient } from '@/app/t/[tenantSlug]/(app)/agents/memory/MemoryClient';
import type { StartingFactsPreview } from '@/lib/agentic/memory/starting-facts';
import type { AgentMemoryWire, AgentWithMemoriesWire } from '@/app/t/[tenantSlug]/(app)/agents/memory/memory-ui';

const agent = (agentId: string, name: string, total: number): AgentWithMemoriesWire => ({
    agentId,
    name,
    status: 'ACTIVE',
    total,
    live: total,
    lastRememberedAt: '2026-12-20T10:00:00.000Z',
});

const memory = (id: string): AgentMemoryWire => ({
    id,
    text: `Text of ${id}`,
    category: 'FACT',
    profileVersion: 1,
    sourceRunId: null,
    addedByUserId: null,
    addedByName: null,
    addedByIsMember: false,
    subjectUserId: null,
    subjectName: null,
    subjectIsMember: false,
    supersededAt: null,
    expiresAt: '2027-01-20T00:00:00.000Z',
    createdAt: '2026-12-20T10:00:00.000Z',
    state: 'LIVE',
});

/** The server's rows, per agent; a DELETE takes one out. */
let stored: Record<string, string[]>;
/** While set, every DELETE is refused with it. */
let refusal: string | null;
const fetchMock = jest.fn();

beforeEach(() => {
    mockQuery = '';
    stored = { 'ag-1': ['m-1', 'm-2'], 'ag-2': ['m-9'] };
    refusal = null;
    undo.mockReset();
    mockToast.success.mockReset();
    mockToast.error.mockReset();
    fetchMock.mockReset();
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
        const ok = (body: unknown) => ({ ok: true, json: async () => body });
        if (url.endsWith('/starting-facts/preview')) return ok(PREVIEW);
        if (url.endsWith('/starting-facts')) {
            stored['ag-1'] = [...stored['ag-1'], 'm-new'];
            return ok({ status: 'ADDED', added: 1, alreadyHeld: 0, expiresAt: PREVIEW.expiresAt });
        }
        if (url === '/api/t/acme/admin/agents/memories') {
            return ok({ agents: index(), truncated: false });
        }
        const [, agentId, memoryId] = /\/admin\/agents\/([^/]+)\/memories(?:\/(.+))?$/.exec(url) ?? [];
        if (init?.method === 'DELETE') {
            if (refusal) return { ok: false, json: async () => ({ error: { code: 'FORBIDDEN', message: refusal } }) };
            stored[agentId] = stored[agentId].filter((id) => id !== memoryId);
            return ok({ deleted: 1 });
        }
        return ok({ truncated: false, memories: stored[agentId].map(memory) });
    });
    (global as unknown as { fetch: typeof fetch }).fetch = fetchMock as unknown as typeof fetch;
});

const TARGETS = [
    { agentId: 'ag-1', name: 'Evidence helper', status: 'ACTIVE', profileVersion: 3, categories: ['FACT' as const], retentionDays: 90 },
];
const PREVIEW: StartingFactsPreview = {
    agentId: 'ag-1',
    profileVersion: 3,
    category: 'FACT',
    retentionDays: 90,
    expiresAt: '2027-03-24T00:00:00.000Z',
    facts: [{ outcome: 'ACCEPTED', text: 'Reports go to the board.', namesMember: false, memberName: null }],
    accepted: 1,
    free: 10,
    fits: true,
};

const NAMES: Record<string, string> = { 'ag-1': 'Evidence helper', 'ag-2': 'Risk helper' };
const index = () =>
    Object.entries(stored)
        .filter(([, ids]) => ids.length > 0)
        .map(([id, ids]) => agent(id, NAMES[id], ids.length));

function renderPage(over: Partial<React.ComponentProps<typeof MemoryClient>> = {}) {
    return render(
        <TooltipProvider delayDuration={0}>
            <MemoryClient
                tenantSlug="acme"
                initialAgents={index()}
                truncated={false}
                memoryEnabled
                canManage
                canReviewProposals
                canCompose
                canInvestigate
                {...over}
            />
        </TooltipProvider>,
    );
}

const go = (query: string) => act(async () => mockGo(`/t/acme/agents/memory${query}`));

/** Run a deletion's commit, as the hook runs it when the window closes. */
async function commitDelete(call: number) {
    const input = undo.mock.calls[call][0];
    await act(async () => {
        await input.action().catch((error: unknown) => input.onError(error));
    });
}

it('opens the agent the URL names', async () => {
    mockQuery = 'agent=ag-2';
    renderPage();
    expect(await screen.findByTestId('agent-memory-m-9')).toBeTruthy();
});

it('a delete refused after the sheet closed is said, and the memory is there again', async () => {
    mockQuery = 'agent=ag-1';
    renderPage();
    fireEvent.click(await screen.findByTestId('agent-memory-delete-m-1'));
    await go('');
    await waitFor(() => expect(screen.queryByTestId('agent-memory-sheet')).toBeNull());

    refusal = 'You were signed out.';
    await commitDelete(0);
    expect(mockToast.error).toHaveBeenCalledWith('A memory of Evidence helper was not deleted.', {
        description: 'You were signed out.',
    });

    // Another agent's sheet does not carry it; this one's does.
    await go('?agent=ag-2');
    await screen.findByTestId('agent-memory-m-9');
    expect(screen.queryByTestId('agent-memory-delete-failed')).toBeNull();
    await go('?agent=ag-1');
    expect(await screen.findByTestId('agent-memory-m-1')).toBeTruthy();
    expect(screen.getByTestId('agent-memory-delete-failed').textContent).toContain('You were signed out.');
});

it('an agent opened again inside the Undo window does not list the deleted memory, before or after the commit', async () => {
    mockQuery = 'agent=ag-1';
    renderPage();
    fireEvent.click(await screen.findByTestId('agent-memory-delete-m-1'));
    await go('');
    await go('?agent=ag-1');
    // The server still holds it: the read returns both.
    expect(await screen.findByTestId('agent-memory-m-2')).toBeTruthy();
    expect(screen.queryByTestId('agent-memory-m-1')).toBeNull();

    await commitDelete(0);
    expect(screen.getByTestId('agent-memory-m-2')).toBeTruthy();
    expect(screen.queryByTestId('agent-memory-m-1')).toBeNull();
});

it('Undo after reopening lists the memory again', async () => {
    mockQuery = 'agent=ag-1';
    renderPage();
    fireEvent.click(await screen.findByTestId('agent-memory-delete-m-1'));
    await go('');
    await go('?agent=ag-1');
    await screen.findByTestId('agent-memory-m-2');
    act(() => undo.mock.calls[0][0].undoAction());
    expect(screen.getByTestId('agent-memory-m-1')).toBeTruthy();
});

it('deleting an agent’s last memory leaves the sheet open, saying it holds none', async () => {
    mockQuery = 'agent=ag-2';
    renderPage();
    expect(screen.getByTestId('memory-agent-ag-2')).toBeTruthy();
    fireEvent.click(await screen.findByTestId('agent-memory-delete-m-9'));
    await commitDelete(0);

    // The index no longer lists it, and the sheet still shows its answer.
    await waitFor(() => expect(screen.queryByTestId('memory-agent-ag-2')).toBeNull());
    expect(screen.getByTestId('agent-memory-sheet').textContent).toContain('This agent holds no memory in use.');
    expect((screen.getByTestId('agent-memory-wipe-open') as HTMLButtonElement).disabled).toBe(true);
});

it('keeps the newest index when an older answer lands last', async () => {
    mockQuery = 'agent=ag-1';
    renderPage();
    fireEvent.click(await screen.findByTestId('agent-memory-delete-m-1'));
    fireEvent.click(screen.getByTestId('agent-memory-delete-m-2'));

    // Hold each index answer, with the rows as they were when it was read.
    const answers: (() => void)[] = [];
    const serve = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
        const res = await serve(url, init);
        if (url === '/api/t/acme/admin/agents/memories') await new Promise<void>((done) => answers.push(done));
        return res;
    });
    await act(async () => {
        void undo.mock.calls[0][0].action();
    });
    await waitFor(() => expect(answers).toHaveLength(1));
    await act(async () => {
        void undo.mock.calls[1][0].action();
    });
    await waitFor(() => expect(answers).toHaveLength(2));

    await act(async () => answers[1]());
    await waitFor(() => expect(screen.queryByTestId('memory-agent-ag-1')).toBeNull());
    await act(async () => answers[0]());
    expect(screen.queryByTestId('memory-agent-ag-1')).toBeNull();
    expect(screen.getByTestId('memory-agent-ag-2')).toBeTruthy();
});

it('Delete all closes the sheet and leaves the URL naming no agent', async () => {
    mockQuery = 'agent=ag-2';
    renderPage();
    await screen.findByTestId('agent-memory-m-9');
    fetchMock.mockImplementationOnce(async () => {
        stored['ag-2'] = [];
        return { ok: true, json: async () => ({ deleted: 1 }) };
    });
    fireEvent.click(screen.getByTestId('agent-memory-wipe-open'));
    fireEvent.change(await screen.findByTestId('agent-memory-wipe-input'), { target: { value: 'Risk helper' } });
    fireEvent.click(screen.getByTestId('agent-memory-wipe-commit'));

    await waitFor(() => expect(mockQuery).toBe(''));
    expect(mockToast.success).toHaveBeenCalledWith('1 memory of Risk helper was deleted.');
    await waitFor(() => expect(screen.queryByTestId('memory-agent-ag-2')).toBeNull());
});

describe('starting facts', () => {
    const button = () => screen.queryByRole('button', { name: 'Starting facts' });

    it('are offered only to a viewer who may add them', () => {
        const { unmount } = renderPage();
        expect(button()).toBeNull();
        unmount();
        renderPage({ canAdd: true, startingFactsTargets: TARGETS });
        expect(button()).toBeTruthy();
    });

    it.each([
        ['memory is off', { memoryEnabled: false, startingFactsTargets: TARGETS }, 'An owner turns it on under Admin → AI features.'],
        ['no agent uses memory', { startingFactsTargets: [] }, 'set its memory on the Behaviour tab'],
    ])('while %s the button is there and the dialog says why nothing can be added', async (_why, props, says) => {
        renderPage({ canAdd: true, ...props });
        fireEvent.click(button()!);
        expect((await screen.findByTestId('starting-facts-unavailable')).textContent).toContain(says);
        expect(screen.queryByTestId('starting-facts-write')).toBeNull();
        expect(document.getElementById('starting-facts-preview')).toBeNull();
    });

    it('opened from an agent’s sheet start on that agent, and once added the sheet and the counts read again', async () => {
        mockQuery = 'agent=ag-1';
        renderPage({ canAdd: true, startingFactsTargets: TARGETS });
        fireEvent.click(await screen.findByTestId('agent-memory-add-facts'));
        expect(document.getElementById('starting-facts-agent')?.textContent).toContain('Evidence helper');
        fireEvent.change(document.getElementById('starting-facts-text')!, { target: { value: 'Reports go to the board.' } });
        fireEvent.click(document.getElementById('starting-facts-preview')!);
        await screen.findByTestId('starting-facts-review');
        fireEvent.click(document.getElementById('starting-facts-people')!);
        fireEvent.click(document.getElementById('starting-facts-add')!);

        expect(await screen.findByTestId('agent-memory-m-new')).toBeTruthy();
        expect(screen.queryByTestId('starting-facts-review')).toBeNull();
        expect(mockToast.success).toHaveBeenCalledWith('1 fact was added to Evidence helper.', undefined);
        expect(fetchMock.mock.calls.filter(([url]) => url === '/api/t/acme/admin/agents/memories')).toHaveLength(1);
    });

    it('are not offered on the sheet of an agent that cannot be given any', async () => {
        mockQuery = 'agent=ag-2';
        renderPage({ canAdd: true, startingFactsTargets: TARGETS });
        await screen.findByTestId('agent-memory-m-9');
        expect(screen.queryByTestId('agent-memory-add-facts')).toBeNull();
    });
});

it('says memory is off for the workspace only while it is', () => {
    const { unmount } = renderPage({ memoryEnabled: false });
    expect(screen.getByTestId('memory-workspace-off').textContent).toContain('Memory is turned off for this workspace');
    unmount();
    renderPage();
    expect(screen.queryByTestId('memory-workspace-off')).toBeNull();
});

it('the refusal names both conditions, and the Bulgarian acknowledgement reason names the AI features page as the page does', () => {
    const en = jest.requireActual('../../messages/en.json');
    const bg = jest.requireActual('../../messages/bg.json');
    // A custom role can hold the key on a membership the page still refuses.
    expect(en.agents.memory.forbiddenMessage).toMatch(/agent memory permission and an Owner, Admin or AI admin membership/);
    expect(bg.agents.memory.forbiddenMessage).toMatch(/разрешението за памет на агентите и роля на собственик, администратор или AI администратор/);

    const page = bg.admin.aiFeatures.heading;
    expect(bg.audits.nis2Evaluation.reason.EXTERNAL_AI_BUSINESS_DATA_UNACKNOWLEDGED).toContain(`(Администрация, ${page})`);
});
