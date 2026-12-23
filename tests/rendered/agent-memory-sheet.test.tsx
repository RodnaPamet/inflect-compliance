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
 */
import * as React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';

jest.setTimeout(60_000);

jest.mock('next-intl', () => {
    const en = require('../../messages/en.json') as Record<string, unknown>;
    // One stable translator per namespace, as next-intl gives: the sheet's read
    // depends on it, and a new function each render would re-read forever.
    const cache = new Map<string, (key: string, vars?: Record<string, unknown>) => string>();
    const make = (ns: string) => {
        const hit = cache.get(ns);
        if (hit) return hit;
        const t = (key: string, vars?: Record<string, unknown>) => {
            const path = `${ns}.${key}`.split('.');
            const v = path.reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), en);
            const s = typeof v === 'string' ? v : key;
            return s.replace(/\{(\w+)\}/g, (_m, k: string) => (vars && k in vars ? String(vars[k]) : `{${k}}`));
        };
        cache.set(ns, t);
        return t;
    };
    return { useTranslations: (ns: string) => make(ns), useLocale: () => 'en' };
});
jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn(), refresh: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/agents/memory',
    useSearchParams: () => new URLSearchParams(),
}));
jest.mock('@/lib/tenant-context-provider', () => ({
    useTenantApiUrl: () => (path: string) => `/api/t/acme${path}`,
}));
const undo = jest.fn();
jest.mock('@/components/ui/hooks', () => ({
    ...jest.requireActual('@/components/ui/hooks'),
    useToastWithUndo: () => undo,
}));

import { AgentMemorySheet } from '@/app/t/[tenantSlug]/(app)/agents/memory/AgentMemorySheet';
import type { AgentMemoryWire } from '@/app/t/[tenantSlug]/(app)/agents/memory/memory-ui';

const AGENT = { agentId: 'ag-1', name: 'Evidence helper', status: 'ACTIVE', total: 2, live: 2, lastRememberedAt: null };

function memory(id: string, text: string, extra: Partial<AgentMemoryWire> = {}): AgentMemoryWire {
    return {
        id,
        text,
        category: 'FACT',
        guardVerdict: 'CLEAN',
        profileVersion: 1,
        sourceRunId: 'run-1',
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

function renderSheet(canManage: boolean) {
    const onChanged = jest.fn();
    render(
        <AgentMemorySheet tenantSlug="acme" agent={AGENT} canManage={canManage} onClose={jest.fn()} onChanged={onChanged} />,
    );
    return { onChanged };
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
