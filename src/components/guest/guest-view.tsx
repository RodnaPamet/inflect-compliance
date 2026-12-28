'use client';

/**
 * Whether what is drawn is drawn for a guest of a project (module map, 8.4g).
 *
 * A guest and a member open the same pages, and most of what the two are offered
 * differs by what the server answered (`affordances`). This is the rest: a panel, a link
 * or a read of something no guest has at any level, which a page of the module leaves
 * out. The guest's frame says it for everything inside it (`GuestFrame`), and nothing
 * else does, so a tree without that frame is a member's.
 *
 * Not a gate. The list of what a guest may ask is `contract/guest-routes.ts`, held at the
 * edge and in the server; here it only keeps a page from asking what would be refused:
 * a read of an address that is not on the list is never sent.
 */
import { createContext, useContext, useMemo, type ReactNode } from 'react';
import { SWRConfig, type Middleware } from 'swr';

import { BreadcrumbRuleProvider } from '@/components/layout/breadcrumbs-store';
import { pmGuestAccessTo } from '@/lib/modules/pm/contract/guest-routes';

const GuestContext = createContext(false);

/** Whether the reader is a guest: of the panels, links and reads no guest has. */
export const useIsGuest = (): boolean => useContext(GuestContext);

/** An address of a workspace as the list names it: without the workspace, and without what is asked of it. */
const templateOf = (address: string): string => address.split(/[?#]/)[0]!.replace(/^(\/api)?\/t\/[^/]+/, (_all, api: string | undefined) => `${api ?? ''}/t/[slug]`);

/** Whether a guest may open the page, or read the route, at this address. An address outside a workspace is nobody's list. */
export function guestMayOpen(address: string): boolean {
    return !/^(\/api)?\/t\//.test(address) || pmGuestAccessTo(templateOf(address), 'GET') !== null;
}

const listed = <K,>(key: K): K | null => (typeof key === 'string' && !guestMayOpen(key) ? null : key);

/** A read of what is not on the list is a read of nothing: no request, no error, no data. */
export const onlyListedReads: Middleware = (next) => (key, fetcher, config) =>
    next(typeof key === 'function' ? ((...args: unknown[]) => listed((key as (...a: unknown[]) => unknown)(...args))) as typeof key : listed(key), fetcher, config);

/** Everything a guest is shown stands in this. */
export function GuestView({ children }: { children: ReactNode }) {
    const swr = useMemo(() => ({ use: [onlyListedReads] }), []);
    return (
        <GuestContext.Provider value>
            <BreadcrumbRuleProvider value={guestMayOpen}>
                <SWRConfig value={swr}>{children}</SWRConfig>
            </BreadcrumbRuleProvider>
        </GuestContext.Provider>
    );
}
