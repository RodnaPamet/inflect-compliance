'use client';

/**
 * The client's view of the workspace's product edition (Infleqt Audit 0c).
 *
 * Navigation only: what a menu, the command palette or a hub lists. It is
 * never the gate. The edge, the API context and the `(app)` layout refuse a
 * path outside the edition whatever the client shows
 * (`src/lib/edition/tenant-edition.ts`).
 *
 * Kept off the tenant context provider on purpose: the provider carries the
 * edition as a plain string, and only the surfaces that filter by it import
 * the allowlist.
 */
import { useCallback } from 'react';
import { useStoredEdition } from '@/lib/tenant-context-provider';
import { useOffersPage } from '@/lib/modules/use-offered-pages';
import { coerceEdition, editionAdmitsTenantPath, type ProductEdition } from './edition';

/** The workspace's edition. Absent, or outside a workspace, reads as the whole product. */
export function useEdition(): ProductEdition {
    return coerceEdition(useStoredEdition() ?? null);
}

/**
 * A predicate over tenant hrefs (`/t/<slug>/…`): whether the edition lists the
 * page and, in an EXPLICIT module workspace, the module policy offers it.
 */
export function useEditionAdmits(): (href: string) => boolean {
    const edition = useEdition();
    const offers = useOffersPage();
    return useCallback(
        (href: string) => editionAdmitsTenantPath(edition, href.split(/[?#]/)[0]) && offers(href),
        [edition, offers],
    );
}
