/**
 * The PM module's cycle pages (Islestone module A6c2; Islestone's
 * `tests/rendered/cycles.test.tsx`, same licensor), rendered:
 *
 *   1. The burn-up lists every day it draws as a table, the accessible
 *      fallback, and says when it has nothing to draw or counted only the
 *      first items.
 *   2. The Cycles page shows each team's current cycle with its counts, then
 *      its upcoming and completed cycles, each linking to its page; only an
 *      upcoming cycle offers Delete, and only to a reader the server offers
 *      `manageCycles`.
 *   3. Deleting an upcoming cycle goes through the undo toast: the cycle
 *      leaves the page at once, nothing is sent until the window closes, and
 *      Undo puts it back.
 *   4. The schedule dialog saves the team's schedule as one PUT.
 */
import * as React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { SWRConfig } from 'swr';

interface CustomCall { id: number; factory: (id: number) => React.ReactElement }
const customCalls: CustomCall[] = [];
let nextSonnerId = 1;
jest.mock('sonner', () => ({
    Toaster: () => null,
    toast: Object.assign((msg: string) => msg, {
        custom: (factory: (id: number) => React.ReactElement) => {
            const id = nextSonnerId++;
            customCalls.push({ id, factory });
            return id;
        },
        dismiss: (id: string | number) => id,
        success: jest.fn(),
        error: jest.fn(),
        warning: jest.fn(),
        info: jest.fn(),
        message: jest.fn(),
        loading: jest.fn(),
    }),
}));

jest.mock('next-intl', () => {
    const en = jest.requireActual('../../messages/en.json') as Record<string, unknown>;
    const resolve = (ns: string, key: string): unknown =>
        `${ns}.${key}`.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), en);
    const cache = new Map<string, (key: string, params?: Record<string, unknown>) => string>();
    const make = (ns: string) => {
        const hit = cache.get(ns);
        if (hit) return hit;
        const t = (key: string, params?: Record<string, unknown>) => {
            let v = resolve(ns, key);
            if (typeof v !== 'string') return key;
            if (params) for (const [p, val] of Object.entries(params)) v = (v as string).replace(new RegExp('\\{' + p + '\\}', 'g'), String(val));
            return v as string;
        };
        cache.set(ns, t);
        return t;
    };
    return { useTranslations: (ns: string) => make(ns), useLocale: () => 'en' };
});

jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/pm/cycles',
    useSearchParams: () => new URLSearchParams(),
}));
jest.mock('@/lib/tenant-context-provider', () => ({
    ...jest.requireActual('@/lib/tenant-context-provider'),
    useTenantContext: () => ({ tenantSlug: 'acme', userId: 'u-ana' }),
    useTenantHref: () => (path: string) => `/t/acme${path}`,
    useTenantApiUrl: () => (path: string) => `/api/t/acme${path}`,
}));

const mockReads: Record<string, unknown> = {};
jest.mock('@/lib/api-client', () => ({
    ...jest.requireActual('@/lib/api-client'),
    apiGet: async (url: string) => {
        if (!(url in mockReads)) throw new Error(`unexpected read ${url}`);
        return mockReads[url];
    },
}));

import { BurnUpChart } from '@/components/pm/cycles/BurnUpChart';
import { CyclesView } from '@/components/pm/cycles/CyclesView';
import { __resetPendingUndoToastsForTest } from '@/components/ui/hooks/use-toast-with-undo';
import type { CycleData } from '@/lib/pm/work-items/types';

const TEAM = 't-core';
const counts = (scope: number, started: number, completed: number) => ({ scope, started, completed });
const CURRENT: CycleData = {
    id: 'cy-1',
    teamId: TEAM,
    number: 7,
    name: null,
    startsOn: '2026-12-14',
    endsOn: '2026-12-27',
    status: 'current',
    fromSchedule: true,
    completedAt: null,
    daysLeft: 8,
    counts: counts(4, 2, 1),
};
const NEXT: CycleData = { ...CURRENT, id: 'cy-2', number: 8, name: 'Launch', startsOn: '2026-12-28', endsOn: '2027-01-10', status: 'upcoming', daysLeft: 14, counts: counts(1, 0, 0) };
const DONE: CycleData = { ...CURRENT, id: 'cy-0', number: 6, startsOn: '2026-11-30', endsOn: '2026-12-13', status: 'completed', completedAt: '2026-12-14T00:10:00.000Z', daysLeft: 0, counts: counts(5, 5, 5) };
const TEAMS = [{ id: TEAM, name: 'Core' }];

const fetchMock = jest.fn();
beforeEach(() => {
    __resetPendingUndoToastsForTest();
    customCalls.length = 0;
    fetchMock.mockReset();
    global.fetch = fetchMock as unknown as typeof fetch;
    for (const k of Object.keys(mockReads)) delete mockReads[k];
});

const withSWR = (ui: React.ReactElement) => render(<SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>{ui}</SWRConfig>);

describe('the PM burn-up', () => {
    it('lists every day it draws as a table', () => {
        const points = [
            { date: '2026-12-14', scope: 3, started: 0, completed: 0 },
            { date: '2026-12-15', scope: 4, started: 2, completed: 1 },
        ];
        render(<BurnUpChart points={points} />);
        const table = screen.getByRole('table', { name: /at the end of each day/ });
        const rows = within(table).getAllByRole('row').slice(1);
        expect(rows.map((r) => Array.from(r.querySelectorAll('th, td')).map((c) => c.textContent))).toEqual([
            ['2026-12-14', '3', '0', '0'],
            ['2026-12-15', '4', '2', '1'],
        ]);
        fireEvent.click(screen.getByRole('button', { name: 'Show as table' }));
        expect(screen.getByRole('button', { name: 'Show as chart' })).toHaveAttribute('aria-expanded', 'true');
    });

    it('says when it has nothing to draw and when it counted only the first items', () => {
        const { rerender } = render(<BurnUpChart points={[]} />);
        expect(screen.getByText("The burn-up starts on the cycle's first day.")).toBeInTheDocument();
        rerender(<BurnUpChart points={[{ date: '2026-12-14', scope: 1, started: 0, completed: 0 }]} truncated />);
        expect(screen.getByText(/counts the first 5,000/)).toBeInTheDocument();
    });
});

describe('the PM Cycles page', () => {
    it("shows each team's current cycle with its counts, and its upcoming and completed cycles", () => {
        mockReads['/api/t/acme/pm/cycles'] = [NEXT, CURRENT, DONE];
        withSWR(<CyclesView title="Cycles" teams={TEAMS} initialCycles={[NEXT, CURRENT, DONE]} affordances={{ manageCycles: true, planItems: true }} />);
        const section = screen.getByRole('region', { name: 'Core' });
        const current = within(section).getByTestId('pm-current-cycle-cy-1');
        expect(within(current).getByRole('link', { name: 'Cycle 7' })).toHaveAttribute('href', '/t/acme/pm/cycles/cy-1');
        expect(within(current).getByText(/Days left: 8/)).toBeInTheDocument();
        expect(within(current).getByRole('progressbar', { name: '25% of the scope is done' })).toBeInTheDocument();
        expect(within(section).getByRole('link', { name: 'Launch' })).toBeInTheDocument();
        expect(within(section).getByRole('link', { name: 'Cycle 6' })).toBeInTheDocument();
        // Only an upcoming cycle may be deleted.
        expect(within(section).getAllByRole('button', { name: /^Delete / })).toHaveLength(1);
    });

    it('offers no schedule, no new cycle and no delete to a reader the server does not offer them', () => {
        mockReads['/api/t/acme/pm/cycles'] = [NEXT, CURRENT];
        withSWR(<CyclesView title="Cycles" teams={TEAMS} initialCycles={[NEXT, CURRENT]} affordances={{ manageCycles: false, planItems: false }} />);
        expect(screen.queryByRole('button', { name: /Cycle schedule/ })).toBeNull();
        expect(screen.queryByRole('button', { name: /New cycle/ })).toBeNull();
        expect(screen.queryByRole('button', { name: /^Delete / })).toBeNull();
    });

    it('deletes an upcoming cycle through the undo toast: it leaves at once, nothing is sent, and Undo puts it back', async () => {
        mockReads['/api/t/acme/pm/cycles'] = [NEXT, CURRENT];
        withSWR(<CyclesView title="Cycles" teams={TEAMS} initialCycles={[NEXT, CURRENT]} affordances={{ manageCycles: true, planItems: true }} />);
        await screen.findByRole('link', { name: 'Launch' });
        fireEvent.click(screen.getByRole('button', { name: 'Delete cycle: Launch' }));
        await waitFor(() => expect(screen.queryByRole('link', { name: 'Launch' })).toBeNull());
        expect(fetchMock).not.toHaveBeenCalled();
        const last = customCalls[customCalls.length - 1]!;
        const host = document.createElement('div');
        document.body.appendChild(host);
        const undoView = render(last.factory(last.id), { container: host });
        await act(async () => {
            fireEvent.click(undoView.getByRole('button', { name: /undo/i }));
        });
        await waitFor(() => expect(screen.getByRole('link', { name: 'Launch' })).toBeInTheDocument());
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it("saves the team's cycle schedule as one PUT", async () => {
        const schedule = { teamId: TEAM, saved: false, enabled: false, lengthWeeks: 2, firstStartsOn: '2026-12-14', upcomingCount: 2, rollover: 'NEXT_CYCLE' };
        mockReads['/api/t/acme/pm/cycles'] = [CURRENT];
        mockReads[`/api/t/acme/pm/teams/${TEAM}/cycle-schedule`] = schedule;
        fetchMock.mockResolvedValue({ ok: true, status: 200, text: async () => JSON.stringify({ ...schedule, enabled: true, rollover: 'NO_CYCLE', saved: true, created: 2, replaced: 0 }) });
        withSWR(<CyclesView title="Cycles" teams={TEAMS} initialCycles={[CURRENT]} affordances={{ manageCycles: true, planItems: true }} />);
        fireEvent.click(screen.getByRole('button', { name: 'Cycle schedule for Core' }));
        const dialog = await screen.findByRole('dialog');
        fireEvent.click(await within(dialog).findByRole('combobox', { name: /Move them to the next cycle/ }));
        fireEvent.click(await screen.findByRole('option', { name: 'Take them out of cycles' }));
        fireEvent.click(within(dialog).getByRole('button', { name: 'Save schedule' }));
        await waitFor(() => expect(fetchMock).toHaveBeenCalled());
        const [url, init] = fetchMock.mock.calls[0]! as [string, RequestInit];
        expect(url).toBe(`/api/t/acme/pm/teams/${TEAM}/cycle-schedule`);
        expect(init.method).toBe('PUT');
        expect(JSON.parse(init.body as string)).toEqual({ enabled: true, lengthWeeks: 2, firstStartsOn: '2026-12-14', upcomingCount: 2, rollover: 'NO_CYCLE' });
    });
});
