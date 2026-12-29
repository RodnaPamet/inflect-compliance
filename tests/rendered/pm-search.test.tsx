/**
 * Search in the browser (Islestone modules A11c and A11d), in English and Bulgarian:
 *
 *   - the command palette in a workspace that holds the module: a group for
 *     each kind, where a description or a comment matched with a line of it,
 *     the note when only the most recent texts were searched, and Enter to the
 *     item, with the pages from their own route after them; nothing asked for a workspace without the module, below two letters
 *     or under a kind filter; a refusal shows nothing, a failure says so;
 *   - the search page: the form in the address, the groups, the hint, the
 *     empty answer, the cap, the pages;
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
import { withNameHits } from '@/lib/pm/search/rank';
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

const PAGES: SearchHit[] = [
    hit({ type: 'page', id: 'g1', title: 'Billing runbook', subtitle: null, href: '/t/acme/pm/pages/g1', matchedIn: 'body', snippet: 'send the invoice on Friday' }),
];

/** CRM's answer, where the workspace holds it beside this module. */
const CUSTOMERS = [
    { type: 'account', id: 'a1', title: 'Invoice Partners Ltd', subtitle: null, href: '/t/acme/crm/accounts/a1', matchedIn: 'title', snippet: null },
    { type: 'lead', id: 'l1', title: 'Ina Voice', subtitle: 'Voice AD', href: '/t/acme/crm/leads/l1', matchedIn: 'title', snippet: null },
];

let calls: string[] = [];
let moduleAnswer: { status: number; body: unknown };
let pagesAnswer: { status: number; body: unknown };
/** A32g: items and pages by the name of a file attached to them. */
let filesAnswer: { status: number; body: unknown };
let pageFilesAnswer: { status: number; body: unknown };

beforeEach(() => {
    mockLocale = 'en';
    calls = [];
    moduleAnswer = { status: 200, body: answer(HITS) };
    pagesAnswer = { status: 200, body: answer([]) };
    filesAnswer = { status: 200, body: answer([]) };
    pageFilesAnswer = { status: 200, body: answer([]) };
    push.mockClear();
    window.localStorage.clear();
    (global as unknown as { fetch: unknown }).fetch = jest.fn(async (url: string) => {
        calls.push(url);
        if (url.includes('/crm/search/palette')) return { ok: true, status: 200, json: async () => ({ hits: CUSTOMERS, meta: {} }) };
        if (!url.includes('/pm/search')) return { ok: true, status: 200, json: async () => ({ hits: [], meta: { query: '', perTypeCounts: {}, truncated: false, perTypeLimit: 5 } }) };
        const { status, body } = url.includes('/pm/search/pages') ? pagesAnswer : url.includes('/pm/search/files') ? filesAnswer : url.includes('/pm/search/page-files') ? pageFilesAnswer : moduleAnswer;
        return { ok: status === 200, status, json: async () => body };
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
    async function search(value: string, heldModules: GrantedModuleId[] = ['PM'], searchedModules?: GrantedModuleId[]) {
        setPaletteScope({ tenantSlug: 'acme', userId: 'u1', heldModules, ...(searchedModules ? { searchedModules } : {}) });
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
        expect(asked()).toEqual(['/api/t/acme/pm/search?q=invoice', '/api/t/acme/pm/search/pages?q=invoice', '/api/t/acme/pm/search/files?q=invoice', '/api/t/acme/pm/search/page-files?q=invoice']);
        const results = await screen.findByTestId('command-palette-module-PM');
        expect(within(results).getByText('Work items')).toBeInTheDocument();
        expect(within(results).getByText('Projects')).toBeInTheDocument();
        expect(within(results).getByText('In a comment: the invoice is sent')).toBeInTheDocument();
        expect(within(results).queryByRole('note')).toBeNull();
        fireEvent.click(within(results).getByText('Pay the invoice'));
        expect(push).toHaveBeenCalledWith('/t/acme/pm/work-items/WEB-1');
    });

    it('shows the pages after them, and keeps the rest when a person may not read pages', async () => {
        pagesAnswer = { status: 200, body: answer(PAGES) };
        await search('invoice');
        const results = await screen.findByTestId('command-palette-module-PM');
        expect(within(results).getAllByRole('option').map((o) => o.getAttribute('data-href'))).toEqual([...HITS.filter((h) => h.type === 'workItem'), ...HITS.filter((h) => h.type === 'project'), ...PAGES].map((h) => h.href));
        expect(within(results).getByText('Pages')).toBeInTheDocument();
        expect(within(results).getByText('In the page: send the invoice on Friday')).toBeInTheDocument();
        cleanup();
        pagesAnswer = { status: 403, body: {} };
        await search('invoice');
        expect(within(await screen.findByTestId('command-palette-module-PM')).getAllByRole('option')).toHaveLength(HITS.length);
        expect(screen.queryByText('Search failed. Try again in a moment.')).toBeNull();
    });

    it("adds what an attached file's name finds, each record once", async () => {
        const named = (id: string, title: string) => hit({ id, title, subtitle: id.toUpperCase(), href: `/t/acme/pm/work-items/${id}`, matchedIn: 'attachment', snippet: 'invoice-march.pdf' });
        filesAnswer = { status: 200, body: answer([named('w1', 'Pay the invoice'), named('w9', 'Close the month')]) };
        pageFilesAnswer = { status: 200, body: answer(PAGES.map((p) => ({ ...p, matchedIn: 'attachment', snippet: 'invoice.png' }))) };
        await search('invoice');
        const results = await screen.findByTestId('command-palette-module-PM');
        expect(within(results).getAllByText('Pay the invoice')).toHaveLength(1);
        expect(within(results).getByText('Close the month')).toBeInTheDocument();
        expect(within(results).getByText("In a file's name: invoice-march.pdf")).toBeInTheDocument();
        expect(within(results).getByText("In a file's name: invoice.png")).toBeInTheDocument();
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

    it("shows CRM's records beside its own, each module's under its own words, and does not ask CRM for somebody it would refuse", async () => {
        const askedCrm = () => calls.filter((u) => u.includes('/crm/'));
        await search('invoice', ['CRM', 'PM'], ['CRM', 'PM']);
        const crm = within(await screen.findByTestId('command-palette-module-CRM'));
        expect(crm.getAllByRole('option').map((o) => o.getAttribute('data-href'))).toEqual(['/t/acme/crm/accounts/a1', '/t/acme/crm/leads/l1']);
        expect([crm.getByText('Accounts'), crm.getByText('Leads'), crm.getByText('Voice AD')]).toHaveLength(3);
        expect(within(screen.getByTestId('command-palette-module-PM')).getAllByRole('option')).toHaveLength(HITS.length);
        expect(askedCrm()).toEqual(['/api/t/acme/crm/search/palette?q=invoice']);
        cleanup();
        calls = [];
        await search('invoice', ['CRM', 'PM'], ['PM']);
        expect(await screen.findByTestId('command-palette-module-PM')).toBeInTheDocument();
        expect(screen.queryByTestId('command-palette-module-CRM')).toBeNull();
        expect(askedCrm()).toEqual([]);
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
        const { container } = render(<PmSearchView query="invoice" answer={answer(HITS)} pages={null} />);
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
        render(<PmSearchView query="фактура" answer={answer(HITS, { truncated: true, perTypeLimit: 2, contentMatchesBounded: true })} pages={answer([])} />);
        expect(within(screen.getByTestId('pm-search-workItem')).getByText('Показани са най-добрите 2. Стеснете търсенето, за да видите други.')).toBeInTheDocument();
        expect(within(screen.getByTestId('pm-search-project')).queryByText(/Показани са/)).toBeNull();
        expect(screen.getByRole('note')).toBeInTheDocument();
    });

    it('shows pages in a group of their own, with their own note, even when nothing else matched', () => {
        render(<PmSearchView query="invoice" answer={answer([])} pages={answer(PAGES, { contentMatchesBounded: true })} />);
        const pages = within(screen.getByTestId('pm-search-page'));
        expect(pages.getByRole('link', { name: 'Billing runbook' })).toHaveAttribute('href', '/t/acme/pm/pages/g1');
        expect(pages.getByText('In the page: send the invoice on Friday')).toBeInTheDocument();
        expect(pages.getByRole('note')).toHaveTextContent('Page titles are searched in full.');
        expect(screen.queryByTestId('pm-search-empty')).toBeNull();
    });

    it("shows what an attached file's name found with the rest of its kind, in Bulgarian", () => {
        mockLocale = 'bg';
        const byName = answer([hit({ matchedIn: 'attachment', snippet: 'фактура.pdf' }), hit({ id: 'w9', title: 'Приключване', matchedIn: 'attachment', snippet: 'фактура-март.pdf' })]);
        render(<PmSearchView query="фактура" answer={withNameHits(answer(HITS), byName)} pages={null} />);
        const items = within(screen.getByTestId('pm-search-workItem'));
        expect(items.getAllByRole('link').map((a) => a.textContent)).toEqual(['Pay the invoice', 'Accounting', 'Приключване']);
        expect(items.getByText('В името на файл: фактура-март.pdf')).toBeInTheDocument();
    });

    it('hints before a search and says when nothing matched', async () => {
        const { rerender } = render(<PmSearchView query="" answer={null} pages={null} />);
        expect(screen.getByText('Type a word, a phrase in quotes, or a key such as WEB-12.')).toBeInTheDocument();
        rerender(<PmSearchView query="zzz" answer={answer([])} pages={answer([])} />);
        await waitFor(() => expect(screen.getByText('Nothing you can see matches “zzz”.')).toBeInTheDocument());
    });
});

it("a list's note says the matches shown are the most recent ones", () => {
    render(<RecentMatchesNote />);
    expect(screen.getByRole('note')).toHaveTextContent('Titles and keys are searched in full.');
});
