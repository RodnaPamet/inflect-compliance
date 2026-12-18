/**
 * CRM marketing's audience screens (Inflect Business P09.1b), rendered.
 *
 *   The hub        reads one API path per view and scope, keeps both in the
 *                  URL, and shows a reader of the suppression list only that
 *                  view, without the switch.
 *   Suppressions   offer a lift only to a sales manager and only on a stop in
 *                  force; a lift refused because a newer record decides says
 *                  so; a stop recorded twice says nothing changed.
 *   Segments       send their rules as the server reads them, an edit only
 *                  what changed with the version on screen, and a stale
 *                  refusal reads the segments again; an archived list and
 *                  unreadable rules offer no edit.
 *   People         a person taken off is hidden at once and sent only when
 *                  the Undo window closes; Undo sends nothing. The consented
 *                  window has one primary button, which confirms and then
 *                  closes.
 *
 * And its campaign screens (P09.2b):
 *
 *   The hold       a held workspace says so above every view, and offers the
 *                  release to a sales manager only, naming the version read.
 *   A campaign     offers the step that moves it on as its one primary, sends
 *                  one decision naming the version on screen, and reads again;
 *                  a stale refusal says so. A return asks for a code from the
 *                  closed list; freezing says how many can be reached now. The
 *                  message editor marks the part the server refuses and keeps
 *                  its command id while the same message is sent again. The
 *                  frozen audience and the sending figures are the server's
 *                  counts, and a paused campaign says why.
 *
 * And a campaign's results (P09.3b): once the audience is frozen, the sending
 * tab reads the report path and shows the server's buckets, whether they add
 * up to the frozen audience, why messages were not sent and what the sink
 * reported; before the freeze it reads no report.
 */
import * as React from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';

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
    usePathname: () => '/t/acme/crm/marketing',
    useSearchParams: () => new URLSearchParams(''),
}));

jest.mock('@/lib/tenant-context-provider', () => ({
    ...jest.requireActual('@/lib/tenant-context-provider'),
    useTenantContext: () => ({ tenantSlug: 'acme', userId: 'u-ana' }),
    useTenantHref: () => (path: string) => `/t/acme${path}`,
    useTenantApiUrl: () => (path: string) => `/api/t/acme${path}`,
}));

jest.mock('@/components/ui/user-combobox', () => ({
    useTenantMembers: () => ({ data: [] }),
    UserCombobox: ({ id }: { id: string }) => <span data-testid={id} />,
}));

jest.mock('@/components/ui/combobox', () => ({
    Combobox: ({
        id,
        options,
        selected,
        setSelected,
        buttonProps,
    }: {
        id?: string;
        options: Array<{ value: string; label: string }>;
        selected: { value: string } | null;
        setSelected: (o: { value: string; label: string } | null) => void;
        buttonProps?: { id?: string };
    }) => (
        <select
            data-testid={id ?? buttonProps?.id}
            value={selected?.value ?? '__none'}
            onChange={(e) => setSelected(options.find((o) => o.value === e.target.value) ?? null)}
        >
            <option value="__none">—</option>
            {options.map((o) => (
                <option key={o.value} value={o.value}>
                    {o.label}
                </option>
            ))}
        </select>
    ),
}));

/** The options each Undo toast was scheduled with: its action is the send, its undo puts the row back. */
type UndoOptions = { action: () => Promise<void>; undoAction?: () => void; onError?: (e: unknown) => void };
const mockUndoToasts: UndoOptions[] = [];
const mockToast = { success: jest.fn(), error: jest.fn(), info: jest.fn(), warning: jest.fn(), message: jest.fn(), dismiss: jest.fn() };
jest.mock('@/components/ui/hooks', () => ({
    ...jest.requireActual('@/components/ui/hooks'),
    useToast: () => mockToast,
    useToastWithUndo: () => (options: UndoOptions) => {
        mockUndoToasts.push(options);
    },
}));

/** What a read of a path returns, every path read, and each re-read; `mutate(data)` stores what it is given. */
const mockSwrStore = new Map<string, unknown>();
const mockSwrPaths: string[] = [];
const mockRereads: string[] = [];
jest.mock('@/lib/hooks/use-tenant-swr', () => {
    const { useReducer } = jest.requireActual('react') as typeof import('react');
    return {
        useTenantSWR: (path: string | null, options?: { fallbackData?: unknown }) => {
            const [, reread] = useReducer((n: number) => n + 1, 0);
            if (path) mockSwrPaths.push(path);
            const found = path && mockSwrStore.has(path) ? mockSwrStore.get(path) : undefined;
            return {
                data: found !== undefined ? found : options?.fallbackData,
                error: undefined,
                isLoading: false,
                isValidating: false,
                mutate: (data?: unknown) => {
                    if (path) {
                        mockRereads.push(path);
                        if (data !== undefined) mockSwrStore.set(path, data);
                    }
                    reread();
                    return Promise.resolve();
                },
            };
        },
    };
});

jest.mock('@/components/ui/tooltip', () => ({
    __esModule: true,
    Tooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    TooltipProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    InfoTooltip: ({ content }: { content: string }) => <span>{content}</span>,
    DynamicTooltipWrapper: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

import { MarketingClient, type MarketingFirstPage } from '@/app/t/[tenantSlug]/(app)/crm/marketing/MarketingClient';
import { ListDetailClient } from '@/app/t/[tenantSlug]/(app)/crm/marketing/lists/[listId]/ListDetailClient';
import { MembersTab } from '@/app/t/[tenantSlug]/(app)/crm/marketing/lists/[listId]/MembersTab';
import { CampaignClient } from '@/app/t/[tenantSlug]/(app)/crm/marketing/campaigns/[campaignId]/CampaignClient';
import {
    DISPATCH_HOLD_PATH,
    campaignAudiencePath,
    campaignDetailPath,
    campaignRecipientsPath,
    campaignReportPath,
    marketingListPath,
    segmentsPath,
    subscriptionsPath,
    type CampaignDetailWire,
    type CampaignReportWire,
    type CampaignWire,
    type DispatchHoldWire,
    type MarketingAccess,
    type MarketingListWire,
    type SegmentWire,
    type SubscriptionWire,
    type SuppressionWire,
} from '@/app/t/[tenantSlug]/(app)/crm/marketing/marketing-ui';

const EN = jest.requireActual('../../messages/en.json') as { modules: Record<string, unknown> };
/** An English `modules.*` message, as the page shows it. */
function msg(key: string): string {
    const v = key.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), EN.modules);
    if (typeof v !== 'string') throw new Error(`no message ${key}`);
    return v;
}

const AT = '2026-12-18T09:00:00.000Z';

function list(over: Partial<MarketingListWire> = {}): MarketingListWire {
    return {
        id: 'l-1',
        label: 'Winter newsletter',
        purposeKey: 'newsletter',
        channel: 'EMAIL',
        defaultLanguage: 'bg',
        status: 'ACTIVE',
        version: 3,
        activeSubscriptions: 2,
        createdAt: AT,
        updatedAt: AT,
        ...over,
    } as MarketingListWire;
}

function suppression(over: Partial<SuppressionWire> = {}): SuppressionWire {
    return {
        id: 's-1',
        channel: 'EMAIL',
        addressHint: 'm…@example.test',
        kind: 'SUPPRESSED',
        source: 'MANUAL',
        code: 'REQUESTED',
        liftsId: null,
        occurredAt: AT,
        current: true,
        ...over,
    } as SuppressionWire;
}

function segment(over: Partial<SegmentWire> = {}): SegmentWire {
    return {
        id: 'sg-1',
        listId: 'l-1',
        label: 'Customers',
        rules: { accountStatuses: ['CUSTOMER'] },
        status: 'ACTIVE',
        version: 4,
        createdAt: AT,
        updatedAt: AT,
        ...over,
    } as SegmentWire;
}

function subscription(over: Partial<SubscriptionWire> = {}): SubscriptionWire {
    return {
        id: 'sub-1',
        listId: 'l-1',
        personId: 'p-1',
        personName: 'Mila Georgieva',
        restricted: false,
        language: 'bg',
        status: 'ACTIVE',
        source: 'MANUAL',
        basis: null,
        subscribedAt: AT,
        removedAt: null,
        ...over,
    } as SubscriptionWire;
}

function jsonResponse(status: number, body: unknown) {
    return { ok: status >= 200 && status < 300, status, json: async () => body } as unknown as Response;
}

function refusal(status: number, reason: string, message = 'Refused.') {
    return jsonResponse(status, { error: { code: 'CONFLICT', message, details: { reason } } });
}

const originalFetch = global.fetch;
let fetchMock: jest.Mock;
let answers: Array<() => Promise<Response>>;
const sent = () =>
    (fetchMock.mock.calls as Array<[string, RequestInit]>).map(([url, init]) => ({
        url,
        method: init?.method,
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
    }));

beforeEach(() => {
    mockSwrStore.clear();
    mockSwrPaths.length = 0;
    mockRereads.length = 0;
    mockUndoToasts.length = 0;
    answers = [];
    fetchMock = jest.fn(async () => {
        const next = answers.shift();
        if (!next) throw new Error('no answer left');
        return next();
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    Object.values(mockToast).forEach((f) => f.mockClear());
    window.history.replaceState(null, '', '/t/acme/crm/marketing');
});

afterAll(() => {
    global.fetch = originalFetch;
});

async function flush() {
    await act(async () => {
        await new Promise((r) => setTimeout(r, 0));
    });
}

function click(id: string) {
    const el = document.getElementById(id);
    if (!el) throw new Error(`no element #${id}`);
    fireEvent.click(el);
}

// ─── The hub ────────────────────────────────────────────────────────────

const LISTS_PATH = marketingListPath('lists', 'current');
const STOPS_PATH = marketingListPath('suppressions', 'current');

function renderHub(
    over: { initial?: MarketingFirstPage; initialPath?: string; marketer?: boolean; access?: MarketingAccess; liftsSuppressions?: boolean } = {},
) {
    const marketer = over.marketer ?? true;
    const access = over.access ?? { marketer, campaignReader: marketer, suppressionReader: true };
    const initial = over.initial ?? (marketer ? { view: 'lists' as const, items: [list()], nextCursor: null } : { view: 'suppressions' as const, items: [suppression()], nextCursor: null });
    const view = initial.view;
    return render(
        <MarketingClient
            initial={initial}
            initialPath={over.initialPath ?? (view === 'lists' ? LISTS_PATH : STOPS_PATH)}
            initialLocation={{ view, scope: 'current' }}
            access={access}
            liftsSuppressions={over.liftsSuppressions ?? false}
        />,
    );
}

describe('the marketing hub', () => {
    it('shows a marketer the lists read from one path, and moves to another view through its own path and the URL', () => {
        renderHub();
        expect(LISTS_PATH).toBe('/crm/marketing/lists?limit=50');
        expect(within(screen.getByTestId('crm-marketing-lists-table')).getAllByText('Winter newsletter').length).toBeGreaterThan(0);
        // The lists' one path, and the workspace's hold, read above every view.
        expect(new Set(mockSwrPaths)).toEqual(new Set([LISTS_PATH, DISPATCH_HOLD_PATH]));

        mockSwrPaths.length = 0;
        click('crm-marketing-view-campaigns');
        expect(mockSwrPaths).toContain('/crm/marketing/campaigns?limit=50');
        expect(window.location.search).toBe('?view=campaigns');
        // The lists read for the old view are never shown under the new.
        expect(screen.queryByText('Winter newsletter')).toBeNull();

        click('crm-marketing-scope-past');
        expect(mockSwrPaths).toContain('/crm/marketing/campaigns?limit=50&status=ARCHIVED');
        expect(window.location.search).toBe('?view=campaigns&scope=past');
    });

    it('shows a reader of the suppression list that view alone, with no view switch', () => {
        renderHub({ marketer: false });
        expect(document.getElementById('crm-marketing-view-lists')).toBeNull();
        expect(STOPS_PATH).toBe('/crm/marketing/suppressions?limit=50&current=true');
        expect(within(screen.getByTestId('crm-marketing-suppressions-table')).getAllByText('m…@example.test').length).toBeGreaterThan(0);

        mockSwrPaths.length = 0;
        click('crm-marketing-scope-past');
        // Every fact: the path without `current`.
        expect(mockSwrPaths).toContain('/crm/marketing/suppressions?limit=50');
        // The view is written too, so the link opens the stop list for a marketer as well.
        expect(window.location.search).toBe('?view=suppressions&scope=past');
    });
});

// ─── Suppressions ───────────────────────────────────────────────────────

describe('the suppression list', () => {
    const LIFTED = suppression({ id: 's-2', addressHint: 'p…@example.test', kind: 'LIFTED', code: 'ENTERED_IN_ERROR', liftsId: 's-9' });
    const OLD = suppression({ id: 's-3', addressHint: 'q…@example.test', current: false });

    function renderStops(liftsSuppressions: boolean) {
        return renderHub({
            marketer: false,
            liftsSuppressions,
            initial: { view: 'suppressions', items: [suppression(), LIFTED, OLD], nextCursor: null },
        });
    }

    it('offers a lift only to a sales manager, and only on a stop that decides now', () => {
        const { unmount } = renderStops(false);
        expect(document.querySelector('[id^="crm-marketing-suppression-lift-"]')).toBeNull();
        unmount();

        renderStops(true);
        expect(document.getElementById('crm-marketing-suppression-lift-s-1')).not.toBeNull();
        expect(document.getElementById('crm-marketing-suppression-lift-s-2')).toBeNull();
        expect(document.getElementById('crm-marketing-suppression-lift-s-3')).toBeNull();
    });

    it('lifts with the reason chosen, reads the list again and says so', async () => {
        answers.push(async () => jsonResponse(201, LIFTED));
        renderStops(true);
        click('crm-marketing-suppression-lift-s-1');
        fireEvent.change(screen.getByTestId('crm-marketing-suppression-lift-code'), { target: { value: 'ADDRESS_VERIFIED' } });
        click('crm-marketing-suppression-lift-confirm');
        await flush();
        expect(sent()).toEqual([{ url: '/api/t/acme/crm/marketing/suppressions/s-1/lift', method: 'POST', body: { code: 'ADDRESS_VERIFIED' } }]);
        expect(document.getElementById('crm-marketing-suppression-lift-confirm')).toBeNull();
        expect(mockRereads).toContain(STOPS_PATH);
        expect(document.getElementById('crm-marketing-suppressions-notice')!.textContent).toBe(msg('crm.marketing.suppressions.lifted'));
    });

    it('says a newer record decides when the lift is refused as stale, and keeps the window open', async () => {
        answers.push(async () => refusal(409, 'CRM_SUPPRESSION_LIFT_STALE'));
        renderStops(true);
        click('crm-marketing-suppression-lift-s-1');
        click('crm-marketing-suppression-lift-confirm');
        await flush();
        expect(document.getElementById('crm-marketing-suppression-lift-error')!.textContent).toBe(msg('crm.marketing.suppressions.liftForm.stale'));
        expect(document.getElementById('crm-marketing-suppression-lift-confirm')).not.toBeNull();
    });

    it('records a stop with the address trimmed, and says nothing changed when it was already stopped', async () => {
        answers.push(async () => jsonResponse(200, { suppression: suppression(), replayed: true }));
        renderStops(false);
        click('crm-marketing-suppression-new');
        expect((document.getElementById('crm-marketing-suppression-record') as HTMLButtonElement).disabled).toBe(true);
        fireEvent.change(document.getElementById('crm-marketing-suppression-address')!, { target: { value: '  mila@example.test ' } });
        fireEvent.change(screen.getByTestId('crm-marketing-suppression-code'), { target: { value: 'COMPLAINT' } });
        click('crm-marketing-suppression-record');
        await flush();
        expect(sent()).toEqual([
            { url: '/api/t/acme/crm/marketing/suppressions', method: 'POST', body: { address: 'mila@example.test', code: 'COMPLAINT' } },
        ]);
        expect(document.getElementById('crm-marketing-suppressions-notice')!.textContent).toBe(msg('crm.marketing.suppressions.alreadyStopped'));
    });
});

// ─── A list: segments and its own settings ───────────────────────────────

const SEGMENTS = segmentsPath('l-1');

function renderList(over: Partial<MarketingListWire> = {}) {
    const result = render(<ListDetailClient initial={list(over)} />);
    fireEvent.click(screen.getByRole('tab', { name: msg('crm.marketing.lists.detail.tabSegments') }));
    return result;
}

describe("a list's segments", () => {
    it('lists each segment with its rules as words, and offers no edit on unreadable rules', () => {
        mockSwrStore.set(SEGMENTS, { items: [segment(), segment({ id: 'sg-2', label: 'Broken', rules: null })] });
        renderList();
        const rows = document.getElementById('crm-marketing-segments')!;
        expect(within(rows).getByText('Account is Customer')).toBeTruthy();
        expect(within(rows).getByText(msg('crm.marketing.segments.rulesUnreadable'))).toBeTruthy();
        expect((document.getElementById('crm-marketing-segment-edit-sg-1') as HTMLButtonElement).disabled).toBe(false);
        expect((document.getElementById('crm-marketing-segment-edit-sg-2') as HTMLButtonElement).disabled).toBe(true);
    });

    it('adds a segment with the rules in the server’s order, and no rule for an empty choice', async () => {
        mockSwrStore.set(SEGMENTS, { items: [] });
        answers.push(async () => jsonResponse(201, segment({ id: 'sg-9', label: 'Bulgarian prospects' })));
        renderList();
        click('crm-marketing-segment-new');
        const save = document.getElementById('crm-marketing-segment-save') as HTMLButtonElement;
        expect(save.disabled).toBe(true);
        fireEvent.change(document.getElementById('crm-marketing-segment-label')!, { target: { value: ' Bulgarian prospects ' } });
        click('crm-marketing-segment-status-INACTIVE');
        click('crm-marketing-segment-status-PROSPECT');
        click('crm-marketing-segment-language-bg');
        click('crm-marketing-segment-save');
        await flush();
        expect(sent()).toEqual([
            {
                url: '/api/t/acme/crm/marketing/lists/l-1/segments',
                method: 'POST',
                body: { label: 'Bulgarian prospects', rules: { accountStatuses: ['PROSPECT', 'INACTIVE'], languages: ['bg'] } },
            },
        ]);
        expect(document.getElementById('crm-marketing-segment-save')).toBeNull();
        expect(mockRereads).toContain(SEGMENTS);
        expect(document.getElementById('crm-marketing-segments-notice')!.textContent).toBe(msg('crm.marketing.segments.created'));
    });

    it('sends only what changed with the version on screen, and reads again after a stale refusal', async () => {
        mockSwrStore.set(SEGMENTS, { items: [segment()] });
        answers.push(async () => refusal(409, 'CRM_STALE_VERSION'));
        renderList();
        click('crm-marketing-segment-edit-sg-1');
        // Nothing changed yet: nothing to save.
        expect((document.getElementById('crm-marketing-segment-save') as HTMLButtonElement).disabled).toBe(true);
        click('crm-marketing-segment-language-en');
        click('crm-marketing-segment-save');
        await flush();
        expect(sent()).toEqual([
            {
                url: '/api/t/acme/crm/marketing/segments/sg-1',
                method: 'PATCH',
                body: { expectedVersion: 4, rules: { accountStatuses: ['CUSTOMER'], languages: ['en'] } },
            },
        ]);
        expect(mockRereads).toContain(SEGMENTS);
        expect(document.getElementById('crm-marketing-segments-notice')!.textContent).toBe(msg('crm.marketing.common.stale'));
    });

    it('archives a segment with its version after asking', async () => {
        mockSwrStore.set(SEGMENTS, { items: [segment()] });
        answers.push(async () => jsonResponse(200, segment({ status: 'ARCHIVED', version: 5 })));
        renderList();
        click('crm-marketing-segment-archive-sg-1');
        expect(fetchMock).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole('button', { name: msg('crm.marketing.segments.archiveConfirm') }));
        await flush();
        expect(sent()).toEqual([{ url: '/api/t/acme/crm/marketing/segments/sg-1', method: 'PATCH', body: { expectedVersion: 4, archive: true } }]);
        expect(document.getElementById('crm-marketing-segments-notice')!.textContent).toBe(msg('crm.marketing.segments.archived'));
    });

    it('offers no change on an archived list', () => {
        mockSwrStore.set(SEGMENTS, { items: [segment()] });
        renderList({ status: 'ARCHIVED' });
        expect(document.getElementById('crm-marketing-segment-new')).toBeNull();
        expect(document.getElementById('crm-marketing-segment-edit-sg-1')).toBeNull();
        expect(document.getElementById('crm-marketing-list-edit')).toBeNull();
        expect(document.getElementById('crm-marketing-list-archive')).toBeNull();
        expect(document.getElementById('crm-marketing-list-archived')).not.toBeNull();
    });
});

describe("a list's own settings", () => {
    it('sends only the changed name with the version on screen', async () => {
        const saved = list({ label: 'Spring newsletter', version: 4 });
        answers.push(async () => jsonResponse(200, saved));
        render(<ListDetailClient initial={list()} />);
        click('crm-marketing-list-edit');
        fireEvent.change(document.getElementById('crm-marketing-list-edit-label')!, { target: { value: 'Spring newsletter' } });
        click('crm-marketing-list-edit-save');
        await flush();
        expect(sent()).toEqual([{ url: '/api/t/acme/crm/marketing/lists/l-1', method: 'PATCH', body: { expectedVersion: 3, label: 'Spring newsletter' } }]);
        expect(document.getElementById('crm-marketing-list-notice')!.textContent).toBe(msg('crm.marketing.lists.detail.saved'));
        expect(screen.getAllByText('Spring newsletter').length).toBeGreaterThan(0);
    });

    it('reads the list again after a stale archive, and says so', async () => {
        answers.push(async () => refusal(409, 'CRM_STALE_VERSION'));
        render(<ListDetailClient initial={list()} />);
        click('crm-marketing-list-archive');
        fireEvent.click(screen.getByRole('button', { name: msg('crm.marketing.lists.archiveConfirm') }));
        await flush();
        expect(sent()).toEqual([{ url: '/api/t/acme/crm/marketing/lists/l-1', method: 'PATCH', body: { expectedVersion: 3, archive: true } }]);
        expect(mockRereads).toContain('/crm/marketing/lists/l-1');
        expect(document.getElementById('crm-marketing-list-notice')!.textContent).toBe(msg('crm.marketing.common.stale'));
    });
});

// ─── A list's people ────────────────────────────────────────────────────

const MEMBERS = subscriptionsPath('l-1', false);

describe("a list's people", () => {
    it('hides a person taken off at once, sends nothing during the Undo window, and Undo puts them back', async () => {
        mockSwrStore.set(MEMBERS, { items: [subscription(), subscription({ id: 'sub-2', personName: 'Petar Kolev' })], nextCursor: null });
        const onChanged = jest.fn();
        render(<MembersTab list={list()} onChanged={onChanged} />);
        click('crm-marketing-member-remove-sub-1');
        expect(screen.queryByText('Mila Georgieva')).toBeNull();
        expect(screen.getByText('Petar Kolev')).toBeTruthy();
        expect(fetchMock).not.toHaveBeenCalled();
        expect(mockUndoToasts).toHaveLength(1);

        act(() => mockUndoToasts[0].undoAction!());
        expect(screen.getByText('Mila Georgieva')).toBeTruthy();
        expect(fetchMock).not.toHaveBeenCalled();
        expect(onChanged).not.toHaveBeenCalled();
    });

    it('sends the removal when the window closes, then reads the people and the list again', async () => {
        mockSwrStore.set(MEMBERS, { items: [subscription()], nextCursor: null });
        answers.push(async () => jsonResponse(200, subscription({ status: 'REMOVED', removedAt: AT })));
        const onChanged = jest.fn();
        render(<MembersTab list={list()} onChanged={onChanged} />);
        click('crm-marketing-member-remove-sub-1');
        await act(async () => {
            await mockUndoToasts[0].action();
        });
        expect(sent()).toEqual([{ url: '/api/t/acme/crm/marketing/subscriptions/sub-1/remove', method: 'POST', body: undefined }]);
        expect(mockRereads).toContain(MEMBERS);
        expect(onChanged).toHaveBeenCalledTimes(1);
    });

    it('names nobody who has since been made private', () => {
        mockSwrStore.set(MEMBERS, { items: [subscription({ personId: null, personName: null, restricted: true })], nextCursor: null });
        render(<MembersTab list={list()} onChanged={jest.fn()} />);
        expect(screen.getByText(msg('crm.marketing.members.privatePerson'))).toBeTruthy();
    });

    it('adds everyone who consented with one primary button that confirms and then closes', async () => {
        mockSwrStore.set(MEMBERS, { items: [], nextCursor: null });
        answers.push(async () =>
            jsonResponse(200, {
                list: list({ activeSubscriptions: 5 }),
                added: 3,
                skipped: [
                    { reason: 'EXISTING', count: 1 },
                    { reason: 'SHARED_ADDRESS', count: 2 },
                    { reason: 'RESTRICTED', count: 0 },
                ],
            }),
        );
        const onChanged = jest.fn();
        render(<MembersTab list={list()} onChanged={onChanged} />);
        click('crm-marketing-members-add-consented');
        fireEvent.change(screen.getByTestId('crm-marketing-consented-language'), { target: { value: 'en' } });
        const dialog = screen.getByRole('dialog');
        // One button sends: Cancel beside it, and no second primary.
        expect(within(dialog).getAllByRole('button').filter((b) => b.id.startsWith('crm-marketing-consented-'))).toHaveLength(1);
        click('crm-marketing-consented-confirm');
        await flush();
        expect(sent()).toEqual([{ url: '/api/t/acme/crm/marketing/lists/l-1/subscriptions/consented', method: 'POST', body: { language: 'en' } }]);

        // The outcome: how many and why the rest were not, the reasons with nobody in them left out.
        const outcome = document.getElementById('crm-marketing-consented-outcome')!;
        expect([...outcome.querySelectorAll('[data-reason]')].map((li) => li.getAttribute('data-reason'))).toEqual(['EXISTING', 'SHARED_ADDRESS']);
        expect(document.getElementById('crm-marketing-consented-confirm')).toBeNull();
        expect(screen.queryByRole('button', { name: msg('crm.common.cancel') })).toBeNull();

        click('crm-marketing-consented-done');
        expect(document.getElementById('crm-marketing-consented-done')).toBeNull();
        expect(mockRereads).toContain(MEMBERS);
        expect(onChanged).toHaveBeenCalledTimes(1);
        expect(document.getElementById('crm-marketing-members-notice')).not.toBeNull();
    });
});

// ─── The hold (P09.2b) ──────────────────────────────────────────────────

function hold(over: Partial<DispatchHoldWire> = {}): DispatchHoldWire {
    return {
        held: true,
        holdCode: 'RESTORE_SUSPECTED',
        heldAt: AT,
        releasedAt: null,
        releasedByUserId: null,
        lastSyncedAt: AT,
        feedCursor: 12,
        sinkHead: 12,
        version: 5,
        canRelease: true,
        ...over,
    } as DispatchHoldWire;
}

describe('the campaign hold', () => {
    it('says nothing while campaigns are not held', () => {
        mockSwrStore.set(DISPATCH_HOLD_PATH, hold({ held: false, holdCode: null, heldAt: null }));
        renderHub();
        expect(document.getElementById('crm-marketing-hold')).toBeNull();
    });

    it('tells a reader who may not release it who does, and offers no release', () => {
        mockSwrStore.set(DISPATCH_HOLD_PATH, hold({ canRelease: false }));
        renderHub();
        expect(document.getElementById('crm-marketing-hold')).not.toBeNull();
        expect(document.getElementById('crm-marketing-hold-release')).toBeNull();
        expect(screen.getByText(msg('crm.marketing.hold.whoReleases'))).toBeTruthy();
    });

    it('releases with the version read, then says so', async () => {
        mockSwrStore.set(DISPATCH_HOLD_PATH, hold());
        renderHub();
        click('crm-marketing-hold-release');
        answers.push(async () => jsonResponse(200, hold({ held: false, holdCode: null, version: 6 })));
        click('crm-marketing-hold-release-confirm');
        await flush();
        expect(sent()).toEqual([{ url: '/api/t/acme/crm/marketing/dispatch-hold/release', method: 'POST', body: { expectedVersion: 5 } }]);
        expect(document.getElementById('crm-marketing-hold')).toBeNull();
        expect(document.getElementById('crm-marketing-hold-released')).not.toBeNull();
    });

    it('keeps the hold, and says why, while the sink’s record is not read back', async () => {
        mockSwrStore.set(DISPATCH_HOLD_PATH, hold({ feedCursor: 3 }));
        renderHub();
        click('crm-marketing-hold-release');
        answers.push(async () => refusal(409, 'CRM_MARKETING_HOLD_UNRECONCILED'));
        click('crm-marketing-hold-release-confirm');
        await flush();
        expect(document.getElementById('crm-marketing-hold-release-error')?.textContent).toBe(msg('crm.marketing.hold.releaseForm.unreconciled'));
        expect(document.getElementById('crm-marketing-hold')).not.toBeNull();
    });

    it('shows an approver the campaigns alone', () => {
        renderHub({
            access: { marketer: false, campaignReader: true, suppressionReader: false },
            initial: { view: 'campaigns', items: [], nextCursor: null },
            initialPath: marketingListPath('campaigns', 'current'),
        });
        expect(document.getElementById('crm-marketing-view-lists')).toBeNull();
        expect(document.getElementById('crm-marketing-view-suppressions')).toBeNull();
        expect(mockSwrPaths).toContain('/crm/marketing/campaigns?limit=50');
    });
});

// ─── A campaign (P09.2b) ────────────────────────────────────────────────

const NO_STEPS: CampaignDetailWire['can'] = {
    revise: false,
    testSend: false,
    editSegment: false,
    freeze: false,
    submit: false,
    withdraw: false,
    approve: false,
    return: false,
    start: false,
    pause: false,
    resume: false,
    cancel: false,
    archive: false,
};

function campaign(over: Partial<CampaignWire> = {}): CampaignWire {
    return {
        id: 'k-1',
        label: 'Spring offer',
        listId: 'l-1',
        listLabel: 'Winter newsletter',
        segmentId: null,
        segmentLabel: null,
        purposeKey: 'newsletter',
        channel: 'EMAIL',
        status: 'PENDING_APPROVAL',
        version: 7,
        currentRevisionId: 'r-1',
        approvedRevisionId: null,
        frozenAt: AT,
        recipientCount: 10,
        eligibleCount: 7,
        outsideSegmentCount: 0,
        createdAt: AT,
        updatedAt: AT,
        ...over,
    } as CampaignWire;
}

const REVISION = {
    id: 'r-1',
    revisionNumber: 2,
    mergeVersion: 'crm-campaign-merge/1',
    subjectBg: 'Пролетна оферта',
    subjectEn: 'Spring offer',
    bodyBg: 'Здравей, {{first_name|приятелю}}. {{unsubscribe_link}}',
    bodyEn: 'Hello {{first_name|there}}. {{unsubscribe_link}}',
    formId: null,
    formTitle: null,
    formPageUrl: null,
    reviewPageUrl: null,
    contentHash: 'c'.repeat(64),
    authorUserId: 'u-mira',
    createdAt: AT,
};

const FROZEN = {
    frozenAt: AT,
    frozenByUserId: 'u-mira',
    audienceHash: 'a'.repeat(64),
    recipientCount: 10,
    eligibleCount: 7,
    outsideSegmentCount: 0,
    excluded: [
        { reason: 'SUPPRESSED', count: 2 },
        { reason: 'WITHDRAWN_FOR_PURPOSE', count: 1 },
    ],
    eligibleByLanguage: { bg: 4, en: 3 },
};

function detail(over: Partial<CampaignDetailWire> = {}, can: Partial<CampaignDetailWire['can']> = {}): CampaignDetailWire {
    return {
        campaign: campaign(),
        revision: REVISION,
        revisions: [{ id: 'r-1', revisionNumber: 2, contentHash: 'c'.repeat(64), authorUserId: 'u-mira', createdAt: AT }],
        decisions: [],
        testSends: [],
        audience: FROZEN,
        submitBlocker: 'NOT_READY',
        parties: { authorUserId: 'u-mira', frozenByUserId: 'u-mira', submittedByUserId: 'u-mira' },
        deliveries: null,
        dispatch: { held: false, stopped: false },
        ...over,
        can: { ...NO_STEPS, ...can },
    } as CampaignDetailWire;
}

const DETAIL_PATH = campaignDetailPath('k-1');

function renderCampaign(initial: CampaignDetailWire, marketer = false) {
    return render(<CampaignClient initial={initial} marketer={marketer} />);
}

function decisionResponse() {
    return jsonResponse(201, { campaign: campaign(), decision: {}, replayed: false });
}

describe('a campaign’s steps', () => {
    it('offers an approver Approve as the one primary, sends one decision with the version on screen, and reads again', async () => {
        renderCampaign(detail({}, { approve: true, return: true, cancel: true }));
        const approve = document.getElementById('crm-marketing-campaign-step-approve');
        expect(approve?.textContent).toBe(msg('crm.marketing.campaign.step.APPROVE'));
        expect(document.getElementById('crm-marketing-campaign-step-return')).not.toBeNull();
        expect(document.getElementById('crm-marketing-campaign-step-submit')).toBeNull();

        answers.push(async () => decisionResponse());
        click('crm-marketing-campaign-step-approve');
        await flush();
        const [call] = sent();
        expect(call.url).toBe('/api/t/acme/crm/marketing/campaigns/k-1/decisions');
        expect(call.body).toEqual({ kind: 'APPROVE', expectedVersion: 7, commandId: expect.stringMatching(/^[A-Za-z0-9._:-]{8,200}$/) });
        expect(mockRereads).toContain(DETAIL_PATH);
        expect(document.getElementById('crm-marketing-campaign-notice')?.textContent).toBe(msg('crm.marketing.campaign.done.APPROVE'));
    });

    it('reads the campaign again after a stale refusal and asks the person to act again', async () => {
        renderCampaign(detail({}, { approve: true }));
        answers.push(async () => refusal(409, 'CRM_STALE_VERSION'));
        click('crm-marketing-campaign-step-approve');
        await flush();
        expect(mockRereads).toContain(DETAIL_PATH);
        expect(document.getElementById('crm-marketing-campaign-notice')?.textContent).toBe(msg('crm.marketing.common.stale'));
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('returns a campaign with a reason from the closed list', async () => {
        renderCampaign(detail({}, { approve: true, return: true }));
        click('crm-marketing-campaign-step-return');
        fireEvent.change(screen.getByTestId('crm-marketing-campaign-step-code'), { target: { value: 'TEST_SEND_PROBLEM' } });
        answers.push(async () => decisionResponse());
        click('crm-marketing-campaign-step-confirm');
        await flush();
        expect(sent()[0].body).toEqual({ kind: 'RETURN', expectedVersion: 7, commandId: expect.any(String), code: 'TEST_SEND_PROBLEM' });
        expect(document.getElementById('crm-marketing-campaign-notice')?.textContent).toBe(msg('crm.marketing.campaign.done.RETURN'));
    });

    it('says how many can be reached now before a marketer freezes, and freezes with the version on screen', async () => {
        mockSwrStore.set(campaignAudiencePath('k-1'), { eligible: 7, candidates: 10 });
        renderCampaign(
            detail({ campaign: campaign({ status: 'DRAFT', frozenAt: null }), audience: null, submitBlocker: 'NOT_READY' }, { freeze: true, revise: true }),
            true,
        );
        click('crm-marketing-campaign-step-freeze');
        expect(document.getElementById('crm-marketing-campaign-freeze-count')?.textContent).toBe('Right now 7 of 10 can be reached.');
        answers.push(async () => jsonResponse(201, { campaign: campaign() }));
        click('crm-marketing-campaign-step-confirm');
        await flush();
        expect(sent()).toEqual([
            { url: '/api/t/acme/crm/marketing/campaigns/k-1/freeze', method: 'POST', body: { expectedVersion: 7, commandId: expect.any(String) } },
        ]);
    });
});

describe('a campaign’s message editor', () => {
    function openEditor() {
        renderCampaign(detail({ campaign: campaign({ status: 'READY' }) }, { revise: true, freeze: false, submit: false }), true);
        click('crm-marketing-campaign-write');
    }

    it('marks the part the server refuses, and sends the same message again under the same command id', async () => {
        openEditor();
        fireEvent.change(document.getElementById('crm-marketing-message-subject-en')!, { target: { value: 'Spring offer, again' } });
        answers.push(async () =>
            jsonResponse(400, {
                error: {
                    code: 'BAD_REQUEST',
                    message: 'Refused.',
                    details: { reason: 'CRM_CAMPAIGN_TEMPLATE_INVALID', problems: [{ part: 'bodyEn', reason: 'MERGE_FIELD_UNKNOWN', field: 'nickname' }] },
                },
            }),
        );
        click('crm-marketing-message-save');
        await flush();
        expect(screen.getByText('nickname is not a merge field.')).toBeTruthy();

        // A lost answer: the person sends the same message again.
        answers.push(async () => jsonResponse(503, { error: { code: 'UNAVAILABLE', message: 'Try again.' } }));
        click('crm-marketing-message-save');
        await flush();
        answers.push(async () => jsonResponse(201, { campaign: campaign(), revision: REVISION, unchanged: false, replayed: true }));
        click('crm-marketing-message-save');
        await flush();
        const bodies = sent().map((c) => c.body as { commandId: string; subjectEn: string; expectedVersion: number; formId: null });
        expect(bodies).toHaveLength(3);
        expect(bodies[0].subjectEn).toBe('Spring offer, again');
        expect(bodies[0].expectedVersion).toBe(7);
        expect(bodies[0].formId).toBeNull();
        expect(new Set(bodies.map((b) => b.commandId)).size).toBe(1);
        expect(document.getElementById('crm-marketing-message-save')).toBeNull();
        expect(document.getElementById('crm-marketing-campaign-notice')?.textContent).toBe(msg('crm.marketing.campaign.messageSaved'));
    });

    it('checks a message before sending it, and sends nothing the server would refuse', async () => {
        openEditor();
        fireEvent.change(document.getElementById('crm-marketing-message-body-bg')!, { target: { value: 'Здравей без връзка за отписване' } });
        click('crm-marketing-message-save');
        await flush();
        expect(fetchMock).not.toHaveBeenCalled();
        expect(screen.getByText(msg('crm.marketing.campaign.problem.UNSUBSCRIBE_REQUIRED'))).toBeTruthy();
    });
});

describe('a campaign’s audience, sending and history', () => {
    it('shows the frozen ten as the server counted them, and names nobody since made private', () => {
        mockSwrStore.set(campaignRecipientsPath('k-1'), {
            rows: [
                { position: 1, personId: 'p-1', fullName: 'Mila Georgieva', addressHint: 'm…@example.test', language: 'bg' },
                { position: 2, personId: 'p-2', fullName: null, addressHint: null, language: 'en' },
            ],
            nextCursor: null,
        });
        renderCampaign(detail());
        fireEvent.click(screen.getByRole('tab', { name: new RegExp(msg('crm.marketing.campaign.tabAudience')) }));
        const recipients = document.getElementById('crm-marketing-campaign-recipients')!;
        expect(within(recipients).getByText('Mila Georgieva')).toBeTruthy();
        expect(within(recipients).getByText(msg('crm.marketing.campaign.audience.privatePerson'))).toBeTruthy();
        expect(screen.getByText(msg('crm.marketing.campaign.audience.stillChecked'))).toBeTruthy();
    });

    it('says why sending is paused, and counts what was handed to the sink against the frozen audience', () => {
        renderCampaign(
            detail({
                campaign: campaign({ status: 'PAUSED' }),
                deliveries: { submitting: 0, accepted: 4, refused: 0, skipped: 1 },
                decisions: [
                    {
                        id: 'd-2',
                        decisionNumber: 6,
                        kind: 'PAUSE',
                        fromStatus: 'SENDING',
                        toStatus: 'PAUSED',
                        revisionId: 'r-1',
                        contentHash: null,
                        audienceHash: null,
                        decidedByUserId: null,
                        decisionCode: 'WORKSPACE_HELD',
                        decidedAt: AT,
                    },
                ] as CampaignDetailWire['decisions'],
            }),
        );
        // A paused campaign opens on its sending.
        expect(screen.getByText(msg('crm.marketing.campaign.pauseCode.WORKSPACE_HELD'))).toBeTruthy();
        expect(document.getElementById('crm-marketing-campaign-sending-accepted')?.textContent).toContain('4');
        expect(document.getElementById('crm-marketing-campaign-sending-remaining')?.textContent).toContain('2');
        fireEvent.click(screen.getByRole('tab', { name: new RegExp(msg('crm.marketing.campaign.tabHistory')) }));
        expect(screen.getByText(msg('crm.marketing.campaign.pauseCode.WORKSPACE_HELD'))).toBeTruthy();
    });
});

// ─── A campaign's results (P09.3b) ──────────────────────────────────────

function report(over: Partial<CampaignReportWire> = {}): CampaignReportWire {
    const zero = (codes: readonly string[]) => codes.map((code) => ({ code, count: 0 }));
    return {
        campaignId: 'k-1',
        status: 'SENT',
        frozen: 10,
        eligible: 7,
        excludedBy: [
            { reason: 'SUPPRESSED', count: 2 },
            { reason: 'WITHDRAWN_FOR_PURPOSE', count: 1 },
        ],
        buckets: { excluded: 3, queued: 0, sending: 0, awaitingResult: 1, delivered: 4, failed: 1, notSent: 1 },
        accepted: 6,
        notSentBy: zero(['RESTRICTED', 'ADDRESS_CHANGED', 'UNSUBSCRIBED_FROM_LIST', 'NO_CONSENT_RECORDED', 'WITHDRAWN_FOR_PURPOSE', 'WITHDRAWN_FROM_EVERY_PURPOSE', 'CAMPAIGN_CANCELLED', 'SUPPRESSED_AT_PROVIDER']).concat([
            { code: 'SUPPRESSED', count: 0 },
            { code: 'WITHDRAWN_AT_PROVIDER', count: 1 },
        ]),
        delayed: 1,
        complaints: 0,
        unsubscribes: 1,
        reconciles: true,
        events: {
            byKind: [
                { kind: 'DELIVERED', count: 4 },
                { kind: 'SOFT_BOUNCE', count: 1 },
                { kind: 'HARD_BOUNCE', count: 1 },
                { kind: 'COMPLAINT', count: 0 },
                { kind: 'UNSUBSCRIBED', count: 1 },
            ],
            stopped: 1,
            withdrawn: 1,
            pending: 0,
            pendingCap: 1000,
        },
        ...over,
    } as CampaignReportWire;
}

const REPORT_PATH = campaignReportPath('k-1');
const sentCampaign = () => detail({ campaign: campaign({ status: 'SENT' }), deliveries: { submitting: 0, accepted: 6, refused: 1, skipped: 0 } });
const figureOf = (bucket: string) => document.getElementById(`crm-marketing-campaign-results-${bucket}`)?.textContent ?? '';

describe('a campaign’s results', () => {
    it('shows the server’s buckets for the frozen ten, says they add up, and lists why one message was not sent', () => {
        mockSwrStore.set(REPORT_PATH, report());
        renderCampaign(sentCampaign());
        expect(mockSwrPaths).toContain(REPORT_PATH);
        expect(figureOf('excluded')).toContain('3');
        expect(figureOf('delivered')).toContain('4');
        expect(figureOf('failed')).toContain('1');
        expect(figureOf('awaitingResult')).toContain('1');
        expect(document.getElementById('crm-marketing-campaign-results-reconciles')?.textContent).toBe(
            msg('crm.marketing.campaign.results.reconciles').replace('{frozen}', '10'),
        );
        expect(document.getElementById('crm-marketing-campaign-results-unreconciled')).toBeNull();
        const notSent = document.getElementById('crm-marketing-campaign-results-not-sent')!;
        expect(within(notSent).getAllByRole('listitem').map((li) => li.getAttribute('data-code'))).toEqual(['WITHDRAWN_AT_PROVIDER']);
        expect(within(notSent).getByText(msg('crm.marketing.campaign.results.notSentCode.WITHDRAWN_AT_PROVIDER'))).toBeTruthy();
        const events = document.getElementById('crm-marketing-campaign-results-events')!;
        expect(within(events).getByText(msg('crm.marketing.campaign.results.eventKind.HARD_BOUNCE'))).toBeTruthy();
        expect(document.getElementById('crm-marketing-campaign-results-stopped')?.textContent).toBe(
            msg('crm.marketing.campaign.results.stopped').replace('{count}', '1'),
        );
        expect(document.getElementById('crm-marketing-campaign-results-pending')).toBeNull();
    });

    it('warns when the buckets do not add up to the frozen audience, and says how many reports wait', () => {
        mockSwrStore.set(REPORT_PATH, report({ reconciles: false, events: { ...report().events, pending: 1000 } }));
        renderCampaign(sentCampaign());
        expect(document.getElementById('crm-marketing-campaign-results-unreconciled')?.textContent).toContain(
            msg('crm.marketing.campaign.results.unreconciled').replace('{frozen}', '10'),
        );
        expect(document.getElementById('crm-marketing-campaign-results-pending')?.textContent).toContain(
            msg('crm.marketing.campaign.results.pendingAtLeast').replace('{count}', '1000'),
        );
    });

    it('reads the report again on request', () => {
        mockSwrStore.set(REPORT_PATH, report());
        renderCampaign(sentCampaign());
        click('crm-marketing-campaign-results-reread');
        expect(mockRereads).toEqual([REPORT_PATH]);
    });

    it('says nothing was reported before the sink reports, and reads no report before the freeze', () => {
        mockSwrStore.set(
            REPORT_PATH,
            report({ events: { byKind: report().events.byKind.map((k) => ({ ...k, count: 0 })), stopped: 0, withdrawn: 0, pending: 0, pendingCap: 1000 } }),
        );
        const view = renderCampaign(sentCampaign());
        expect(document.getElementById('crm-marketing-campaign-results-events-none')).toBeTruthy();
        expect(document.getElementById('crm-marketing-campaign-results-stopped')).toBeNull();
        view.unmount();
        mockSwrPaths.length = 0;
        renderCampaign(detail({ campaign: campaign({ status: 'DRAFT', frozenAt: null }), audience: null }));
        fireEvent.click(screen.getByRole('tab', { name: new RegExp(msg('crm.marketing.campaign.tabSending')) }));
        expect(document.getElementById('crm-marketing-campaign-results')).toBeNull();
        expect(mockSwrPaths).not.toContain(REPORT_PATH);
    });
});
