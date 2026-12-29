/**
 * What `useFilterContext` starts with in the server's render (#6710): the
 * filters the page's server part passes, else those of the address, so that the
 * browser's first render, which reads the address, says the same.
 *
 * The browser's half is tests/rendered/filter-context-address.test.tsx.
 */
import { createElement as h } from 'react';
import { renderToString } from 'react-dom/server';
import { AppRouterContext, type AppRouterInstance } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { PathnameContext, SearchParamsContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';

import { useFilterContext, type UseFilterContextOptions } from '@/components/ui/filter/filter-context';

function List({ options }: { options?: UseFilterContextOptions }) {
    const { state, search } = useFilterContext([], ['status', 'type'], options);
    return h('output', null, JSON.stringify({ state, search }));
}

/** What the server shows for a list at `address`. */
function served(address: string, options?: UseFilterContextOptions) {
    const html = renderToString(
        h(AppRouterContext.Provider, { value: {} as AppRouterInstance },
            h(PathnameContext.Provider, { value: '/t/acme/assets' },
                h(SearchParamsContext.Provider, { value: new URLSearchParams(address) }, h(List, { options })))),
    );
    return JSON.parse(html.slice(html.indexOf('>') + 1, html.lastIndexOf('<')).replace(/&quot;/g, '"'));
}

describe("a list's first filters on the server", () => {
    it('are those the page passes', () => {
        expect(typeof window).toBe('undefined');
        expect(served('status=ACTIVE&q=server', { serverFilters: { status: 'ACTIVE', type: 'SYSTEM,DATA_STORE', q: 'server' } }))
            .toEqual({ state: { status: ['ACTIVE'], type: ['SYSTEM', 'DATA_STORE'] }, search: 'server' });
        expect(served('', { serverFilters: {} })).toEqual({ state: {}, search: '' });
    });

    it("are the address's where the page passes none", () => {
        expect(served('status=ACTIVE&q=server')).toEqual({ state: { status: ['ACTIVE'] }, search: 'server' });
    });
});
