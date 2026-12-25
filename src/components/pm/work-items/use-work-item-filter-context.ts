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

import { customFieldFilterParam, fieldIdOfFilterKey } from '@/lib/pm/work-items/custom-fields';

import type { WorkItemListFilters } from './data/list-filters';
import { useDelegatesInUse } from './data/use-delegates-in-use';
import { useMembers, useWorkConfig } from './data/use-work-config';
import { buildWorkItemFilterDefs, WORK_ITEM_FILTER_KEYS, type FilterScope } from './filter-defs';

/** The filter definitions of a scope, with the options the tab reads (the roster, the agents in use). */
export function useWorkItemFilterDefs(scope: FilterScope): ReturnType<typeof buildWorkItemFilterDefs> {
    const tFilterDefs = useTranslations('modules.pm.workItems');
    const config = useWorkConfig();
    const { members } = useMembers();
    const delegates = useDelegatesInUse();
    return useMemo(() => buildWorkItemFilterDefs(config, members, delegates, scope, (k, v) => tFilterDefs(k, v)), [config, members, delegates, scope, tFilterDefs]);
}

export function useWorkItemFilterContext(
    scope: FilterScope,
    serverFilters?: Record<string, string>,
): { filterCtx: FilterContextValue; filterDefs: ReturnType<typeof buildWorkItemFilterDefs>['filters'] } {
    const defs = useWorkItemFilterDefs(scope);
    // The fixed keys and the page's field filters (`cf.<id>`, A5c).
    const keys = useMemo(() => [...new Set<string>([...WORK_ITEM_FILTER_KEYS, ...defs.filterKeys])], [defs.filterKeys]);
    const filterCtx = useFilterContext(defs.filters, keys, { serverFilters });
    return { filterCtx, filterDefs: defs.filters };
}

/** The filter system's state as list filters (comma-joined values and the search), inside a `FilterProvider`. */
export function useListFiltersFromContext(): WorkItemListFilters {
    const { state, search } = useFilters();
    const config = useWorkConfig();
    return useMemo<WorkItemListFilters>(() => {
        const joined: Record<string, string> = {};
        const customFields: Record<string, string> = {};
        const typeOf = new Map(config.customFields.map((f) => [f.id, f.type]));
        for (const [key, values] of Object.entries(state)) {
            if (!values.length) continue;
            const fieldId = fieldIdOfFilterKey(key);
            if (fieldId) {
                // A field filter (A5c): only a field this page knows the type of.
                const type = typeOf.get(fieldId);
                const param = type ? customFieldFilterParam(type, values) : undefined;
                if (param) customFields[fieldId] = param;
                continue;
            }
            joined[key] = values.join(',');
        }
        return { ...joined, q: search, ...(Object.keys(customFields).length ? { customFields } : {}) };
    }, [state, search, config]);
}
