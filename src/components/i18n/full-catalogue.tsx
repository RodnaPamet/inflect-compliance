'use client';

import { createContext, useContext, useEffect, type ReactNode } from 'react';

/** True on a page that was sent only the public pages' texts (`src/lib/i18n/page-catalogue.ts`). */
const PartialCatalogueContext = createContext(false);

export function CatalogueScope({ partial, children }: { partial: boolean; children: ReactNode }) {
    return <PartialCatalogueContext.Provider value={partial}>{children}</PartialCatalogueContext.Provider>;
}

const reloadPage = () => window.location.reload();

/**
 * Around every page that may read any text of the product. Somebody who came
 * here from a public page without a page load, by accepting an invitation for
 * one, still has only that page's texts: the page is loaded again, with all of
 * them, and shows nothing until then.
 */
export function RequireFullCatalogue({ children, reload = reloadPage }: { children: ReactNode; /** For a test. */ reload?: () => void }) {
    const partial = useContext(PartialCatalogueContext);
    useEffect(() => {
        if (partial) reload();
    }, [partial, reload]);
    return partial ? null : <>{children}</>;
}
