'use client';

/**
 * The PM work-item views' filter context: the filter definitions for a scope
 * (every option from the server's configuration or the roster) and the shared
 * filter system synced to the URL (Islestone module A3; Islestone's
 * `use-work-item-filter-context.ts`, same licensor). The first filters come
 * from the server page's `searchParams` (`serverFilters`), so the first render
 * of a client-side navigation reads the page it lands on, not the one it left
 * (Islestone's issue #126).
 */
import { useTranslations } from 'next-intl';
import { useMemo } from 'react';

import { useFilterContext, useFilters, type FilterContextValue } from '@/components/ui/filter';

import type { WorkItemListFilters } from './data/list-filters';
import { useMembers, useWorkConfig } from './data/use-work-config';
import { buildWorkItemFilterDefs, WORK_ITEM_FILTER_KEYS, type FilterScope } from './filter-defs';

export function useWorkItemFilterContext(
    scope: FilterScope,
    serverFilters?: Record<string, string>,
): { filterCtx: FilterContextValue; filterDefs: ReturnType<typeof buildWorkItemFilterDefs>['filters'] } {
    const tFilterCtx = useTranslations('modules.pm.workItems');
    const config = useWorkConfig();
    const { members } = useMembers();
    const defs = useMemo(() => buildWorkItemFilterDefs(config, members, scope, (k, v) => tFilterCtx(k, v)), [config, members, scope, tFilterCtx]);
    const filterCtx = useFilterContext(defs.filters, [...WORK_ITEM_FILTER_KEYS], { serverFilters });
    return { filterCtx, filterDefs: defs.filters };
}

/** The filter system's state as list filters (comma-joined values and the search), inside a `FilterProvider`. */
export function useListFiltersFromContext(): WorkItemListFilters {
    const { state, search } = useFilters();
    return useMemo<WorkItemListFilters>(() => {
        const joined: Record<string, string> = {};
        for (const [key, values] of Object.entries(state)) if (values.length) joined[key] = values.join(',');
        return { ...joined, q: search };
    }, [state, search]);
}
