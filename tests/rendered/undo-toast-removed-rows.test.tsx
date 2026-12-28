/** @jest-environment jsdom */

/**
 * A row taken off behind the undo toast stays off for as long as the toast says
 * so, and the removal survives the page (#6731).
 *
 * A caller used to write the shorter list into the cache. The next read of it, a
 * focus or a neighbour's `mutate`, brought the row back while the toast still
 * said that it was gone; Undo put the older answer back over a newer one; and a
 * reload within the window dropped the removal without a word.
 */
import * as React from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import { SWRConfig, useSWRConfig } from 'swr';

const toasts: Array<{ onUndo: (id: string) => void; pendingId: string }> = [];
const dismissed: unknown[] = [];
jest.mock('sonner', () => ({
    toast: {
        custom: (factory: (id: number) => React.ReactElement<{ onUndo: (id: string) => void; pendingId: string }>) => toasts.push(factory(toasts.length + 1).props),
        dismiss: (id: unknown) => dismissed.push(id),
    },
}));

import { __resetPendingUndoToastsForTest, cancelPendingUndoToast, useToastWithUndo } from '@/components/ui/hooks/use-toast-with-undo';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { TenantProvider } from '@/lib/tenant-context-provider';

interface Items {
    rows: string[];
}

const LIST = '/api/t/acme/items';
let onServer: string[];
let sent: Array<{ method: string; url: string; keepalive: boolean }>;
let refuse: boolean;
let readAgain: () => Promise<unknown>;
let failed: jest.Mock;
/** Every list the screen showed, so that a row that flashes back is seen. */
let shown: string[][];

function List() {
    const { data } = useTenantSWR<Items>('/items');
    const { mutate } = useSWRConfig();
    const triggerUndoToast = useToastWithUndo();
    React.useEffect(() => {
        readAgain = () => mutate(LIST);
        if (data) shown.push(data.rows);
    });
    const remove = (name: string) =>
        triggerUndoToast({
            message: `${name} removed`,
            undoMessage: 'Undo',
            removedFrom: [{ key: LIST, without: (a: Items) => ({ ...a, rows: a.rows.filter((r) => r !== name) }) }],
            action: async () => {
                const res = await fetch(`${LIST}/${name}`, { method: 'DELETE' });
                if (!res.ok) throw new Error('refused');
            },
            onError: failed,
        });
    return (
        <ul>
            {data?.rows.map((r) => (
                <li key={r}>
                    <button onClick={() => remove(r)}>{r}</button>
                </li>
            ))}
        </ul>
    );
}

const rows = () => screen.queryAllByRole('button').map((b) => b.textContent);
const press = (name: string) => act(async () => screen.getByRole('button', { name }).click());
const undo = (n = 0) => act(async () => toasts[n].onUndo(toasts[n].pendingId));
const pass = (ms: number) => act(async () => jest.advanceTimersByTimeAsync(ms));

beforeEach(async () => {
    jest.useFakeTimers();
    toasts.length = 0;
    dismissed.length = 0;
    onServer = ['one', 'two', 'three'];
    sent = [];
    shown = [];
    refuse = false;
    failed = jest.fn();
    global.fetch = jest.fn(async (url: string, init: RequestInit = {}) => {
        const method = init.method ?? 'GET';
        sent.push({ method, url, keepalive: init.keepalive === true });
        if (method === 'DELETE' && !refuse) onServer = onServer.filter((r) => !url.endsWith(`/${r}`));
        const body = { rows: [...onServer] };
        return { ok: method === 'GET' || !refuse, status: 200, json: async () => body, headers: new Headers() };
    }) as unknown as typeof fetch;
    render(
        <SWRConfig value={{ provider: () => new Map() }}>
            <TenantProvider
                value={{
                    userId: 'u', tenantId: 't', tenantSlug: 'acme', tenantName: 'Acme', role: 'ADMIN',
                    permissions: { canRead: true, canWrite: true, canAdmin: true, canAudit: true, canExport: true },
                    appPermissions: {} as never, modules: { processCanvas: false },
                }}
            >
                <List />
            </TenantProvider>
        </SWRConfig>,
    );
    await pass(0);
    expect(rows()).toEqual(['one', 'two', 'three']);
});

afterEach(() => {
    act(() => __resetPendingUndoToastsForTest());
    jest.useRealTimers();
});

const removals = () => sent.filter((s) => s.method === 'DELETE');

describe('a row behind the undo toast', () => {
    it('stays off while the list is read again, and what is new comes in', async () => {
        await press('two');
        expect(rows()).toEqual(['one', 'three']);
        onServer = ['one', 'two', 'three', 'four'];
        await act(async () => readAgain());
        expect(rows()).toEqual(['one', 'three', 'four']);
        expect(removals()).toEqual([]);
    });

    it('comes back with Undo, among what has been read since', async () => {
        await press('two');
        onServer = ['zero', 'one', 'two', 'four'];
        await act(async () => readAgain());
        await undo();
        expect(rows()).toEqual(['zero', 'one', 'two', 'four']);
        await pass(6000);
        expect(removals()).toEqual([]);
    });

    it('is taken out for good when the window closes, and never shown in between', async () => {
        await press('two');
        shown = [];
        await pass(5000);
        expect(removals()).toEqual([{ method: 'DELETE', url: `${LIST}/two`, keepalive: false }]);
        expect(rows()).toEqual(['one', 'three']);
        expect(shown.flat()).not.toContain('two');
        expect(sent.at(-1)).toMatchObject({ method: 'GET', url: LIST });
    });

    it('comes back when the server refuses', async () => {
        refuse = true;
        await press('two');
        await pass(5000);
        expect(failed).toHaveBeenCalledTimes(1);
        expect(rows()).toEqual(['one', 'two', 'three']);
    });

    it('comes back when its removal is called off by the page', async () => {
        await press('two');
        await act(async () => void cancelPendingUndoToast(toasts[0].pendingId));
        expect(rows()).toEqual(['one', 'two', 'three']);
    });

    it('is one of several, each with its own window', async () => {
        await press('one');
        await pass(2000);
        await press('two');
        await undo(0);
        expect(rows()).toEqual(['one', 'three']);
        await pass(5000);
        expect(onServer).toEqual(['one', 'three']);
    });
});

describe('a page that is left while a removal waits', () => {
    const leave = () => act(async () => void window.dispatchEvent(new Event('pagehide')));

    it('sends it at once, in a request that outlives the page, and only once', async () => {
        const send = window.fetch;
        await press('two');
        await press('three');
        await undo(1);
        await leave();
        expect(removals()).toEqual([{ method: 'DELETE', url: `${LIST}/two`, keepalive: true }]);
        expect(window.fetch).toBe(send);
        await pass(6000);
        await leave();
        expect(removals()).toHaveLength(1);
    });

    it('shows the list as it then is, when the browser brings the page back', async () => {
        await press('two');
        await leave();
        await waitFor(() => expect(dismissed).toHaveLength(1));
        expect(rows()).toEqual(['one', 'three']);
        expect(sent.at(-1)).toMatchObject({ method: 'GET', keepalive: false });
    });
});
