/**
 * Finance's accounting links page (Inflect Business P07.2b), rendered over
 * the synthetic test company's first page of customers: one already linked,
 * one with a record that looks like it, one with nothing.
 *
 *   1. A suggestion is only offered: confirming it opens the link dialog with
 *      the record and the book's id filled in, which reads the record's
 *      current link before it sends. A lost answer is sent again under the
 *      SAME command id (the server replays the first result); the lists read
 *      again after the answer.
 *   2. A link changed meanwhile is shown as it is now, and the next attempt
 *      names it, under a new command id.
 *   3. Unlinking asks first, then sends the link on screen with no id.
 *   4. A book this deployment cannot reach says so; it never reads as empty.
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
    usePathname: () => '/t/acme/crm/finance/accounting',
    useSearchParams: () => new URLSearchParams(''),
}));

jest.mock('@/lib/tenant-context-provider', () => {
    const context = { tenantSlug: 'acme', userId: 'u-ana' };
    const href = (path: string) => `/t/acme${path}`;
    const apiUrl = (path: string) => `/api/t/acme${path}`;
    return {
        ...jest.requireActual('@/lib/tenant-context-provider'),
        useTenantContext: () => context,
        useTenantHref: () => href,
        useTenantApiUrl: () => apiUrl,
    };
});

/** What a read of a path returns (else its fallback), and every path read again. */
const mockSwrStore = new Map<string, unknown>();
const mockRereads: string[] = [];
jest.mock('@/lib/hooks/use-tenant-swr', () => {
    const { useReducer } = jest.requireActual('react') as typeof import('react');
    return {
        useTenantSWR: (path: string | null, opts?: { fallbackData?: unknown }) => {
            const [, reread] = useReducer((n: number) => n + 1, 0);
            return {
                data: path && mockSwrStore.has(path) ? mockSwrStore.get(path) : opts?.fallbackData,
                error: undefined,
                isLoading: false,
                isValidating: false,
                mutate: () => {
                    if (path) mockRereads.push(path);
                    reread();
                    return Promise.resolve();
                },
            };
        },
    };
});

// The record picker is the shared async combobox, tested there: here it shows what is chosen.
jest.mock('@/components/ui/async-combobox', () => ({
    AsyncCombobox: ({ id, value, initialOptions }: { id: string; value: string | null; initialOptions?: Array<{ value: string; label: string }> }) => (
        <span data-testid={id}>{initialOptions?.find((o) => o.value === value)?.label ?? value ?? '—'}</span>
    ),
}));

jest.mock('@/components/ui/tooltip', () => ({
    __esModule: true,
    Tooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    TooltipProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    InfoTooltip: ({ content }: { content: string }) => <span>{content}</span>,
    DynamicTooltipWrapper: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

import { AccountingLinksClient } from '@/app/t/[tenantSlug]/(app)/crm/finance/accounting/AccountingLinksClient';
import {
    bookPagePath,
    linkListPath,
    type BookConnectionWire,
    type BookPageWire,
    type LinkPage,
    type LinkWire,
} from '@/app/t/[tenantSlug]/(app)/crm/finance/accounting/accounting-links-ui';

const CONNECTION: BookConnectionWire = {
    id: 'conn-1',
    provider: 'FIXTURE',
    connectionLabel: 'Test book',
    writesEnabled: false,
    disabledAt: null,
    capability: null,
    linkCounts: { customers: 1, items: 0 },
    version: 1,
    createdAt: '2026-12-14T08:00:00.000Z',
    updatedAt: '2026-12-14T08:00:00.000Z',
} as unknown as BookConnectionWire;

function link(id: string, localId: string, localLabel: string, externalId: string): LinkWire {
    return {
        id,
        kind: 'CUSTOMER',
        connectionId: 'conn-1',
        localId,
        localLabel,
        externalId,
        linkBasis: 'PROVIDER_CHECKED',
        state: 'EFFECTIVE',
        linkedByUserId: 'u-ana',
        linkedAt: '2026-12-14T09:00:00.000Z',
        retiredAt: null,
        retireReasonCode: null,
    } as unknown as LinkWire;
}

const LINKED = link('link-1', 'acc-1', 'Acme Ltd', '1001');

const BOOK: BookPageWire = {
    kind: 'CUSTOMER',
    failure: null,
    records: [
        { externalId: '1001', label: 'ACME LTD', companyNumber: '204000001', unitLabel: null, linked: { linkId: 'link-1', localId: 'acc-1', localLabel: 'Acme Ltd' }, suggestion: null },
        {
            externalId: '1002',
            label: 'Beta OOD',
            companyNumber: '204000002',
            unitLabel: null,
            linked: null,
            suggestion: { localId: 'acc-2', localLabel: 'Beta', basis: 'COMPANY_NUMBER' },
        },
        { externalId: '1003', label: null, companyNumber: null, unitLabel: null, linked: null, suggestion: null },
    ],
    page: 1,
    nextPage: null,
    lastPage: 1,
} as unknown as BookPageWire;

const LINKS: LinkPage = { links: [LINKED], nextCursor: null };

function jsonResponse(status: number, body: unknown) {
    return { ok: status >= 200 && status < 300, status, json: async () => body } as unknown as Response;
}

const COMMAND_URL = '/api/t/acme/crm/finance/accounting/conn-1/links';
const currentOf = (localId: string) => `/api/t/acme${linkListPath('conn-1', 'CUSTOMER', { localId })}`;

const originalFetch = global.fetch;
let fetchMock: jest.Mock;
/** What one record's current link reads as. */
let currentLinks: Map<string, LinkWire | null>;
/** The answers the link route gives, in order. */
let commandAnswers: Array<() => Promise<Response>>;
const commands = () =>
    (fetchMock.mock.calls as Array<[string, RequestInit]>)
        .filter(([u, init]) => u === COMMAND_URL && init?.method === 'POST')
        .map(([, init]) => JSON.parse(String(init.body)));

beforeEach(() => {
    mockSwrStore.clear();
    mockRereads.length = 0;
    currentLinks = new Map();
    commandAnswers = [];
    fetchMock = jest.fn(async (url: string, init?: RequestInit) => {
        if (url === COMMAND_URL && init?.method === 'POST') {
            const next = commandAnswers.shift();
            if (!next) throw new Error('no link answer left');
            return next();
        }
        const asked = new URL(url, 'https://x.test');
        const localId = asked.searchParams.get('localId');
        if (asked.pathname === '/api/t/acme/crm/finance/accounting/conn-1/links' && localId) {
            const current = currentLinks.get(localId) ?? null;
            return jsonResponse(200, { links: current ? [current] : [], nextCursor: null });
        }
        throw new Error(`unexpected request ${url}`);
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    window.history.replaceState(null, '', '/t/acme/crm/finance/accounting');
});

afterAll(() => {
    global.fetch = originalFetch;
});

function renderPage(book: BookPageWire = BOOK) {
    return render(
        <AccountingLinksClient
            connections={[CONNECTION]}
            initial={{ connectionId: 'conn-1', kind: 'CUSTOMER', book, links: LINKS }}
            initialKind="CUSTOMER"
        />,
    );
}

async function flush() {
    await act(async () => {
        await new Promise((r) => setTimeout(r, 0));
    });
}

describe('finance’s accounting links', () => {
    it('shows what each book record is linked to, and only offers a suggestion', () => {
        renderPage();
        const rows = within(document.getElementById('crm-accounting-book')!).getAllByRole('listitem');
        expect(rows).toHaveLength(3);
        expect(rows[0].textContent).toContain('Linked to Acme Ltd');
        expect(rows[1].textContent).toContain('Same company number as Beta');
        expect(within(rows[1]).getByRole('button', { name: 'Link to suggestion' })).toBeTruthy();
        expect(rows[2].textContent).toContain('No name in the book');
        expect(within(rows[2]).getByRole('button', { name: 'Link' })).toBeTruthy();
        // Nothing was sent by showing a suggestion.
        expect(commands()).toEqual([]);
    });

    it('confirms a suggestion with the record’s current link, and sends a lost answer again under the same command id', async () => {
        renderPage();
        fireEvent.click(screen.getByRole('button', { name: 'Link to suggestion' }));
        await flush();
        const dialog = screen.getByRole('dialog');
        expect(within(dialog).getByTestId('crm-accounting-link-record').textContent).toBe('Beta');
        expect((within(dialog).getByLabelText(/Id in the book/) as HTMLInputElement).value).toBe('1002');
        expect(fetchMock.mock.calls.map(([u]) => u)).toContain(currentOf('acc-2'));

        commandAnswers.push(() => Promise.reject(new TypeError('network')));
        fireEvent.click(within(dialog).getByRole('button', { name: 'Link record' }));
        await flush();
        expect(within(dialog).getByRole('alert').textContent).toBe('The change was not saved. Try again.');

        const linked = { ...link('link-2', 'acc-2', 'Beta', '1002') };
        commandAnswers.push(async () => jsonResponse(200, { outcome: 'LINKED', link: linked, retired: null, replayed: true }));
        fireEvent.click(within(dialog).getByRole('button', { name: 'Link record' }));
        await flush();

        const [first, second] = commands();
        expect(first).toEqual({ kind: 'CUSTOMER', localId: 'acc-2', externalId: '1002', expectedLinkId: null, commandId: first.commandId });
        expect(second.commandId).toBe(first.commandId);
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(document.getElementById('crm-accounting-links-notice')!.textContent).toBe('Linked to book id 1002.');
        expect(mockRereads).toEqual(expect.arrayContaining([bookPagePath('conn-1', 'CUSTOMER', 1), linkListPath('conn-1', 'CUSTOMER')]));
    });

    it('shows a link changed meanwhile, and the next attempt names it under a new command id', async () => {
        renderPage();
        // The header's Link (a book row's Link carries the same name).
        fireEvent.click(document.getElementById('crm-accounting-link-add')!);
        await flush();
        const dialog = screen.getByRole('dialog');
        // No record yet: the dialog asks for one before it sends anything.
        fireEvent.click(within(dialog).getByRole('button', { name: 'Link record' }));
        await flush();
        expect(within(dialog).getByRole('alert').textContent).toBe('Choose a customer.');
        expect(commands()).toEqual([]);
        fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));

        // Replace Acme's link from the linked list: its link is read, then changed meanwhile.
        currentLinks.set('acc-1', LINKED);
        fireEvent.click(document.getElementById('crm-accounting-linked-replace-link-1')!);
        await flush();
        const replace = screen.getByRole('dialog');
        expect(document.getElementById('crm-accounting-link-current')!.textContent).toBe('Replaces the link to book id 1001.');
        fireEvent.change(within(replace).getByLabelText(/Id in the book/), { target: { value: '1003' } });
        const now = link('link-9', 'acc-1', 'Acme Ltd', '1009');
        commandAnswers.push(async () =>
            jsonResponse(409, { error: { message: 'The link was changed meanwhile. Reload it and try again.', details: { reason: 'CRM_ACCOUNTING_LINK_CHANGED', current: now } } }),
        );
        fireEvent.click(within(replace).getByRole('button', { name: 'Link record' }));
        await flush();
        expect(document.getElementById('crm-accounting-link-warning')!.textContent).toContain('changed meanwhile');
        expect(document.getElementById('crm-accounting-link-current')!.textContent).toBe('Replaces the link to book id 1009.');

        commandAnswers.push(async () => jsonResponse(200, { outcome: 'LINKED', link: link('link-10', 'acc-1', 'Acme Ltd', '1003'), retired: now, replayed: false }));
        fireEvent.click(within(replace).getByRole('button', { name: 'Link record' }));
        await flush();
        const [first, second] = commands();
        expect(first.expectedLinkId).toBe('link-1');
        expect(second.expectedLinkId).toBe('link-9');
        expect(second.commandId).not.toBe(first.commandId);
    });

    it('asks before unlinking, then sends the link on screen with no id', async () => {
        renderPage();
        fireEvent.click(document.getElementById('crm-accounting-linked-unlink-link-1')!);
        await flush();
        const confirm = screen.getByRole('dialog');
        expect(confirm.textContent).toContain('Acme Ltd stops pointing at book id 1001.');
        expect(commands()).toEqual([]);
        commandAnswers.push(async () => jsonResponse(200, { outcome: 'UNLINKED', link: null, retired: LINKED, replayed: false }));
        fireEvent.click(within(confirm).getByRole('button', { name: 'Unlink record' }));
        await flush();
        const [sent] = commands();
        expect(sent).toEqual({ kind: 'CUSTOMER', localId: 'acc-1', externalId: null, expectedLinkId: 'link-1', commandId: sent.commandId });
        expect(document.getElementById('crm-accounting-links-notice')!.textContent).toBe('Unlinked book id 1001.');
    });

    it('says a book it cannot reach is not contacted, never that it is empty', () => {
        renderPage({ ...BOOK, failure: 'NOT_REACHABLE', records: [], page: 1, nextPage: null, lastPage: null } as unknown as BookPageWire);
        expect(document.getElementById('crm-accounting-book-failure')!.textContent).toContain('Inflect does not contact this book yet');
        expect(document.getElementById('crm-accounting-book-empty')).toBeNull();
        // The links already made still show, and a record can still be linked by its id.
        expect(document.getElementById('crm-accounting-linked')!.textContent).toContain('Acme Ltd');
        expect(document.getElementById('crm-accounting-link-add')).toBeTruthy();
    });

    it('offers nothing to link without a connection in use', () => {
        render(<AccountingLinksClient connections={[]} initial={null} initialKind="CUSTOMER" />);
        expect(screen.getByText('No accounting connection yet')).toBeTruthy();
        expect(document.getElementById('crm-accounting-link-add')).toBeNull();
    });
});
