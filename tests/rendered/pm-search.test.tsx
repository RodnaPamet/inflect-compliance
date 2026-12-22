/**
 * Search in the browser (Islestone module A11c), in English and Bulgarian:
 *
 *   - the command palette in a workspace that holds the module: a group for
 *     each kind, where a description or a comment matched with a line of it,
 *     the note when only the most recent texts were searched, and Enter to the
 *     item; nothing asked for a workspace without the module, below two letters
 *     or under a kind filter; a refusal shows nothing, a failure says so;
 *   - the search page: the form in the address, the groups, the hint, the
 *     empty answer, the cap;
 *   - a work-item list whose `q` was bounded says so.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import React from 'react';

let mockLocale: 'en' | 'bg' = 'en';
jest.mock('next-intl', () => jest.requireActual('../helpers/pm-intl-mock').pmIntlMock(() => mockLocale));
const push = jest.fn();
jest.mock('next/navigation', () => ({
    usePathname: () => '/t/acme/pm',
    useRouter: () => ({ push, replace: jest.fn(), back: jest.fn(), forward: jest.fn(), refresh: jest.fn(), prefetch: jest.fn() }),
    useSearchParams: () => new URLSearchParams(),
}));
jest.mock('next-auth/react', () => ({ signOut: jest.fn(), signIn: jest.fn() }));
jest.mock('@/lib/tenant-context-provider', () => ({
    ...jest.requireActual('@/lib/tenant-context-provider'),
    useTenantHref: () => (p: string) => `/t/acme${p}`,
}));

import { CommandPalette, CommandPaletteProvider, useCommandPalette } from '@/components/command-palette';
import { PmSearchView } from '@/components/pm/search/PmSearchView';
import { RecentMatchesNote } from '@/components/pm/work-items/RecentMatchesNote';
import { KeyboardShortcutProvider } from '@/lib/hooks/use-keyboard-shortcut';
import type { GrantedModuleId } from '@/lib/modules/gate';
import { setPaletteScope } from '@/lib/palette/palette-scope';
import type { SearchHit, SearchResponse } from '@/lib/pm/search/types';

const hit = (over: Partial<SearchHit>): SearchHit => ({
    type: 'workItem',
    id: 'w1',
    title: 'Pay the invoice',
    subtitle: 'WEB-1',
    href: '/t/acme/pm/work-items/WEB-1',
    score: 30,
    matchedIn: 'title',
    snippet: null,
    ...over,
});
const HITS: SearchHit[] = [
    hit({}),
    hit({ type: 'project', id: 'p1', title: 'Invoices', subtitle: 'INV', href: '/t/acme/pm/projects/INV' }),
    hit({ id: 'w2', title: 'Accounting', subtitle: 'WEB-2', href: '/t/acme/pm/work-items/WEB-2', matchedIn: 'comment', snippet: 'the invoice is sent' }),
];
const answer = (hits: SearchHit[], meta: Partial<SearchResponse['meta']> = {}): SearchResponse => ({
    hits,
    meta: { query: 'invoice', perTypeCounts: { workItem: 2, project: 1 }, truncated: false, perTypeLimit: 5, contentMatchesBounded: false, ...meta },
});

let calls: string[] = [];
let moduleAnswer: { status: number; body: unknown };

beforeEach(() => {
    mockLocale = 'en';
    calls = [];
    moduleAnswer = { status: 200, body: answer(HITS) };
    push.mockClear();
    window.localStorage.clear();
    (global as unknown as { fetch: unknown }).fetch = jest.fn(async (url: string) => {
        calls.push(url);
        if (!url.includes('/pm/search')) return { ok: true, status: 200, json: async () => ({ hits: [], meta: { query: '', perTypeCounts: {}, truncated: false, perTypeLimit: 5 } }) };
        return { ok: moduleAnswer.status === 200, status: moduleAnswer.status, json: async () => moduleAnswer.body };
    });
});

afterEach(() => {
    act(() => setPaletteScope(null));
    cleanup();
    delete (global as unknown as { fetch?: unknown }).fetch;
});

describe('the command palette', () => {
    function Opened() {
        const { open } = useCommandPalette();
        React.useEffect(() => open(), [open]);
        return null;
    }
    async function search(value: string, heldModules: GrantedModuleId[] = ['PM']) {
        setPaletteScope({ tenantSlug: 'acme', userId: 'u1', heldModules });
        render(
            <KeyboardShortcutProvider>
                <CommandPaletteProvider>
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
    const asked = () => calls.filter((u) => u.includes('/pm/'));

    it("groups the module's hits by kind and says where a text matched", async () => {
        await search('invoice');
        expect(asked()).toEqual(['/api/t/acme/pm/search?q=invoice']);
        const results = await screen.findByTestId('command-palette-module-PM');
        expect(within(results).getByText('Work items')).toBeInTheDocument();
        expect(within(results).getByText('Projects')).toBeInTheDocument();
        expect(within(results).getByText('In a comment: the invoice is sent')).toBeInTheDocument();
        expect(within(results).queryByRole('note')).toBeNull();
        fireEvent.click(within(results).getByText('Pay the invoice'));
        expect(push).toHaveBeenCalledWith('/t/acme/pm/work-items/WEB-1');
    });

    it('says when only the most recent texts were searched, in Bulgarian too', async () => {
        mockLocale = 'bg';
        moduleAnswer = { status: 200, body: answer(HITS, { contentMatchesBounded: true }) };
        await search('invoice');
        const results = await screen.findByTestId('command-palette-module-PM');
        expect(within(results).getByText('Работни елементи')).toBeInTheDocument();
        expect(within(results).getByText('В коментар: the invoice is sent')).toBeInTheDocument();
        expect(within(results).getByRole('note')).toHaveTextContent('показани са най-добрите от най-скорошните');
    });

    it('asks nothing where the workspace does not hold the module, or for one letter', async () => {
        await search('invoice', ['CRM']);
        cleanup();
        await search('i');
        expect(asked()).toEqual([]);
    });

    it('shows nothing from a module that refuses the person, and says so when it failed', async () => {
        moduleAnswer = { status: 403, body: {} };
        await search('invoice');
        expect(screen.getByText('No results found')).toBeInTheDocument();
        cleanup();
        moduleAnswer = { status: 500, body: {} };
        await search('invoice');
        expect(screen.getByText('Search failed. Try again in a moment.')).toBeInTheDocument();
    });
});

describe('the search page', () => {
    it('puts the query in the address and groups the results, each saying where it matched', () => {
        const { container } = render(<PmSearchView query="invoice" answer={answer(HITS)} />);
        const form = container.querySelector('form')!;
        expect([form.getAttribute('method'), form.getAttribute('action')]).toEqual(['get', '/t/acme/pm/search']);
        expect(screen.getByLabelText('Words, a phrase in quotes, or a key')).toHaveValue('invoice');
        expect(within(screen.getByTestId('pm-search-project')).getByRole('link', { name: 'Invoices' })).toHaveAttribute('href', '/t/acme/pm/projects/INV');
        const items = within(screen.getByTestId('pm-search-workItem'));
        expect(items.getAllByRole('link').map((a) => a.textContent)).toEqual(['Pay the invoice', 'Accounting']);
        expect(items.getByText('In a comment: the invoice is sent')).toBeInTheDocument();
        expect(screen.queryByRole('note')).toBeNull();
    });

    it('says when a kind is capped and when only recent texts were searched, in Bulgarian', () => {
        mockLocale = 'bg';
        render(<PmSearchView query="фактура" answer={answer(HITS, { truncated: true, perTypeLimit: 2, contentMatchesBounded: true })} />);
        expect(within(screen.getByTestId('pm-search-workItem')).getByText('Показани са най-добрите 2. Стеснете търсенето, за да видите други.')).toBeInTheDocument();
        expect(within(screen.getByTestId('pm-search-project')).queryByText(/Показани са/)).toBeNull();
        expect(screen.getByRole('note')).toBeInTheDocument();
    });

    it('hints before a search and says when nothing matched', async () => {
        const { rerender } = render(<PmSearchView query="" answer={null} />);
        expect(screen.getByText('Type a word, a phrase in quotes, or a key such as WEB-12.')).toBeInTheDocument();
        rerender(<PmSearchView query="zzz" answer={answer([])} />);
        await waitFor(() => expect(screen.getByText('Nothing you can see matches “zzz”.')).toBeInTheDocument());
    });
});

it("a list's note says the matches shown are the most recent ones", () => {
    render(<RecentMatchesNote />);
    expect(screen.getByRole('note')).toHaveTextContent('Titles and keys are searched in full.');
});
