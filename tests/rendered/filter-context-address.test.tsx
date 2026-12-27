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
 */
import * as React from 'react';
import { render, screen } from '@testing-library/react';
import { AppRouterContext, type AppRouterInstance } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { PathnameContext, SearchParamsContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';
import { hydrateRoot } from 'react-dom/client';
import { act } from 'react';

import { useFilterContext, type UseFilterContextOptions } from '@/components/ui/filter/filter-context';

const KEYS = ['status', 'type'];
const router = { push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() } as unknown as AppRouterInstance;

function List({ options }: { options?: UseFilterContextOptions }) {
    const { state, search } = useFilterContext([], KEYS, options);
    return <output>{JSON.stringify({ state, search })}</output>;
}

/** The list as the router renders it for `address`. */
const page = (address: string, options?: UseFilterContextOptions) => (
    <AppRouterContext.Provider value={router}>
        <PathnameContext.Provider value="/t/acme/assets">
            <SearchParamsContext.Provider value={new URLSearchParams(address)}>
                <List options={options} />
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
