'use client';

/** The filters of customers and suppliers with their labels. */
import { useMemo } from 'react';
import { useTranslations } from 'next-intl';
import { useErpT } from '../_shared/use-erp-ui';
import { buildErpPartyFilters, type PartyBook } from './filter-defs';

export function useFilterDefs(books: readonly PartyBook[]) {
    const t = useErpT();
    const tGroup = useTranslations('common.filterGroups');
    return useMemo(() => buildErpPartyFilters(t, (k) => tGroup(k as Parameters<typeof tGroup>[0]), books), [t, tGroup, books]);
}
