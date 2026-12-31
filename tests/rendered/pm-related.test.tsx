/**
 * What is related in meaning, in the browser (Islestone module 6.5c), in English
 * and Bulgarian:
 *
 *   - on the search page, after what the words found: asked for once the page is
 *     there, only what is not on it yet, in a group that says these are related
 *     and not found; told to a screen reader when it comes; and nothing at all,
 *     no request either, where the deployment has not opened it;
 *   - on a work item: what is near, or that nothing is, or that the search did
 *     not answer, with a way to ask again that keeps the focus;
 *   - never an error, a slow or refused answer takes nothing from the page.
 */
import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { axe } from 'jest-axe';
import * as React from 'react';
import { SWRConfig, useSWRConfig } from 'swr';

let mockLocale: 'en' | 'bg' = 'en';
jest.mock('next-intl', () => jest.requireActual('../helpers/pm-intl-mock').pmIntlMock(() => mockLocale));
jest.mock('@/lib/tenant-context-provider', () => ({
    ...jest.requireActual('@/lib/tenant-context-provider'),
    useTenantHref: () => (p: string) => `/t/acme${p}`,
    useTenantApiUrl: () => (p: string) => `/api/t/acme${p}`,
}));

// The group's own chunk, loaded at once.
jest.mock('next/dynamic', () => (load: () => Promise<React.ComponentType>) => {
    const Lazy = React.lazy(async () => ({ default: await load() }));
    return function Dynamic(props: Record<string, unknown>) {
        return (
            <React.Suspense fallback={null}>
                <Lazy {...props} />
            </React.Suspense>
        );
    };
});

import { PmSearchView } from '@/components/pm/search/PmSearchView';
import { RelatedToItem } from '@/components/pm/search/RelatedByMeaning';
import type { RelatedAnswer, RelatedHit } from '@/lib/pm/search/related';
import type { SearchHit, SearchResponse } from '@/lib/pm/search/types';

const WORD: SearchHit = { type: 'workItem', id: 'w1', title: 'Pay the invoice', subtitle: 'WEB-1', href: '/t/acme/pm/work-items/WEB-1', score: 30, matchedIn: 'title', snippet: null };
const near = (over: Partial<RelatedHit>): RelatedHit => ({ ...WORD, id: 'w2', title: 'Customers pay twice', subtitle: 'WEB-2', href: '/t/acme/pm/work-items/WEB-2', score: 0.9, matchedIn: 'description', snippet: 'They were charged two times', foundBy: 'meaning', ...over });
const PAGE = near({ type: 'page', id: 'g1', title: 'How we collect money', subtitle: null, href: '/t/acme/pm/pages/g1', matchedIn: 'comment', snippet: 'who checks it?' });
const words = (hits: SearchHit[] = [WORD]): SearchResponse => ({ hits, meta: { query: 'billing', perTypeCounts: {}, truncated: false, perTypeLimit: 20, contentMatchesBounded: false } as never });
const related = (hits: RelatedHit[], byMeaning = true): RelatedAnswer => ({ hits, meta: { byMeaning } });

let calls: string[] = [];
let answer: () => Promise<{ status: number; body: unknown }>;
beforeEach(() => {
    mockLocale = 'en';
    calls = [];
    answer = async () => ({ status: 200, body: related([near({}), PAGE]) });
    (global as unknown as { fetch: unknown }).fetch = jest.fn(async (url: string) => {
        calls.push(url);
        const { status, body } = await answer();
        return { ok: status === 200, status, headers: new Headers(), json: async () => body, text: async () => JSON.stringify(body) };
    });
});
afterEach(() => {
    cleanup();
    delete (global as unknown as { fetch?: unknown }).fetch;
});
const show = (ui: React.ReactElement) => render(<SWRConfig value={{ provider: () => new Map() }}>{ui}</SWRConfig>);
const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 20))));

describe('on the search page', () => {
    const page = (over: Partial<React.ComponentProps<typeof PmSearchView>> = {}) => show(<PmSearchView query="billing & co" answer={words()} pages={null} related {...over} />);
    const group = () => screen.findByTestId('pm-search-related');

    it('asks once the page is there, and shows them after the results, as related', async () => {
        page();
        // What the words found stands before anything came back.
        expect(screen.getByRole('link', { name: 'Pay the invoice' })).toBeInTheDocument();
        const items = await group();
        expect(calls).toEqual(['/api/t/acme/pm/search/related?only=meaning&q=billing+%26+co']);
        expect(within(items).getByRole('heading', { level: 2, name: 'Related by meaning' })).toBeInTheDocument();
        expect(within(items).getByText('Close in meaning to your search. They may not contain the words you typed.')).toBeInTheDocument();
        expect(within(items).getAllByRole('link').map((a) => a.getAttribute('href'))).toEqual(['/t/acme/pm/work-items/WEB-2', '/t/acme/pm/pages/g1']);
        expect(within(items).getByText('In the description: They were charged two times')).toBeInTheDocument();
        expect(screen.getByTestId('pm-search-workItem').compareDocumentPosition(items) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    it('leaves out what is on the page already', async () => {
        answer = async () => ({ status: 200, body: related([near({ id: 'w1', title: 'Pay the invoice' }), PAGE]) });
        page();
        expect(within(await group()).getAllByRole('link').map((a) => a.textContent)).toEqual(['How we collect money']);
    });

    it('tells a screen reader when they come, how many and where', async () => {
        let send!: () => void;
        answer = () => new Promise((resolve) => (send = () => resolve({ status: 200, body: related([near({}), PAGE]) })));
        page();
        const status = await screen.findByRole('status');
        expect(status).toBeEmptyDOMElement();
        send();
        await group();
        expect(screen.getByRole('status')).toBe(status);
        expect(status).toHaveTextContent('2 results related by meaning, below the others');
    });

    it('shows them where the words found nothing, under the line that says so', async () => {
        page({ answer: words([]) });
        expect(screen.getByTestId('pm-search-empty')).toBeInTheDocument();
        expect(within(await group()).getAllByRole('link')).toHaveLength(2);
    });

    it.each<[string, () => Promise<{ status: number; body: unknown }>]>([
        ['nothing is near', async () => ({ status: 200, body: related([]) })],
        ['the search did not answer', async () => ({ status: 200, body: related([], false) })],
        ['the request is refused', async () => ({ status: 429, body: { error: { code: 'RATE_LIMITED', message: 'Too many requests' } } })],
        ['the request fails', () => Promise.reject(new TypeError('Failed to fetch'))],
        ['nothing came yet', () => new Promise(() => {})],
    ])('is as before when %s: no heading, no error, no second request', async (_what, how) => {
        answer = how;
        page();
        await settle();
        expect(screen.queryByTestId('pm-search-related')).toBeNull();
        expect(screen.queryByRole('alert')).toBeNull();
        expect(screen.getByRole('status')).toBeEmptyDOMElement();
        expect(screen.getByRole('link', { name: 'Pay the invoice' })).toBeInTheDocument();
        expect(calls).toHaveLength(1);
    });

    it('asks nothing and shows nothing where it is not opened, or before a search', async () => {
        page({ related: undefined });
        page({ answer: null, query: '' });
        await settle();
        expect(calls).toEqual([]);
        expect(screen.queryByRole('status')).toBeNull();
    });
});

describe('on a work item', () => {
    const region = (name = 'Related by meaning') => screen.findByRole('region', { name });

    it('lists what is near, saying that nobody linked it', async () => {
        show(<RelatedToItem workItemId="w 1" />);
        const items = within(await region());
        expect(await items.findByText('Close in meaning to this item. Nobody linked them, and some may have nothing to do with it.')).toBeInTheDocument();
        expect(calls).toEqual(['/api/t/acme/pm/work-items/w%201/related']);
        expect(within(items.getByRole('list', { name: 'Related by meaning' })).getAllByRole('link').map((a) => a.textContent)).toEqual(['Customers pay twice', 'How we collect money']);
    });

    it('says when nothing is near, which is not that nothing was asked', async () => {
        answer = async () => ({ status: 200, body: related([]) });
        show(<RelatedToItem workItemId="w1" />);
        expect(await screen.findByText('Nothing close in meaning was found among what you can see.')).toHaveAttribute('role', 'status');
        expect(screen.queryByRole('button')).toBeNull();
    });

    it.each<[string, () => Promise<{ status: number; body: unknown }>]>([
        ['did not answer', async () => ({ status: 200, body: related([], false) })],
        ['failed', async () => ({ status: 500, body: {} })],
    ])('when the search %s it says so once, and asks again by the keyboard without losing the place', async (_what, how) => {
        const keys = userEvent.setup();
        answer = how;
        show(<RelatedToItem workItemId="w1" />);
        expect(await screen.findByText('Search by meaning did not answer just now.')).toHaveAttribute('role', 'status');
        expect(calls).toHaveLength(1);
        answer = async () => ({ status: 200, body: related([near({})]) });
        await keys.tab();
        expect(screen.getByRole('button', { name: 'Try again' })).toHaveFocus();
        await keys.keyboard('{Enter}');
        expect(screen.getByRole('region', { name: 'Related by meaning' })).toHaveFocus();
        expect(await screen.findByRole('link', { name: 'Customers pay twice' })).toBeInTheDocument();
        expect(screen.getByRole('region', { name: 'Related by meaning' })).toHaveFocus();
        expect(calls).toHaveLength(2);
    });
});

it('what a person may no longer see goes when the module is read again, on both', async () => {
    let readAgain!: () => Promise<unknown>;
    function Again() {
        const { mutate } = useSWRConfig();
        readAgain = () => mutate((key) => typeof key === 'string' && key.startsWith('/api/t/acme/pm/'));
        return null;
    }
    show(
        <>
            <Again />
            <PmSearchView query="billing" answer={words()} pages={null} related />
            <RelatedToItem workItemId="w1" />
        </>,
    );
    expect(await screen.findAllByRole('link', { name: 'Customers pay twice' })).toHaveLength(2);
    answer = async () => ({ status: 403, body: { error: { code: 'FORBIDDEN', message: 'No' } } });
    await act(async () => void (await readAgain()));
    await settle();
    expect(screen.queryByRole('link', { name: 'Customers pay twice' })).toBeNull();
    expect(screen.queryByTestId('pm-search-related')).toBeNull();
    expect(screen.getByText('Search by meaning did not answer just now.')).toBeInTheDocument();
});

describe.each(['en', 'bg'] as const)('without an accessibility fault, in %s', (locale) => {
    beforeEach(() => {
        mockLocale = locale;
    });

    it('on the search page', async () => {
        const { container } = show(<PmSearchView query="billing" answer={words()} pages={null} related />);
        await screen.findByTestId('pm-search-related');
        expect(screen.getByRole('status')).toHaveTextContent(locale === 'en' ? '2 results related by meaning, below the others' : '2 близки по смисъл резултата под останалите');
        expect(await axe(container)).toHaveNoViolations();
    });

    it.each([
        ['with something near', () => related([near({}), PAGE])],
        ['with nothing near', () => related([])],
        ['with no answer', () => related([], false)],
    ])('on an item %s', async (_what, body) => {
        answer = async () => ({ status: 200, body: body() });
        const { container } = show(<RelatedToItem workItemId="w1" />);
        await settle();
        expect(screen.getByRole('heading', { level: 2, name: locale === 'en' ? 'Related by meaning' : 'Близки по смисъл' })).toBeInTheDocument();
        expect(await axe(container)).toHaveNoViolations();
    });
});

it('one hit is said as one in both languages', async () => {
    answer = async () => ({ status: 200, body: related([PAGE]) });
    for (const [locale, text] of [['en', '1 result related by meaning, below the others'], ['bg', '1 близък по смисъл резултат под останалите']] as const) {
        mockLocale = locale;
        show(<PmSearchView query="billing" answer={words()} pages={null} related />);
        await screen.findByTestId('pm-search-related');
        expect(screen.getByRole('status')).toHaveTextContent(text);
        cleanup();
    }
});
