/**
 * The CRM customer list (Inflect Business P03.2b), rendered.
 *
 *   1. It paints the server's first page at once and names each owner from
 *      the workspace roster; an owner the roster does not hold reads as
 *      "a former member", never as an id.
 *   2. A private account says so in its row.
 *   3. The status filter lives in the URL and is the server's query: the
 *      list reads the CRM API with the status the URL names, so the module
 *      switcher's remembered location brings the same list back.
 *   4. Opening a row goes to the account's profile.
 *   5. "Load more" appends the next page under the first.
 *   6. The "Account" trigger is offered only to somebody who may add one.
 *   7. The list links to the imports only for somebody who holds the import
 *      key (Inflect Business P03.3c).
 */
import * as React from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';

jest.mock('next-intl', () => {
    const en = jest.requireActual('../../messages/en.json') as Record<string, unknown>;
    const resolve = (ns: string, key: string): unknown =>
        `${ns}.${key}`.split('.').reduce<unknown>(
            (o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined),
            en,
        );
    const cache = new Map<string, (key: string, params?: Record<string, unknown>) => string>();
    const make = (ns: string) => {
        const hit = cache.get(ns);
        if (hit) return hit;
        const t = (key: string, params?: Record<string, unknown>) => {
            let v = resolve(ns, key);
            if (typeof v !== 'string') return key;
            if (params)
                for (const [p, val] of Object.entries(params))
                    v = (v as string).replace(new RegExp('\\{' + p + '\\}', 'g'), String(val));
            return v as string;
        };
        cache.set(ns, t);
        return t;
    };
    return { useTranslations: (ns: string) => make(ns), useLocale: () => 'en' };
});

let mockSearch = '';
jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/crm/accounts',
    useSearchParams: () => new URLSearchParams(mockSearch),
}));

jest.mock('@/lib/tenant-context-provider', () => ({
    ...jest.requireActual('@/lib/tenant-context-provider'),
    useTenantContext: () => ({ tenantSlug: 'acme' }),
    useTenantHref: () => (path: string) => `/t/acme${path}`,
    useTenantApiUrl: () => (path: string) => `/api/t/acme${path}`,
}));

jest.mock('@/components/ui/user-combobox', () => ({
    ...jest.requireActual('@/components/ui/user-combobox'),
    useTenantMembers: () => ({ data: [{ id: 'u-ana', name: 'Ana Petrova', email: 'ana@example.test' }] }),
}));

const mockSwrKeys: string[] = [];
jest.mock('@/lib/hooks/use-tenant-swr', () => ({
    useTenantSWR: (path: string | null, options?: { fallbackData?: unknown }) => {
        if (path) mockSwrKeys.push(path);
        return { data: options?.fallbackData, error: undefined, isLoading: false, mutate: jest.fn() };
    },
}));

const mockPush = jest.fn();
jest.mock('@/lib/nav/use-guarded-push', () => ({ useGuardedPush: () => mockPush }));

const mockApiGet = jest.fn();
jest.mock('@/lib/api-client', () => ({
    ...jest.requireActual('@/lib/api-client'),
    apiGet: (...args: unknown[]) => mockApiGet(...args),
}));

jest.mock('@/components/ui/tooltip', () => ({
    __esModule: true,
    Tooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    TooltipProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    InfoTooltip: ({ content }: { content: string }) => <span>{content}</span>,
    DynamicTooltipWrapper: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

import { AccountsClient } from '@/app/t/[tenantSlug]/(app)/crm/accounts/AccountsClient';
import { accountListPath, accountListQuery } from '@/app/t/[tenantSlug]/(app)/crm/accounts/filter-defs';
import type { CrmAccountRow, CrmPage } from '@/app/t/[tenantSlug]/(app)/crm/_shared/crm-ui';

function account(over: Partial<CrmAccountRow>): CrmAccountRow {
    return {
        id: 'acc-1',
        name: 'Sofia Bakery Ltd',
        status: 'CUSTOMER',
        visibility: 'TEAM',
        ownerUserId: 'u-ana',
        source: 'MANUAL',
        version: 1,
        createdAt: '2026-12-01T10:00:00.000Z',
        updatedAt: '2026-12-02T10:00:00.000Z',
        ...over,
    };
}

const FIRST: CrmPage<CrmAccountRow> = {
    items: [
        account({}),
        account({ id: 'acc-2', name: 'Пловдив Транс ООД', status: 'PROSPECT', visibility: 'PRIVATE', ownerUserId: 'u-gone' }),
    ],
    nextCursor: null,
};

function renderList(opts: { search?: string; page?: CrmPage<CrmAccountRow>; mayCreate?: boolean; mayImport?: boolean } = {}) {
    mockSearch = opts.search ?? '';
    // The filter context reads the address bar itself.
    window.history.replaceState({}, '', `/t/acme/crm/accounts${mockSearch ? `?${mockSearch}` : ''}`);
    const params = new URLSearchParams(mockSearch);
    const query = accountListQuery({ status: params.get('status'), q: params.get('q') });
    const initialFilters: Record<string, string> = query.status ? { status: query.status } : {};
    return render(
        <AccountsClient
            initial={opts.page ?? FIRST}
            initialPath={accountListPath(query)}
            initialFilters={initialFilters}
            mayCreate={opts.mayCreate ?? true}
            mayImport={opts.mayImport ?? false}
        />,
    );
}

function table() {
    return within(screen.getByTestId('crm-accounts-table'));
}

beforeEach(() => {
    mockSwrKeys.length = 0;
    mockPush.mockReset();
    mockApiGet.mockReset();
});

describe('the CRM customer list', () => {
    it("paints the server's first page, naming each owner from the roster", () => {
        renderList();
        expect(table().getByText('Sofia Bakery Ltd')).toBeInTheDocument();
        expect(table().getByText('Пловдив Транс ООД')).toBeInTheDocument();
        expect(table().getByText('Ana Petrova')).toBeInTheDocument();
        // An owner the roster does not hold is "a former member", never the id.
        expect(table().getByText('A former member')).toBeInTheDocument();
        expect(table().queryByText('u-gone')).toBeNull();
    });

    it('marks a private account in its row, and only that one', () => {
        renderList();
        expect(table().getAllByText('Private')).toHaveLength(1);
    });

    it('reads the CRM API with the status the URL names', () => {
        renderList({ search: 'status=CUSTOMER' });
        expect(mockSwrKeys).toContain(accountListPath({ status: 'CUSTOMER' }));
        expect(mockSwrKeys).not.toContain(accountListPath({}));
    });

    it("opens a row on the account's profile", () => {
        renderList();
        fireEvent.click(table().getByText('Sofia Bakery Ltd'));
        expect(mockPush).toHaveBeenCalledWith('/t/acme/crm/accounts/acc-1');
    });

    it('appends the next page under the first', async () => {
        mockApiGet.mockResolvedValue({ items: [account({ id: 'acc-3', name: 'Varna Fish Market' })], nextCursor: null });
        renderList({ page: { items: FIRST.items, nextCursor: 'cursor-2' } });
        expect(table().queryByText('Varna Fish Market')).toBeNull();
        await act(async () => {
            fireEvent.click(screen.getByText('Load more'));
        });
        expect(mockApiGet).toHaveBeenCalledWith(`/api/t/acme${accountListPath({}, 'cursor-2')}`);
        expect(table().getByText('Varna Fish Market')).toBeInTheDocument();
        expect(table().getByText('Sofia Bakery Ltd')).toBeInTheDocument();
    });

    it('offers the Account trigger only to somebody who may add one', () => {
        const { unmount } = renderList({ mayCreate: true });
        expect(document.getElementById('crm-account-new')).not.toBeNull();
        unmount();
        renderList({ mayCreate: false });
        expect(document.getElementById('crm-account-new')).toBeNull();
        expect(table().getByText('Sofia Bakery Ltd')).toBeInTheDocument();
    });

    it('links to the imports only for somebody who holds the import key', () => {
        const { unmount } = renderList({ mayImport: false });
        expect(document.getElementById('crm-account-imports')).toBeNull();
        unmount();
        renderList({ mayImport: true, mayCreate: false });
        const link = document.getElementById('crm-account-imports');
        expect(link?.getAttribute('href')).toBe('/t/acme/crm/imports');
        expect(document.getElementById('crm-account-new')).toBeNull();
    });
});
