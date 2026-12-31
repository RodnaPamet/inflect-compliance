/** @jest-environment jsdom */

/**
 * A list takes its filters from its own address (#6710).
 *
 * While the router renders the page a link leads to, `window.location` is still
 * the page that is being left. A list read its first filters there: opened from
 * "3 active assets" on a list of open risks, it showed "Status: OPEN" and no
 * rows, and stayed so. Next's own search parameters are the new page's already.
 *
 * The filters the page's server part passes are no better: after "back" the
 * router may bring its older server part again, whose filters are not those of
 * the address.
 *
 * And it follows its address while it stays open (#6857): a link from the list
 * to itself with other filters changed the address and nothing else. What the
 * person changes on the list is not undone by the address that this writes.
 */
import * as React from 'react';
import { render, screen } from '@testing-library/react';
import { AppRouterContext, type AppRouterInstance } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { PathnameContext, SearchParamsContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';
import { hydrateRoot } from 'react-dom/client';
import { act } from 'react';

import { useFilterContext, type FilterContextValue, type UseFilterContextOptions } from '@/components/ui/filter/filter-context';

const KEYS = ['status', 'type'];
const router = { push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() } as unknown as AppRouterInstance;

function List({ options }: { options?: UseFilterContextOptions }) {
    const { state, search } = useFilterContext([], KEYS, options);
    return <output>{JSON.stringify({ state, search })}</output>;
}

/** The list as the router renders it for `address`. */
const page = (address: string, options?: UseFilterContextOptions, list = <List options={options} />) => (
    <AppRouterContext.Provider value={router}>
        <PathnameContext.Provider value="/t/acme/assets">
            <SearchParamsContext.Provider value={new URLSearchParams(address)}>
                {list}
            </SearchParamsContext.Provider>
        </PathnameContext.Provider>
    </AppRouterContext.Provider>
);
const shown = () => JSON.parse(screen.getByRole('status').textContent ?? '');

describe('the first filters of a list', () => {
    it('are those of the page a link leads to, not of the page it is on', () => {
        window.history.replaceState(null, '', '/t/acme/risks?status=OPEN&q=fire');
        render(page('status=ACTIVE&type=SYSTEM,DATA_STORE&q=server', { serverFilters: { status: 'ACTIVE', type: 'SYSTEM,DATA_STORE', q: 'server' } }));
        expect(shown()).toEqual({ state: { status: ['ACTIVE'], type: ['SYSTEM', 'DATA_STORE'] }, search: 'server' });
    });

    it('are none where the link names none', () => {
        window.history.replaceState(null, '', '/t/acme/risks?status=OPEN&q=fire');
        render(page('', { serverFilters: {} }));
        expect(shown()).toEqual({ state: {}, search: '' });
    });

    it('are the address’s after "back", whatever an older server part of the page passes', () => {
        window.history.replaceState(null, '', '/t/acme/assets?status=RETIRED');
        render(page('status=RETIRED', { serverFilters: { status: 'ACTIVE' } }));
        expect(shown().state).toEqual({ status: ['RETIRED'] });
    });

    // What the server renders for such an address: tests/unit/filter-context-server.test.ts.
    it('are those the server rendered when the page is loaded', async () => {
        window.history.replaceState(null, '', '/t/acme/assets?status=ACTIVE&q=server');
        const root = document.createElement('div');
        root.innerHTML = '<output>{&quot;state&quot;:{&quot;status&quot;:[&quot;ACTIVE&quot;]},&quot;search&quot;:&quot;server&quot;}</output>';
        document.body.append(root);
        const mismatches: unknown[] = [];
        await act(async () => {
            hydrateRoot(root, page('status=ACTIVE&q=server', { serverFilters: { status: 'ACTIVE', q: 'server' } }), { onRecoverableError: (e) => mismatches.push(e) });
        });
        expect(mismatches).toEqual([]);
        expect(shown()).toEqual({ state: { status: ['ACTIVE'] }, search: 'server' });
        root.remove();
    });
});

describe('the filters of a list that is open', () => {
    let filters: FilterContextValue;
    function Changing({ options }: { options?: UseFilterContextOptions }) {
        const own = useFilterContext([], KEYS, options);
        React.useEffect(() => {
            filters = own;
        });
        return <output>{JSON.stringify({ state: own.state, search: own.search })}</output>;
    }
    const open = (options?: UseFilterContextOptions) => {
        const at = (address: string) => {
            window.history.replaceState(null, '', `/t/acme/assets${address ? `?${address}` : ''}`);
            return page(address, options, <Changing options={options} />);
        };
        const { rerender } = render(at('status=ACTIVE&view=table'));
        return (address: string) => rerender(at(address));
    };

    it('follow a link to the list itself, also to all of it', () => {
        const go = open();
        go('status=RETIRED&type=SYSTEM&q=server');
        expect(shown()).toEqual({ state: { status: ['RETIRED'], type: ['SYSTEM'] }, search: 'server' });
        go('');
        expect(shown()).toEqual({ state: {}, search: '' });
    });

    it('stay when something else of the address changes', () => {
        const go = open({ initialState: { type: ['SYSTEM'] } });
        go('status=ACTIVE&view=board');
        expect(shown().state).toEqual({ type: ['SYSTEM'] });
    });

    it('are not undone by the address of the change before the last', () => {
        const go = open();
        act(() => filters.add('type', 'SYSTEM'));
        act(() => filters.setSearch('server'));
        // The router brings the first of the two, then the second.
        go('status=ACTIVE&view=table&type=SYSTEM');
        expect(shown()).toEqual({ state: { status: ['ACTIVE'], type: ['SYSTEM'] }, search: 'server' });
        go('status=ACTIVE&view=table&type=SYSTEM&q=server');
        expect(shown()).toEqual({ state: { status: ['ACTIVE'], type: ['SYSTEM'] }, search: 'server' });
    });

    it('follow a link that overtook a change, and one to what a change was before it was taken back', () => {
        const go = open();
        act(() => filters.add('type', 'SYSTEM'));
        go('status=RETIRED');
        expect(shown().state).toEqual({ status: ['RETIRED'] });

        act(() => filters.add('type', 'SYSTEM'));
        act(() => filters.removeAll('type'));
        go('status=RETIRED&type=SYSTEM');
        expect(shown().state).toEqual({ status: ['RETIRED'], type: ['SYSTEM'] });
    });

    it('are left alone where they are not kept in the address', () => {
        const go = open({ syncUrl: false, initialState: { status: ['ACTIVE'] } });
        go('status=RETIRED');
        expect(shown().state).toEqual({ status: ['ACTIVE'] });
    });
});
