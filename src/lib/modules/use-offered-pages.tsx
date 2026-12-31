'use client';

/**
 * What the shell and the shared screens offer in a workspace whose
 * organization is in EXPLICIT module mode (Inflect Business P02.1b).
 *
 * The server computes the list (`explicitOfferedPages` in `policy.ts`) and the
 * tenant layout hands it to `OfferedPagesProvider`; no screen imports
 * `policy.ts`. No list, which is every LEGACY workspace and every tree without
 * the provider, offers every page, so those workspaces are unchanged.
 *
 * Navigation only: the edge, the context builders and the `(app)` layout
 * refuse the path whatever a screen offers. A module's page is the module
 * gate's question, so it is always answered yes here.
 */
import { createContext, useCallback, useContext, type ReactNode } from 'react';
import { GRANTED_MODULE_ROOTS, moduleOfAdminSection } from './gate';

const OfferedPagesContext = createContext<readonly string[] | undefined>(undefined);

export function OfferedPagesProvider({
    pages,
    children,
}: {
    /** The page roots offered, or `undefined` where every page is. */
    pages: readonly string[] | undefined;
    children: ReactNode;
}) {
    return <OfferedPagesContext.Provider value={pages}>{children}</OfferedPagesContext.Provider>;
}

/** Whether `pages` offers a tenant page: `/controls`, or `/t/<slug>/controls`, query and all. */
export function offersPage(pages: readonly string[] | undefined, href: string): boolean {
    if (pages === undefined) return true;
    const path = href.split(/[?#]/)[0].replace(/^\/t\/[^/]+/, '');
    const [first, second] = path.split('/').filter(Boolean);
    if (first === undefined || Object.prototype.hasOwnProperty.call(GRANTED_MODULE_ROOTS, first)) return true;
    if (!pages.includes(first)) return second !== undefined && pages.includes(`${first}/${second}`);
    if (first !== 'admin' || second === undefined) return true;
    return moduleOfAdminSection(second) !== null || pages.includes(`admin/${second}`);
}

/** A predicate over tenant pages: whether this workspace is offered the page. */
export function useOffersPage(): (href: string) => boolean {
    const pages = useContext(OfferedPagesContext);
    return useCallback((href: string) => offersPage(pages, href), [pages]);
}

/** Whether the workspace is offered GRC at all: false only in EXPLICIT module mode. */
export function useOffersCompliance(): boolean {
    return offersPage(useContext(OfferedPagesContext), '/dashboard');
}
