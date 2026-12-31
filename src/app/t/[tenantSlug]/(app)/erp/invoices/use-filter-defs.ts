'use client';

/** The invoice list's filters with their labels. */
import { useMemo } from 'react';
import { useTranslations } from 'next-intl';
import { buildErpInvoiceFilters, type InvoiceBook } from './filter-defs';

export function useFilterDefs(books: readonly InvoiceBook[]) {
    const tModules = useTranslations('modules');
    const tGroup = useTranslations('common.filterGroups');
    return useMemo(
        () => buildErpInvoiceFilters((k) => tModules(k as Parameters<typeof tModules>[0]), (k) => tGroup(k as Parameters<typeof tGroup>[0]), books),
        [tModules, tGroup, books],
    );
}
