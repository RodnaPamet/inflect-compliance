/**
 * CRM in the command palette (#6957), in English and Bulgarian: a group for
 * each kind with links to the records, the row that opens CRM's own search
 * page when more match, a record with no name, and no request at all for
 * somebody who may not read CRM: a refused one would write an audit row for
 * every search they type. The CRM search page lists deals beside the rest.
 *
 * Whose palette it is comes from `PaletteScopeBridge` over real permission
 * sets, as the workspace layout publishes it.
 */
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import React from 'react';

let mockLocale: 'en' | 'bg' = 'en';
jest.mock('next-intl', () => jest.requireActual('../helpers/pm-intl-mock').pmIntlMock(() => mockLocale));
const push = jest.fn();
jest.mock('next/navigation', () => ({
    usePathname: () => '/t/acme/crm',
    useRouter: () => ({ push, replace: jest.fn(), back: jest.fn(), forward: jest.fn(), refresh: jest.fn(), prefetch: jest.fn() }),
    useSearchParams: () => new URLSearchParams(),
}));
jest.mock('next-auth/react', () => ({ signOut: jest.fn(), signIn: jest.fn() }));

import { CommandPalette, CommandPaletteProvider, useCommandPalette } from '@/components/command-palette';
import { PaletteScopeBridge } from '@/components/command-palette/PaletteScopeBridge';
import { CrmSearchClient } from '@/app/t/[tenantSlug]/(app)/crm/search/CrmSearchClient';
import type { CrmSearchResult } from '@/app-layer/usecases/crm/search';
import { KeyboardShortcutProvider } from '@/lib/hooks/use-keyboard-shortcut';
import { setPaletteScope } from '@/lib/palette/palette-scope';
import { getPermissionsForRole, type PermissionSet } from '@/lib/permissions';
import type { ModuleSearchAnswer, ModuleSearchHit } from '@/lib/search/module-search';
import { TenantProvider, type TenantContextValue } from '@/lib/tenant-context-provider';
import { makeRequestContext } from '../helpers/make-context';

const hit = (type: string, id: string, title: string, href: string, subtitle: string | null = null): ModuleSearchHit => ({ type, id, title, subtitle, href: `/t/acme/crm/${href}`, matchedIn: 'NAME', snippet: null });
const HITS = [
    hit('account', 'a1', 'Petrov Ltd', 'accounts/a1'),
    hit('person', 'p1', 'Maria Petrova', 'people/p1'),
    hit('lead', 'l1', '', 'leads/l1'),
    hit('deal', 'd1', 'Yearly support', 'deals?deal=d1', 'Petrov Ltd'),
];
const MORE = '/t/acme/crm/search?q=petrov';

let calls: string[] = [];
let crmAnswer: ModuleSearchAnswer;

beforeEach(() => {
    mockLocale = 'en';
    calls = [];
    crmAnswer = { hits: HITS, meta: {} };
    push.mockClear();
    window.localStorage.clear();
    (global as unknown as { fetch: unknown }).fetch = jest.fn(async (url: string) => {
        calls.push(url);
        const body = url.includes('/crm/search/quick') ? crmAnswer : { hits: [], meta: {} };
        return { ok: true, status: 200, json: async () => body };
    });
});
afterEach(() => {
    cleanup();
    act(() => setPaletteScope(null));
    delete (global as unknown as { fetch?: unknown }).fetch;
});

function tenant(appPermissions: PermissionSet, modules: Record<string, boolean>): TenantContextValue {
    return {
        userId: 'u1',
        tenantId: 't1',
        tenantSlug: 'acme',
        tenantName: 'Acme',
        role: 'EDITOR',
        membershipRole: 'EDITOR',
        permissions: makeRequestContext('EDITOR').permissions,
        appPermissions,
        modules: { processCanvas: false, ...modules },
    };
}

function Opened() {
    const { open } = useCommandPalette();
    React.useEffect(() => open(), [open]);
    return null;
}

async function search(value: string, permissions = getPermissionsForRole('EDITOR'), modules: Record<string, boolean> = { crm: true }) {
    render(
        <KeyboardShortcutProvider>
            <CommandPaletteProvider>
                <TenantProvider value={tenant(permissions, modules)}>
                    <PaletteScopeBridge />
                </TenantProvider>
                <Opened />
                <CommandPalette />
            </CommandPaletteProvider>
        </KeyboardShortcutProvider>,
    );
    fireEvent.change(await screen.findByTestId('command-palette-input'), { target: { value } });
    // The palette's debounce, and the lazy results' first load.
    await act(async () => {
        await new Promise((r) => setTimeout(r, 450));
    });
}
const asked = () => calls.filter((u) => u.includes('/crm/'));

describe('the command palette', () => {
    it.each([
        ['en', ['Customers', 'Contacts', 'Leads', 'Deals'], 'No name', 'More results in CRM'],
        ['bg', ['Клиенти', 'Контакти', 'Запитвания', 'Сделки'], 'Без име', 'Още резултати в CRM'],
    ] as const)('shows each kind with its links, and the way to more (%s)', async (locale, headings, noName, more) => {
        mockLocale = locale;
        crmAnswer = { hits: HITS, meta: { moreHref: MORE } };
        await search('petrov');
        expect(asked()).toEqual(['/api/t/acme/crm/search/quick?q=petrov']);
        const results = within(await screen.findByTestId('command-palette-module-CRM'));
        for (const heading of headings) expect(results.getByText(heading)).toBeInTheDocument();
        expect(results.getByText(noName)).toBeInTheDocument();
        expect(results.getAllByRole('option').map((o) => o.getAttribute('data-href'))).toEqual([...HITS.map((h) => h.href), MORE]);
        fireEvent.click(results.getByText('Yearly support'));
        expect(push).toHaveBeenLastCalledWith('/t/acme/crm/deals?deal=d1');
        cleanup();
        await search('petrov');
        fireEvent.click(within(await screen.findByTestId('command-palette-module-CRM')).getByText(more));
        expect(push).toHaveBeenLastCalledWith(MORE);
    });

    it('offers no way to more when every match is shown', async () => {
        await search('petrov');
        await screen.findByTestId('command-palette-module-CRM');
        expect(screen.queryByTestId('command-palette-more-CRM')).toBeNull();
    });

    it('asks nothing for somebody who may not read CRM, and still asks another module', async () => {
        await search('petrov', getPermissionsForRole('AUDITOR'), { crm: true, pm: true });
        expect(asked()).toEqual([]);
        expect(calls.some((u) => u.includes('/pm/search?'))).toBe(true);
        cleanup();
        // The warehouse: fulfilment alone, through a custom role.
        const editor = getPermissionsForRole('EDITOR');
        await search('petrov', { ...editor, crm: { ...editor.crm, view: false, fulfilment: true } });
        expect(asked()).toEqual([]);
        expect(screen.getByText('No results found')).toBeInTheDocument();
    });

    it('asks nothing where the workspace does not hold CRM', async () => {
        await search('petrov', getPermissionsForRole('OWNER'), {});
        expect(asked()).toEqual([]);
    });
});

describe('the CRM search page', () => {
    const none = { accounts: [], people: [], leads: [], truncated: { accounts: false, people: false, leads: false, deals: true } };
    const result: CrmSearchResult = { query: 'support', ...none, deals: [{ id: 'd1', title: 'Yearly support', subtitle: 'Petrov Ltd', status: 'WON', basis: ['NAME'] }] };

    it.each([
        ['en', 'Deals', 'Won'],
        ['bg', 'Сделки', 'Спечелена'],
    ] as const)('lists deals with their account and outcome, opened beside the deal list (%s)', (locale, heading, won) => {
        mockLocale = locale;
        render(
            <TenantProvider value={tenant(getPermissionsForRole('EDITOR'), { crm: true })}>
                <CrmSearchClient query="support" result={result} />
            </TenantProvider>,
        );
        const group = within(screen.getByTestId('crm-search-deals'));
        expect(group.getByRole('heading')).toHaveTextContent(`${heading} (1+)`);
        expect(group.getByRole('link', { name: 'Yearly support' })).toHaveAttribute('href', '/t/acme/crm/deals?deal=d1');
        expect(group.getByText('Petrov Ltd')).toBeInTheDocument();
        expect(group.getByText(won)).toBeInTheDocument();
        expect(document.getElementById('crm-search-truncated')).not.toBeNull();
        expect(screen.queryByTestId('crm-search-empty')).toBeNull();
    });
});
