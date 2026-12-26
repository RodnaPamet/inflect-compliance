/**
 * The PM work-item list's filter definitions, for the shared filter system
 * (`FilterProvider`, `FilterToolbar`) (Islestone module A3; Islestone's
 * `filter-defs.ts`, same licensor, cut to A2's filters and A5c's custom
 * fields). What there is to filter by, and what it is called, is
 * `listFilters` (`src/lib/pm/work-items/list-choices.ts`), which the assistant
 * asks too (7.3); this file gives each its mark.
 */
import { createFilterDefs, type FilterDefInput } from '@/components/ui/filter';
import type { DelegateInUse } from '@/lib/pm/delegate/types';
import { choiceLabel, filterLabel, listFilters, type ListScope, type ListWords } from '@/lib/pm/work-items/list-choices';
import type { Member } from '@/lib/pm/work-items/types';

import type { WorkConfigIndex } from './data/use-work-config';
import { filterIcon } from './filter-icons';

/** Every key the list reads from the URL. */
export const WORK_ITEM_FILTER_KEYS = ['stateCategory', 'stateId', 'priority', 'typeId', 'labelId', 'assigneeId', 'projectId', 'cycleId', 'milestoneId', 'waitingOnId', 'reviewerId', 'delegate', 'goalId', 'initiativeId', 'due'] as const;
export type WorkItemFilterKey = (typeof WORK_ITEM_FILTER_KEYS)[number];

export type FilterScope = ListScope;

export function workItemFilterDefsInput(config: WorkConfigIndex, members: readonly Member[], delegates: readonly DelegateInUse[], scope: FilterScope, t: ListWords): Record<string, FilterDefInput> {
    return Object.fromEntries(
        listFilters(config, members, delegates, scope).map((filter) => [
            filter.key,
            {
                label: filterLabel(t, filter),
                icon: filterIcon(filter),
                ...(filter.single ? { singleSelect: true } : { multiple: true }),
                options: filter.options.map((o) => ({ value: o.value, label: choiceLabel(t, filter.key, o) })),
            },
        ]),
    );
}

export function buildWorkItemFilterDefs(config: WorkConfigIndex, members: readonly Member[], delegates: readonly DelegateInUse[], scope: FilterScope, t: ListWords) {
    return createFilterDefs(workItemFilterDefsInput(config, members, delegates, scope, t));
}
