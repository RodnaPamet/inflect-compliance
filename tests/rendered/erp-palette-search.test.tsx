/**
 * ERP in the command palette (#6957), in English and Bulgarian: a group for
 * each kind with links to the records, the line that says more match, and who
 * is asked for: a reader of either desk is, somebody who reads neither is not,
 * because a refused request would write an audit row for every search.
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
    usePathname: () => '/t/acme/erp',
    useRouter: () => ({ push, replace: jest.fn(), back: jest.fn(), forward: jest.fn(), refresh: jest.fn(), prefetch: jest.fn() }),
    useSearchParams: () => new URLSearchParams(),
}));
jest.mock('next-auth/react', () => ({ signOut: jest.fn(), signIn: jest.fn() }));

import { CommandPalette, CommandPaletteProvider, useCommandPalette } from '@/components/command-palette';
import { PaletteScopeBridge } from '@/components/command-palette/PaletteScopeBridge';
import { KeyboardShortcutProvider } from '@/lib/hooks/use-keyboard-shortcut';
import { setPaletteScope } from '@/lib/palette/palette-scope';
import { getPermissionsForRole, type PermissionSet } from '@/lib/permissions';
import type { ModuleSearchAnswer, ModuleSearchHit } from '@/lib/search/module-search';
import { TenantProvider } from '@/lib/tenant-context-provider';
import { makeRequestContext } from '../helpers/make-context';

const hit = (type: string, id: string, title: string, href: string, subtitle: string): ModuleSearchHit => ({ type, id, title, subtitle, href: `/t/acme/erp/${href}`, matchedIn: 'NAME', snippet: null });
const HITS = [
    hit('item', 'i1', 'Hammer drill', 'inventory?open=i1', 'BOR-100'),
    hit('salesOrder', 's1', 'ES-0001', 'sales-orders?order=s1', 'Petrov Ltd'),
    hit('purchaseOrder', 'p1', 'PO-0001', 'purchasing?order=p1', 'Tools GmbH'),
    hit('account', 'a1', '501 Cash', 'ledger/accounts/a1', 'MAIN'),
    hit('asset', 'f1', 'A-12 Van', 'assets/f1?book=b1', 'MAIN'),
];

let calls: string[] = [];
let erpAnswer: ModuleSearchAnswer;

beforeEach(() => {
    mockLocale = 'en';
    calls = [];
    erpAnswer = { hits: HITS, meta: {} };
    push.mockClear();
    window.localStorage.clear();
    (global as unknown as { fetch: unknown }).fetch = jest.fn(async (url: string) => {
        calls.push(url);
        return { ok: true, status: 200, json: async () => (url.includes('/erp/search/quick') ? erpAnswer : { hits: [], meta: {} }) };
    });
});
afterEach(() => {
    cleanup();
    act(() => setPaletteScope(null));
    delete (global as unknown as { fetch?: unknown }).fetch;
});

const editor = getPermissionsForRole('EDITOR');
const desks = (stockroom: boolean, books: boolean): PermissionSet => ({
    ...editor, erp_inventory: { ...editor.erp_inventory, view: stockroom }, erp_accounting: { ...editor.erp_accounting, view: books },
});

function Opened() {
    const { open } = useCommandPalette();
    React.useEffect(() => open(), [open]);
    return null;
}

async function search(appPermissions: PermissionSet = editor, modules: Record<string, boolean> = { erp: true }) {
    const value = {
        userId: 'u1', tenantId: 't1', tenantSlug: 'acme', tenantName: 'Acme', role: 'EDITOR' as const, membershipRole: 'EDITOR' as const,
        permissions: makeRequestContext('EDITOR').permissions, appPermissions, modules: { processCanvas: false, ...modules },
    };
    render(
        <KeyboardShortcutProvider>
            <CommandPaletteProvider>
                <TenantProvider value={value}>
                    <PaletteScopeBridge />
                </TenantProvider>
                <Opened />
                <CommandPalette />
            </CommandPaletteProvider>
        </KeyboardShortcutProvider>,
    );
    fireEvent.change(await screen.findByTestId('command-palette-input'), { target: { value: 'petrov' } });
    // The palette's debounce, and the lazy results' first load.
    await act(async () => {
        await new Promise((r) => setTimeout(r, 450));
    });
}
const asked = () => calls.filter((u) => u.includes('/erp/'));

describe('the command palette', () => {
    it.each([
        ['en', ['Items', 'Sales orders', 'Purchase orders', 'Ledger accounts', 'Fixed assets'], 'Only the first matches of each kind are shown. Type more to narrow them down.'],
        ['bg', ['Артикули', 'Поръчки за продажба', 'Поръчки към доставчици', 'Счетоводни сметки', 'Дълготрайни активи'], 'Показани са само първите съвпадения от всеки вид. Напишете повече, за да ги стесните.'],
    ] as const)('shows each kind with its links, and says when more match (%s)', async (locale, headings, more) => {
        mockLocale = locale;
        erpAnswer = { hits: HITS, meta: { cut: true } };
        await search();
        expect(asked()).toEqual(['/api/t/acme/erp/search/quick?q=petrov']);
        const results = within(await screen.findByTestId('command-palette-module-ERP'));
        for (const heading of headings) expect(results.getByText(heading)).toBeInTheDocument();
        expect(results.getByRole('note')).toHaveTextContent(more);
        // ERP has no search page of its own: every row opens a record.
        expect(results.getAllByRole('option').map((o) => o.getAttribute('data-href'))).toEqual(HITS.map((h) => h.href));
        fireEvent.click(results.getByText('ES-0001'));
        expect(push).toHaveBeenLastCalledWith('/t/acme/erp/sales-orders?order=s1');
    });

    it('says nothing of more when every match is shown', async () => {
        await search();
        expect(within(await screen.findByTestId('command-palette-module-ERP')).queryByRole('note')).toBeNull();
    });

    it.each([['the stockroom', desks(true, false)], ['the books', desks(false, true)]])('asks for a reader of %s alone', async (_desk, permissions) => {
        await search(permissions);
        expect(asked()).toHaveLength(1);
    });

    it('asks nothing for somebody who reads neither desk, and still asks another module', async () => {
        await search(desks(false, false), { erp: true, pm: true });
        expect(asked()).toEqual([]);
        expect(calls.some((u) => u.includes('/pm/search?'))).toBe(true);
    });

    it('asks nothing where the workspace does not hold ERP', async () => {
        await search(getPermissionsForRole('OWNER'), {});
        expect(asked()).toEqual([]);
    });
});
