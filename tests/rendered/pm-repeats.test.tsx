/**
 * The PM detail's Repeat control (Islestone module A7d2; Islestone's
 * `tests/rendered/repeats.test.tsx`, same licensor), rendered:
 *
 *   1. An item with no repeat offers "Set repeat" only with a due date and
 *      only where the server's read says the viewer may set one.
 *   2. Setting one sends the rule the dialog states as one PUT.
 *   3. A repeat on hold says why and offers Resume, which sends the rule
 *      running again; a viewer the read does not let change it sees no button.
 *   4. A copy names its date and links to the item where the repeat was set.
 *   5. Every reason the database knows has its sentence, in both languages.
 */
import * as React from 'react';
import { RecurrenceHold } from '@prisma/client';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SWRConfig } from 'swr';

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
    usePathname: () => '/t/acme/pm/work-items/WEB-1',
    useSearchParams: () => new URLSearchParams(),
}));

jest.mock('@/lib/tenant-context-provider', () => ({
    ...jest.requireActual('@/lib/tenant-context-provider'),
    useTenantContext: () => ({ tenantSlug: 'acme' }),
    useTenantHref: () => (path: string) => `/t/acme${path}`,
    useTenantApiUrl: () => (path: string) => `/api/t/acme${path}`,
}));

const mockReads: Record<string, unknown> = {};
jest.mock('@/lib/hooks/use-tenant-swr', () => ({
    useTenantSWR: (path: string | null) => {
        if (path === '/pm/members') return { data: [{ id: 'u-ana', name: 'Ana Petrova', email: 'ana@example.test', image: null }], error: undefined, isLoading: false, mutate: jest.fn() };
        return { data: path ? mockReads[path] : undefined, error: undefined, isLoading: false, mutate: jest.fn(async () => undefined) };
    },
}));

jest.mock('@/components/ui/tooltip', () => ({
    __esModule: true,
    Tooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    TooltipProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    InfoTooltip: ({ content }: { content: string }) => <span>{content}</span>,
    DynamicTooltipWrapper: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

import { RepeatControl } from '@/components/pm/work-items/detail/RepeatControl';
import type { RecurrenceData, WorkItemSeriesData } from '@/lib/pm/work-items/types';

import bg from '../../messages/bg.json';
import en from '../../messages/en.json';

const PATH = '/pm/work-items/w-1/recurrence';
const RULE: RecurrenceData = {
    id: 'r-1',
    frequency: 'WEEKLY',
    interval: 2,
    weekdays: [1, 5],
    firstOn: '2026-12-21',
    endsOn: null,
    maxOccurrences: 5,
    leadDays: 3,
    nextOccurrenceOn: '2027-01-01',
    occurrenceCount: 0,
    ownerUserId: 'u-ana',
    heldAt: null,
    heldReason: null,
};
const series = (over: Partial<WorkItemSeriesData>): WorkItemSeriesData => ({ rule: null, occurrenceOf: null, viewer: { set: true, stop: false }, ...over });

const fetchMock = jest.fn();
beforeEach(() => {
    fetchMock.mockReset();
    fetchMock.mockResolvedValue({ ok: true, status: 200, text: async () => JSON.stringify(RULE) });
    global.fetch = fetchMock as unknown as typeof fetch;
    for (const k of Object.keys(mockReads)) delete mockReads[k];
});

const renderControl = (hasDueDate = true) =>
    render(
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
            <RepeatControl itemId="w-1" hasDueDate={hasDueDate} />
        </SWRConfig>,
    );

describe('the Repeat control', () => {
    it('offers "Set repeat" only with a due date, and only to a viewer the server lets set one', () => {
        mockReads[PATH] = series({});
        const { unmount } = renderControl(false);
        expect(screen.getByText('Does not repeat')).toBeInTheDocument();
        expect(screen.getByText('Give it a due date to set a repeat.')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Set repeat' })).toBeNull();
        unmount();
        mockReads[PATH] = series({ viewer: { set: false, stop: false } });
        renderControl(true);
        expect(screen.queryByRole('button', { name: 'Set repeat' })).toBeNull();
        expect(screen.queryByText('Give it a due date to set a repeat.')).toBeNull();
    });

    it('sets a weekly repeat as one PUT with what the dialog states', async () => {
        mockReads[PATH] = series({});
        renderControl();
        await userEvent.click(screen.getByRole('button', { name: 'Set repeat' }));
        await userEvent.click(document.getElementById('pm-repeat-day-1')!);
        await userEvent.click(document.getElementById('pm-repeat-day-5')!);
        const interval = document.getElementById('pm-repeat-interval') as HTMLInputElement;
        await userEvent.clear(interval);
        await userEvent.type(interval, '2');
        await userEvent.click(document.getElementById('pm-repeat-save-btn')!);
        await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
        const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
        expect(url).toBe('/api/t/acme/pm/work-items/w-1/recurrence');
        expect(init.method).toBe('PUT');
        expect(JSON.parse(String(init.body))).toEqual({ frequency: 'WEEKLY', interval: 2, weekdays: [1, 5], endsOn: null, maxOccurrences: null, leadDays: 3 });
    });

    it('says why a repeat is on hold and resumes it as running', async () => {
        mockReads[PATH] = series({ rule: { ...RULE, heldAt: '2026-12-20T00:00:00.000Z', heldReason: 'OWNER_NOT_ACTIVE' }, viewer: { set: true, stop: true } });
        renderControl();
        expect(screen.getByText('Every 2 weeks · on Mon, Fri · 5 times')).toBeInTheDocument();
        expect(screen.getByRole('status')).toHaveTextContent('no longer an active member');
        expect(screen.getByRole('button', { name: 'Stop repeat' })).toBeInTheDocument();
        await userEvent.click(screen.getByRole('button', { name: 'Resume' }));
        await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
        expect(JSON.parse(String((fetchMock.mock.calls[0] as [string, RequestInit])[1].body))).toMatchObject({ onHold: false, weekdays: [1, 5], maxOccurrences: 5 });
    });

    it.each(Object.values(RecurrenceHold))('says %s in a sentence, in both languages', (heldReason) => {
        mockReads[PATH] = series({ rule: { ...RULE, heldAt: '2026-12-20T00:00:00.000Z', heldReason }, viewer: { set: true, stop: true } });
        renderControl();
        const said = { en: en.modules.pm.workItems.repeat.held, bg: bg.modules.pm.workItems.repeat.held };
        expect(screen.getByRole('status')).toHaveTextContent(said.en[heldReason]);
        expect(said.bg[heldReason]).toMatch(/[а-я]{4}/);
        expect(screen.getByRole('button', { name: 'Resume' })).toBeInTheDocument();
    });

    it('says that a repeat waits while its owner has no seat, in both languages, and keeps what may be done with it (8.1d)', () => {
        mockReads[PATH] = series({ rule: { ...RULE, ownerWithoutSeat: true }, viewer: { set: true, stop: true } });
        renderControl();
        expect(screen.getByRole('status')).toHaveTextContent(en.modules.pm.workItems.repeat.ownerWithoutSeat);
        expect(bg.modules.pm.workItems.repeat.ownerWithoutSeat).toMatch(/няма място/);
        expect(screen.queryByRole('button', { name: 'Resume' })).toBeNull();
        expect(screen.getByRole('button', { name: 'Stop repeat' })).toBeInTheDocument();
    });

    it('offers nothing to change a repeat to a viewer the server does not let change it', () => {
        mockReads[PATH] = series({ rule: RULE, viewer: { set: false, stop: false } });
        renderControl();
        expect(screen.getByText('Next copy due 01 Jan 2027, made 3 day(s) before.')).toBeInTheDocument();
        expect(screen.queryByRole('button')).toBeNull();
    });

    it('names the date of a copy and links to the item where the repeat was set', () => {
        mockReads[PATH] = series({ occurrenceOf: { id: 'w-0', key: 'WEB-1', occurrenceOn: '2026-12-28' }, viewer: { set: false, stop: false } });
        renderControl();
        expect(screen.getByText(/A copy for 28 Dec 2026, from/)).toBeInTheDocument();
        expect(screen.getByRole('link', { name: 'WEB-1' })).toHaveAttribute('href', '/t/acme/pm/work-items/WEB-1');
    });
});
