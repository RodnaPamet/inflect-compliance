/**
 * The PM module's live-updates provider, `useChangeNotices`, `useLiveResync`,
 * `useLiveRevalidate` and the "Updates paused" chip (Islestone module A28a;
 * Islestone's `live-updates.test.tsx`, sub-phases 4.3a and 4.3b, same licensor;
 * its owner decisions 424, 431 and 432). The stream client is replaced through
 * the provider's loader seam, so the test drives what the stream reports.
 */
import { act, cleanup, render, screen } from '@testing-library/react';
import { axe } from 'jest-axe';
import * as React from 'react';
import useSWR, { SWRConfig } from 'swr';

import { openChangeNoticeStream, type ChangeNoticeStreamOptions } from '@/components/pm/live/change-notice-stream';
import {
    LiveUpdatesProvider,
    PAUSED_AFTER_MS,
    useChangeNotices,
    useLiveResync,
    useLiveRevalidate,
    useLiveUpdatesStatus,
    type OpenStream,
} from '@/components/pm/live/live-updates';
import { UpdatesPausedChip } from '@/components/pm/live/UpdatesPausedChip';
import type { ChangeNotice } from '@/lib/pm/live/notice-schema';

const mockRefresh = jest.fn();
jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ refresh: mockRefresh }),
}));
jest.mock('@/lib/tenant-context-provider', () => ({
    useTenantApiUrl: () => (path: string) => `/api/t/acme${path}`,
}));
jest.mock('next-intl', () => {
    const copy = (jest.requireActual('../../messages/en.json') as { modules: { pm: { liveUpdates: Record<string, string> } } }).modules.pm.liveUpdates;
    return { useTranslations: () => (key: string) => copy[key] ?? key };
});

let stream: ChangeNoticeStreamOptions | null = null;
let opened = 0;
let closed = 0;
const open = ((opts: ChangeNoticeStreamOptions) => {
    stream = opts;
    opened += 1;
    return { close: () => { closed += 1; }, dropped: () => 0 };
}) as OpenStream;
const load = async () => open;

beforeEach(() => {
    jest.useFakeTimers();
    mockRefresh.mockClear();
    stream = null;
    opened = 0;
    closed = 0;
    (globalThis as unknown as { EventSource?: unknown }).EventSource = class {};
});

afterEach(() => {
    cleanup();
    delete (globalThis as unknown as { EventSource?: unknown }).EventSource;
    jest.runOnlyPendingTimers();
    jest.useRealTimers();
});

function Listener({ onNotice, onResync }: { onNotice: (n: ChangeNotice) => void; onResync?: () => void }) {
    useChangeNotices(['workItem', 'notification'], onNotice);
    useLiveResync(() => onResync?.());
    const { status } = useLiveUpdatesStatus();
    return <span data-testid="status">{status}</span>;
}

async function mount(children: React.ReactNode) {
    const view = render(
        <LiveUpdatesProvider load={load} random={() => 0.5}>
            {children}
        </LiveUpdatesProvider>,
    );
    await act(async () => {
        await Promise.resolve();
    });
    expect(stream).not.toBeNull();
    return view;
}

describe('LiveUpdatesProvider', () => {
    it('opens one stream for the workspace in the URL and closes it on unmount', async () => {
        await mount(<span />);
        expect(opened).toBe(1);
        expect(stream!.url).toBe('/api/t/acme/pm/change-notices');
        cleanup();
        expect(closed).toBe(1);
    });

    it('opens nothing in a browser without EventSource', async () => {
        delete (globalThis as unknown as { EventSource?: unknown }).EventSource;
        render(
            <LiveUpdatesProvider load={load}>
                <span />
            </LiveUpdatesProvider>,
        );
        await act(async () => {
            await Promise.resolve();
        });
        expect(opened).toBe(0);
    });

    it('hands each notice to the listeners of its kind only, until they unmount', async () => {
        const heard = jest.fn();
        const view = await mount(<Listener onNotice={heard} />);
        act(() => {
            stream!.onNotice({ kind: 'notification', userId: 'u1' });
            stream!.onNotice({ kind: 'pageTree' });
        });
        expect(heard).toHaveBeenCalledTimes(1);
        expect(heard).toHaveBeenCalledWith({ kind: 'notification', userId: 'u1' });

        view.rerender(
            <LiveUpdatesProvider load={load} random={() => 0.5}>
                <span />
            </LiveUpdatesProvider>,
        );
        act(() => stream!.onNotice({ kind: 'notification', userId: 'u1' }));
        expect(heard).toHaveBeenCalledTimes(1);
    });

    it('reports the stream\'s status', async () => {
        await mount(<Listener onNotice={() => undefined} />);
        act(() => stream!.onStatus('live'));
        expect(screen.getByTestId('status')).toHaveTextContent('live');
    });

    it('calls resync listeners after a jitter of up to 3 seconds', async () => {
        const resync = jest.fn();
        await mount(<Listener onNotice={() => undefined} onResync={resync} />);
        act(() => stream!.onResync('reconnect'));
        expect(resync).not.toHaveBeenCalled();
        act(() => {
            jest.advanceTimersByTime(1_500);
        });
        expect(resync).toHaveBeenCalledTimes(1);
    });

    it('hooks outside the provider are inert and report `off`', () => {
        render(<Listener onNotice={() => undefined} />);
        expect(screen.getByTestId('status')).toHaveTextContent('off');
    });
});

describe('"Updates paused"', () => {
    it('shows only after 30 seconds down, and goes the moment the stream is back', async () => {
        await mount(<UpdatesPausedChip />);
        act(() => stream!.onStatus('down'));
        act(() => {
            jest.advanceTimersByTime(PAUSED_AFTER_MS - 1);
        });
        expect(screen.queryByRole('status')).toBeNull();
        act(() => {
            jest.advanceTimersByTime(1);
        });
        const chip = screen.getByRole('status', { name: /Updates paused/ });
        expect(chip).toHaveTextContent('Updates paused');
        expect(chip).toHaveAccessibleName('Updates paused. Changes from others appear when the connection returns');

        act(() => stream!.onStatus('live'));
        expect(screen.queryByRole('status')).toBeNull();
    });

    it('never shows for a hidden tab whose stream was closed on purpose', async () => {
        await mount(<UpdatesPausedChip />);
        act(() => stream!.onStatus('idle'));
        act(() => {
            jest.advanceTimersByTime(PAUSED_AFTER_MS * 3);
        });
        expect(screen.queryByRole('status')).toBeNull();
    });

    it('a short outage never shows it', async () => {
        await mount(<UpdatesPausedChip />);
        act(() => stream!.onStatus('down'));
        act(() => {
            jest.advanceTimersByTime(PAUSED_AFTER_MS / 2);
        });
        act(() => stream!.onStatus('live'));
        act(() => {
            jest.advanceTimersByTime(PAUSED_AFTER_MS);
        });
        expect(screen.queryByRole('status')).toBeNull();
    });

    it('has no axe violations', async () => {
        const { container } = await mount(<UpdatesPausedChip />);
        act(() => stream!.onStatus('down'));
        act(() => {
            jest.advanceTimersByTime(PAUSED_AFTER_MS);
        });
        jest.useRealTimers();
        expect(await axe(container)).toHaveNoViolations();
        jest.useFakeTimers();
    });
});

describe('catch-up and access ', () => {
    function Read({ path, fetcher }: { path: string; fetcher: (url: string) => Promise<string> }) {
        const { data } = useSWR(path, fetcher);
        return <span data-testid={path}>{data ?? ''}</span>;
    }

    async function mountReads(children: React.ReactNode) {
        const view = render(
            <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, revalidateOnFocus: false }}>
                <LiveUpdatesProvider load={load} random={() => 0.5}>
                    {children}
                </LiveUpdatesProvider>
            </SWRConfig>,
        );
        await act(async () => {
            await Promise.resolve();
            await Promise.resolve();
        });
        return view;
    }

    it('a reconnect revalidates every mounted read of the module in this workspace once, after the jitter, and refreshes no page', async () => {
        const fetcher = jest.fn(async (url: string) => url);
        const other = jest.fn(async (url: string) => url);
        await mountReads(
            <>
                <Read path="/api/t/acme/pm/work-items/abc" fetcher={fetcher} />
                <Read path="/api/t/other/pm/work-items" fetcher={other} />
                <Read path="/api/t/acme/risks" fetcher={other} />
            </>,
        );
        expect(fetcher).toHaveBeenCalledTimes(1);
        act(() => stream!.onResync('reconnect'));
        await act(async () => {
            jest.advanceTimersByTime(1_499);
        });
        expect(fetcher).toHaveBeenCalledTimes(1);
        await act(async () => {
            jest.advanceTimersByTime(1);
        });
        expect(fetcher).toHaveBeenCalledTimes(2);
        expect(other).toHaveBeenCalledTimes(2);
        expect(mockRefresh).not.toHaveBeenCalled();
    });

    it('an access change refreshes the server page at once (a removed member reaches the refusal)', async () => {
        await mountReads(<span />);
        act(() => stream!.onResync('access'));
        expect(mockRefresh).toHaveBeenCalledTimes(1);
    });

    it('a member whose stream dropped before it said why reaches the refusal too: the refused reconnect refreshes the page once (#6909)', async () => {
        const sources: Array<{ url: string; readyState: number; onerror: (() => void) | null; heard: Map<string, (e: unknown) => void> }> = [];
        (globalThis as unknown as { EventSource?: unknown }).EventSource = class {
            readyState = 1;
            onerror: (() => void) | null = null;
            heard = new Map<string, (e: unknown) => void>();
            constructor(readonly url: string) {
                sources.push(this);
            }
            addEventListener(type: string, listener: (e: unknown) => void) {
                this.heard.set(type, listener);
            }
            close() {
                this.readyState = 2;
            }
        };
        const answers = [503, 403];
        const asked = jest.fn(async (_url: string, _init: RequestInit) => ({ status: answers.shift() ?? 200 }));
        const before = globalThis.fetch;
        globalThis.fetch = asked as unknown as typeof fetch;
        /** The browser gives up on the newest connection; the answer to the client's question arrives. */
        const giveUp = () =>
            act(async () => {
                const source = sources.at(-1)!;
                source.readyState = 2;
                source.onerror?.();
                for (let i = 0; i < 5; i++) await Promise.resolve();
            });
        try {
            render(
                <SWRConfig value={{ provider: () => new Map() }}>
                    <LiveUpdatesProvider load={async () => openChangeNoticeStream} random={() => 0.5}>
                        <span />
                    </LiveUpdatesProvider>
                </SWRConfig>,
            );
            await act(async () => {
                for (let i = 0; i < 5; i++) await Promise.resolve();
            });
            act(() => sources[0]!.heard.get('ready')!({}));
            // The server restarts: the reconnect meets a proxy with nobody behind it.
            await giveUp();
            expect(mockRefresh).not.toHaveBeenCalled();
            act(() => {
                jest.advanceTimersByTime(1_000);
            });
            expect(sources).toHaveLength(2);
            await giveUp();
            expect(mockRefresh).toHaveBeenCalledTimes(1);
            expect(asked.mock.calls.map(([url]) => url)).toEqual(['/api/t/acme/pm/change-notices', '/api/t/acme/pm/change-notices']);
            // An answer is known by its status, and its body let go.
            expect(asked.mock.calls.map(([, init]) => init.signal!.aborted)).toEqual([true, true]);
            await act(async () => {
                jest.advanceTimersByTime(3_600_000);
            });
            expect([sources.length, asked.mock.calls.length, mockRefresh.mock.calls.length]).toEqual([2, 2, 1]);
        } finally {
            globalThis.fetch = before;
        }
    });

    function Revalidating({ keys }: { keys: (n: ChangeNotice) => readonly string[] | null }) {
        useLiveRevalidate(['cycle'], keys);
        return null;
    }

    it('useLiveRevalidate re-reads the reads a notice names, once for a burst, after 500 ms', async () => {
        const list = jest.fn(async (url: string) => url);
        const one = jest.fn(async (url: string) => url);
        const exactOther = jest.fn(async (url: string) => url);
        await mountReads(
            <>
                <Read path="/api/t/acme/pm/cycles" fetcher={list} />
                <Read path="/api/t/acme/pm/cycles/c1" fetcher={one} />
                <Read path="/api/t/acme/pm/cycles-x" fetcher={exactOther} />
                <Revalidating keys={(n) => (n.kind === 'cycle' && n.id === 'c1' ? ['/pm/cycles$', '/pm/cycles/c1'] : null)} />
            </>,
        );
        act(() => {
            stream!.onNotice({ kind: 'cycle', op: 'upsert', id: 'c1' });
            stream!.onNotice({ kind: 'cycle', op: 'upsert', id: 'c1' });
            stream!.onNotice({ kind: 'cycle', op: 'upsert', id: 'c2' });
        });
        await act(async () => {
            jest.advanceTimersByTime(499);
        });
        expect(list).toHaveBeenCalledTimes(1);
        await act(async () => {
            jest.advanceTimersByTime(1);
        });
        expect(list).toHaveBeenCalledTimes(2);
        expect(one).toHaveBeenCalledTimes(2);
        // `$` names that read alone, never another that starts with it.
        expect(exactOther).toHaveBeenCalledTimes(1);
    });
});
