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
import {
    marketingListPath,
    segmentsPath,
    subscriptionsPath,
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

function renderHub(over: { initial?: MarketingFirstPage; initialPath?: string; marketer?: boolean; liftsSuppressions?: boolean } = {}) {
    const marketer = over.marketer ?? true;
    const initial = over.initial ?? (marketer ? { view: 'lists' as const, items: [list()], nextCursor: null } : { view: 'suppressions' as const, items: [suppression()], nextCursor: null });
    const view = initial.view;
    return render(
        <MarketingClient
            initial={initial}
            initialPath={over.initialPath ?? (view === 'lists' ? LISTS_PATH : STOPS_PATH)}
            initialLocation={{ view, scope: 'current', campaign: null }}
            marketer={marketer}
            liftsSuppressions={over.liftsSuppressions ?? false}
        />,
    );
}

describe('the marketing hub', () => {
    it('shows a marketer the lists read from one path, and moves to another view through its own path and the URL', () => {
        renderHub();
        expect(LISTS_PATH).toBe('/crm/marketing/lists?limit=50');
        expect(within(screen.getByTestId('crm-marketing-lists-table')).getAllByText('Winter newsletter').length).toBeGreaterThan(0);
        expect(new Set(mockSwrPaths)).toEqual(new Set([LISTS_PATH]));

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
