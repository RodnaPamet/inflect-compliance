'use client';

/** The bill and protocol lists' filters with their labels. */
import { useMemo } from 'react';
import { useTranslations } from 'next-intl';
import { buildErpBillFilters, buildErpProtocolFilters, type FilterOption } from './filter-defs';

function useLabels() {
    const tModules = useTranslations('modules');
    const tGroup = useTranslations('common.filterGroups');
    return useMemo(
        () => ({
            t: (k: string) => tModules(k as Parameters<typeof tModules>[0]),
            group: (k: string) => tGroup(k as Parameters<typeof tGroup>[0]),
        }),
        [tModules, tGroup],
    );
}

export function useBillFilterDefs(books: readonly FilterOption[], suppliers: readonly FilterOption[], suppliersCut: boolean) {
    const { t, group } = useLabels();
    return useMemo(() => buildErpBillFilters(t, group, books, suppliers, suppliersCut), [t, group, books, suppliers, suppliersCut]);
}

export function useProtocolFilterDefs(books: readonly FilterOption[]) {
    const { t, group } = useLabels();
    return useMemo(() => buildErpProtocolFilters(t, group, books), [t, group, books]);
}
