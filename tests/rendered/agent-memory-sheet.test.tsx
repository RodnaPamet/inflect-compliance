/**
 * The Memory page's sheet (agent memory, Step 9; D-MEM-4): one agent's
 * memories, read and deleted, never edited.
 *
 *   1. The text renders as TEXT: an agent wrote it, so markup in it is shown,
 *      never interpreted.
 *   2. Delete goes through the Epic 67 undo toast: the row leaves at once, and
 *      the DELETE is the toast's action, aimed at that memory.
 *   3. "Delete all" stays disabled until the agent's exact name is typed.
 *   4. Without `agent_memory.manage` there is no delete control at all.
 *   5. What it cannot do is said: a refused delete, a failed read, a list cut
 *      short, an agent that holds the most memories it can.
 *
 * What survives the sheet closing is the page's: `agent-memory-client.test.tsx`.
 */
import * as React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

jest.setTimeout(60_000);

// The real English catalogue, plurals included. One stable translator per
// namespace, as next-intl gives: the sheet's read depends on it, and a new
// function each render would re-read forever.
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
jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn(), refresh: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/agents/memory',
    useSearchParams: () => new URLSearchParams(),
}));
// Stable, as the provider gives it: the sheet reads again when it changes.
const mockApiUrl = (path: string) => `/api/t/acme${path}`;
jest.mock('@/lib/tenant-context-provider', () => ({
    useTenantApiUrl: () => mockApiUrl,
}));
const undo = jest.fn();
const mockToast = { success: jest.fn(), error: jest.fn() };
jest.mock('@/components/ui/hooks', () => ({
    ...jest.requireActual('@/components/ui/hooks'),
    useToastWithUndo: () => undo,
    useToast: () => mockToast,
}));

import { AgentMemorySheet } from '@/app/t/[tenantSlug]/(app)/agents/memory/AgentMemorySheet';
import type { AgentMemoryWire } from '@/app/t/[tenantSlug]/(app)/agents/memory/memory-ui';

const AGENT = { agentId: 'ag-1', name: 'Evidence helper', status: 'ACTIVE', total: 2, live: 2, lastRememberedAt: null };

function memory(id: string, text: string, extra: Partial<AgentMemoryWire> = {}): AgentMemoryWire {
    return {
        id,
        text,
        category: 'FACT',
        profileVersion: 1,
        sourceRunId: 'run-1',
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
        ...extra,
    };
}

const fetchMock = jest.fn();
beforeEach(() => {
    undo.mockReset();
    mockToast.success.mockReset();
    mockToast.error.mockReset();
    fetchMock.mockReset();
    fetchMock.mockImplementation(async (_url: string, init?: RequestInit) => {
        if (init?.method === 'DELETE') return { ok: true, json: async () => ({ deleted: 1 }) };
        return {
            ok: true,
            json: async () => ({
                truncated: false,
                memories: [
                    memory('m-1', '<b>Evidence</b> goes to the GRC share.'),
                    memory('m-2', 'Mira prefers PDF.', { subjectUserId: 'u-mira', subjectName: 'Mira Member', subjectIsMember: true }),
                ],
            }),
        };
    });
    (global as unknown as { fetch: typeof fetch }).fetch = fetchMock as unknown as typeof fetch;
});

/** The page's half of the sheet's state, as `MemoryClient` keeps it. */
function Host({
    agent,
    canManage,
    onClose,
    onChanged,
    onAddFacts = null,
    readAgain = 0,
}: {
    agent: typeof AGENT;
    canManage: boolean;
    onClose: () => void;
    onChanged: () => void;
    onAddFacts?: (() => void) | null;
    readAgain?: number;
}) {
    const [hidden, setHidden] = React.useState<ReadonlySet<string>>(new Set());
    const [deleted, setDeleted] = React.useState<ReadonlySet<string>>(new Set());
    const [failure, setFailure] = React.useState<string | null>(null);
    return (
        <AgentMemorySheet
            tenantSlug="acme"
            agent={agent}
            canManage={canManage}
            hidden={hidden}
            onHide={(id) => setHidden((prev) => new Set(prev).add(id))}
            onUnhide={(id) => setHidden((prev) => new Set([...prev].filter((x) => x !== id)))}
            deleted={deleted}
            onDeleted={(id) => setDeleted((prev) => new Set(prev).add(id))}
            failure={failure}
            onFailure={(_agentId, message) => setFailure(message)}
            onClose={onClose}
            onChanged={onChanged}
            onAddFacts={onAddFacts}
            readAgain={readAgain}
        />
    );
}

function renderSheet(canManage: boolean, agent: Partial<typeof AGENT> = {}) {
    const onChanged = jest.fn();
    const onClose = jest.fn();
    render(<Host agent={{ ...AGENT, ...agent }} canManage={canManage} onClose={onClose} onChanged={onChanged} />);
    return { onChanged, onClose };
}

/** Run the undo toast's commit as the hook runs it when the window closes. */
async function commitDelete(call = 0) {
    const input = undo.mock.calls[call][0];
    await act(async () => {
        await input.action().catch((error: unknown) => input.onError(error));
    });
}

it('renders memory text as text, with the person it is about', async () => {
    renderSheet(true);
    expect(await screen.findByText('<b>Evidence</b> goes to the GRC share.')).toBeTruthy();
    expect(document.querySelector('[data-testid="agent-memory-m-1"] b')).toBeNull();
    expect(screen.getByText('Mira Member')).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledWith('/api/t/acme/admin/agents/ag-1/memories');
});

it('tells a member with no name apart from a person who has left', async () => {
    fetchMock.mockImplementation(async () => ({
        ok: true,
        json: async () => ({
            truncated: false,
            memories: [
                memory('m-3', 'Signs off exports.', { subjectUserId: 'u-unnamed', subjectIsMember: true }),
                memory('m-4', 'Owned vendor reviews.', { subjectUserId: 'u-left' }),
            ],
        }),
    }));
    renderSheet(true);
    const unnamed = await screen.findByTestId('agent-memory-m-3');
    expect(unnamed.textContent).toContain('a member with no name on their profile');
    expect(screen.getByTestId('agent-memory-m-4').textContent).toContain('a person no longer in this workspace');
});

it('says who added a memory in place of a run, and nothing about a person for one a run learned', async () => {
    const added = { sourceRunId: null, addedByUserId: 'u-ana' };
    fetchMock.mockImplementation(async () => ({
        ok: true,
        json: async () => ({
            truncated: false,
            memories: [
                memory('m-5', 'Reports go to the board.', { ...added, addedByName: 'Ana Admin', addedByIsMember: true }),
                memory('m-6', 'Audits start in March.', { ...added, addedByIsMember: true }),
                memory('m-7', 'Suppliers are reviewed quarterly.', added),
                memory('m-8', 'Learned in a run.'),
            ],
        }),
    }));
    renderSheet(true);
    const named = await screen.findByTestId('agent-memory-m-5');
    expect(named.textContent).toContain('Added by: Ana Admin');
    expect(named.querySelector('a')).toBeNull();
    expect(screen.getByTestId('agent-memory-m-6').textContent).toContain('Added by: a member with no name on their profile');
    expect(screen.getByTestId('agent-memory-m-7').textContent).toContain('Added by: a person no longer in this workspace');
    const learned = screen.getByTestId('agent-memory-m-8');
    expect(learned.textContent).not.toContain('Added by');
    expect(learned.querySelector('a')?.getAttribute('href')).toBe('/t/acme/agents/runs/run-1');
});

it('offers starting facts only when the page says this agent can be given some', async () => {
    renderSheet(true);
    await screen.findByTestId('agent-memory-m-1');
    expect(screen.queryByTestId('agent-memory-add-facts')).toBeNull();
    cleanup();
    const onAddFacts = jest.fn();
    render(<Host agent={AGENT} canManage onClose={jest.fn()} onChanged={jest.fn()} onAddFacts={onAddFacts} />);
    fireEvent.click(await screen.findByTestId('agent-memory-add-facts'));
    expect(onAddFacts).toHaveBeenCalledTimes(1);
});

it('deletes one memory through the undo toast, aimed at that memory', async () => {
    const { onChanged } = renderSheet(true);
    await screen.findByTestId('agent-memory-m-1');
    fireEvent.click(screen.getByTestId('agent-memory-delete-m-1'));

    expect(undo).toHaveBeenCalledTimes(1);
    // The row leaves at once; nothing is sent until the window closes.
    expect(screen.queryByTestId('agent-memory-m-1')).toBeNull();
    expect(screen.getByTestId('agent-memory-m-2')).toBeTruthy();
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === 'DELETE')).toHaveLength(0);

    // The toast's action, as the hook runs it when the window closes.
    await undo.mock.calls[0][0].action();
    expect(fetchMock).toHaveBeenCalledWith('/api/t/acme/admin/agents/ag-1/memories/m-1', { method: 'DELETE' });
    expect(onChanged).toHaveBeenCalled();
});

it('Undo shows the memory again', async () => {
    renderSheet(true);
    await screen.findByTestId('agent-memory-m-1');
    fireEvent.click(screen.getByTestId('agent-memory-delete-m-1'));
    act(() => undo.mock.calls[0][0].undoAction());
    expect(screen.getByTestId('agent-memory-m-1')).toBeTruthy();
});

it('Delete all stays disabled until the agent’s exact name is typed', async () => {
    renderSheet(true);
    await screen.findByTestId('agent-memory-m-1');
    fireEvent.click(screen.getByTestId('agent-memory-wipe-open'));
    const commit = await screen.findByTestId('agent-memory-wipe-commit');
    const input = screen.getByTestId('agent-memory-wipe-input');

    expect((commit as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(input, { target: { value: 'evidence helper' } });
    expect((commit as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(input, { target: { value: 'Evidence helper' } });
    expect((commit as HTMLButtonElement).disabled).toBe(false);

    fireEvent.click(commit);
    await waitFor(() =>
        expect(fetchMock).toHaveBeenCalledWith('/api/t/acme/admin/agents/ag-1/memories', { method: 'DELETE' }),
    );
});

it('offers no delete control without agent_memory.manage', async () => {
    renderSheet(false);
    await screen.findByTestId('agent-memory-m-1');
    expect(screen.queryByTestId('agent-memory-delete-m-1')).toBeNull();
    expect(screen.queryByTestId('agent-memory-wipe-open')).toBeNull();
});

it('names the memory each Delete button removes', async () => {
    renderSheet(true);
    const button = await screen.findByTestId('agent-memory-delete-m-2');
    const described = document.getElementById(button.getAttribute('aria-describedby') ?? '');
    expect(described?.textContent).toBe('Mira prefers PDF.');
});

it('a refused delete shows the memory again, the reason, and a toast naming the agent', async () => {
    const { onChanged } = renderSheet(true);
    await screen.findByTestId('agent-memory-m-1');
    fetchMock.mockImplementation(async () => ({
        ok: false,
        json: async () => ({ error: { code: 'FORBIDDEN', message: 'You were signed out.' } }),
    }));
    fireEvent.click(screen.getByTestId('agent-memory-delete-m-1'));
    expect(screen.queryByTestId('agent-memory-m-1')).toBeNull();
    await commitDelete();

    expect(screen.getByTestId('agent-memory-m-1')).toBeTruthy();
    expect(screen.getByTestId('agent-memory-delete-failed').textContent).toContain('You were signed out.');
    expect(mockToast.error).toHaveBeenCalledWith('A memory of Evidence helper was not deleted.', {
        description: 'You were signed out.',
    });
    expect(onChanged).not.toHaveBeenCalled();
});

it('a delete that never reached the server is worded, not shown as the browser’s error', async () => {
    renderSheet(true);
    await screen.findByTestId('agent-memory-m-1');
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));
    fireEvent.click(screen.getByTestId('agent-memory-delete-m-1'));
    await commitDelete();
    expect(screen.getByTestId('agent-memory-delete-failed').textContent).toContain('The memory could not be deleted.');
});

it('a memory somebody else already deleted stays off the list, with no failure', async () => {
    const { onChanged } = renderSheet(true);
    await screen.findByTestId('agent-memory-m-1');
    fetchMock.mockImplementation(async () => ({
        ok: false,
        json: async () => ({
            error: { code: 'NOT_FOUND', message: 'This agent has no such memory.', details: { reason: 'MEMORY_NOT_FOUND' } },
        }),
    }));
    fireEvent.click(screen.getByTestId('agent-memory-delete-m-1'));
    await commitDelete();
    expect(screen.queryByTestId('agent-memory-m-1')).toBeNull();
    expect(mockToast.error).not.toHaveBeenCalled();
    expect(onChanged).toHaveBeenCalled();
});

it('says why the memories could not be read', async () => {
    fetchMock.mockImplementation(async () => ({
        ok: false,
        json: async () => ({ error: { code: 'FORBIDDEN', message: 'Admin access required' } }),
    }));
    renderSheet(true);
    expect((await screen.findByTestId('agent-memory-error')).textContent).toContain('Admin access required');
    expect(screen.queryByTestId('agent-memory-list')).toBeNull();
});

it('says the list is cut short only when it is', async () => {
    fetchMock.mockImplementation(async () => ({
        ok: true,
        json: async () => ({ truncated: true, memories: [memory('m-1', 'A fact.')] }),
    }));
    renderSheet(true);
    expect((await screen.findByTestId('agent-memory-truncated')).textContent).toContain('The newest 500 are listed.');
});

it('a complete list carries no cut-short notice', async () => {
    renderSheet(true);
    await screen.findByTestId('agent-memory-m-1');
    expect(screen.queryByTestId('agent-memory-truncated')).toBeNull();
});

describe('replaced and expired memories', () => {
    /** Each read waits until the test answers it, so answers can arrive out of order. */
    function heldReads() {
        const reads: { url: string; answer: (memories: AgentMemoryWire[]) => Promise<void> }[] = [];
        fetchMock.mockImplementation(
            (url: string) =>
                new Promise((resolve) => {
                    reads.push({
                        url,
                        answer: async (memories) => {
                            await act(async () => {
                                resolve({ ok: true, json: async () => ({ truncated: false, memories }) });
                            });
                        },
                    });
                }),
        );
        return reads;
    }
    const LIVE = memory('m-live', 'Still used.');
    const OLD = memory('m-old', 'No longer used.', { state: 'SUPERSEDED', supersededAt: '2026-12-21T00:00:00.000Z' });

    it('the switch reads them with ?history=1', async () => {
        const reads = heldReads();
        renderSheet(true);
        await reads[0].answer([LIVE]);
        fireEvent.click(screen.getByRole('switch'));
        expect(reads[1].url).toBe('/api/t/acme/admin/agents/ag-1/memories?history=1');
        await reads[1].answer([LIVE, OLD]);
        expect(screen.getByTestId('agent-memory-m-old').textContent).toContain('Replaced');
    });

    it('an answer that arrives late never replaces the view asked for after it', async () => {
        const reads = heldReads();
        renderSheet(true);
        await reads[0].answer([LIVE]);
        fireEvent.click(screen.getByRole('switch'));
        fireEvent.click(screen.getByRole('switch'));
        expect(reads).toHaveLength(3);
        await reads[2].answer([LIVE]);
        await reads[1].answer([LIVE, OLD]);
        expect(screen.getByRole('switch').getAttribute('aria-checked')).toBe('false');
        expect(screen.getByTestId('agent-memory-m-live')).toBeTruthy();
        expect(screen.queryByTestId('agent-memory-m-old')).toBeNull();
    });

    it('an agent holding only those says how many, and Delete all is still offered', async () => {
        const reads = heldReads();
        renderSheet(true, { live: 0, total: 12 });
        await reads[0].answer([]);
        expect(screen.getByTestId('agent-memory-sheet').textContent).toContain('12 replaced or expired memories remain.');
        expect((screen.getByTestId('agent-memory-wipe-open') as HTMLButtonElement).disabled).toBe(false);
    });

    it('an agent holding none has nothing to delete', async () => {
        const reads = heldReads();
        renderSheet(true, { live: 0, total: 0 });
        await reads[0].answer([]);
        expect(screen.getByText('This agent holds no memory in use.')).toBeTruthy();
        expect((screen.getByTestId('agent-memory-wipe-open') as HTMLButtonElement).disabled).toBe(true);
    });
});

describe('Delete all', () => {
    async function wipe() {
        await screen.findByTestId('agent-memory-m-1');
        fireEvent.click(screen.getByTestId('agent-memory-wipe-open'));
        fireEvent.change(await screen.findByTestId('agent-memory-wipe-input'), { target: { value: 'Evidence helper' } });
        fireEvent.click(screen.getByTestId('agent-memory-wipe-commit'));
    }

    it('says how many were deleted, reads the counts again and closes the sheet', async () => {
        const { onChanged, onClose } = renderSheet(true);
        fetchMock.mockImplementation(async (_url: string, init?: RequestInit) => ({
            ok: true,
            json: async () =>
                init?.method === 'DELETE' ? { deleted: 12 } : { truncated: false, memories: [memory('m-1', 'A fact.')] },
        }));
        await wipe();
        await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
        expect(mockToast.success).toHaveBeenCalledWith('12 memories of Evidence helper were deleted.');
        expect(onChanged).toHaveBeenCalledTimes(1);
    });

    it('a refusal stays in the dialog and closes nothing', async () => {
        const { onClose } = renderSheet(true);
        await screen.findByTestId('agent-memory-m-1');
        fetchMock.mockImplementation(async () => ({
            ok: false,
            json: async () => ({ error: { code: 'FORBIDDEN', message: 'Not today.' } }),
        }));
        await wipe();
        expect((await screen.findByText('Not today.'))).toBeTruthy();
        expect(onClose).not.toHaveBeenCalled();
        expect(mockToast.success).not.toHaveBeenCalled();
    });
});

it('says when the agent holds the most memories it can, and not one below', async () => {
    renderSheet(true, { live: 500, total: 500 });
    expect((await screen.findByTestId('agent-memory-full')).textContent).toContain('adds nothing new');
    cleanup();
    renderSheet(true, { live: 499, total: 520 });
    await screen.findByTestId('agent-memory-m-1');
    expect(screen.queryByTestId('agent-memory-full')).toBeNull();
});

describe('Download', () => {
    const createObjectURL = jest.fn(() => 'blob:x');
    let click: jest.SpyInstance;
    let saved: string[];
    beforeEach(() => {
        saved = [];
        Object.assign(URL, { createObjectURL, revokeObjectURL: jest.fn() });
        click = jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
            saved.push(this.download);
        });
    });
    afterEach(() => click.mockRestore());

    const answerExport = (answer: unknown) => {
        const read = fetchMock.getMockImplementation()!;
        fetchMock.mockImplementation(async (url: string, init?: RequestInit) =>
            url.endsWith('/export') ? answer : read(url, init),
        );
    };
    const press = async () => {
        await screen.findByTestId('agent-memory-m-1');
        await act(async () => {
            fireEvent.click(screen.getByTestId('agent-memory-export'));
        });
    };

    it('a reader who may delete nothing downloads the memories under the agent’s name', async () => {
        answerExport({ ok: true, blob: async () => new Blob(['x']) });
        renderSheet(false, { name: 'Помощник: доказателства/1' });
        await press();
        expect(fetchMock).toHaveBeenCalledWith('/api/t/acme/admin/agents/ag-1/memories/export');
        expect(saved).toEqual([expect.stringMatching(/^Помощник доказателства 1 - \d{4}-\d{2}-\d{2}\.csv$/)]);
        expect(mockToast.error).not.toHaveBeenCalled();
        expect(screen.queryByTestId('agent-memory-wipe-open')).toBeNull();
    });

    it('says why the server refused, and saves nothing', async () => {
        answerExport({ ok: false, json: async () => ({ error: { code: 'CONFLICT', message: 'Nothing to download.' } }) });
        renderSheet(true);
        await press();
        expect(mockToast.error).toHaveBeenCalledWith('Nothing to download.');
        expect(saved).toEqual([]);
        expect((screen.getByTestId('agent-memory-export') as HTMLButtonElement).disabled).toBe(false);
    });

    const off = () => (screen.getByTestId('agent-memory-export') as HTMLButtonElement).disabled;

    it('is off for an agent with nothing in use', async () => {
        fetchMock.mockImplementation(async () => ({ ok: true, json: async () => ({ truncated: false, memories: [] }) }));
        renderSheet(true, { live: 0 });
        await screen.findByText('Nothing to show');
        expect(off()).toBe(true);
    });

    it('follows the memories on screen when the index has not counted them yet', async () => {
        renderSheet(true, { live: 0 });
        await screen.findByTestId('agent-memory-m-1');
        expect(off()).toBe(false);
    });

    it('waits for a delete that can still be undone, because the server still holds that memory', async () => {
        renderSheet(true);
        fireEvent.click(await screen.findByTestId('agent-memory-delete-m-1'));
        expect(off()).toBe(true);
        await commitDelete();
        expect(off()).toBe(false);

        fireEvent.click(screen.getByTestId('agent-memory-delete-m-2'));
        expect(off()).toBe(true);
        act(() => undo.mock.calls[1][0].undoAction());
        expect(off()).toBe(false);
    });
});
