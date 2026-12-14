/**
 * The CRM task list's toolbar filter (Inflect Business P05.2): whose tasks
 * the list and the board show. Mine by default; the whole team's, nobody's
 * yet, or one colleague's. "When" (My day, overdue, open, done) is the
 * page's segmented view rather than a filter, because the list always shows
 * exactly one of them.
 *
 * The filter is read by the server (`assignee` on the list API), so the list
 * and the board hold exactly the tasks the filter names.
 */
import { createTypedFilterDefs } from '@/components/ui/filter/filter-definitions';
// FilterDefInput.icon is typed LucideIcon; allowlisted like every *filter-defs.ts.
import { User } from 'lucide-react';
import { TASK_WHO_VALUES } from './task-ui';

type T = (key: string, values?: Record<string, unknown>) => string;
type TGroup = (key: string) => string;

export const CRM_TASK_FILTER_KEYS = ['who'] as const;

function taskFilterDefsInput(t: T, tGroup: TGroup, colleagues: ReadonlyArray<{ id: string; name: string }>) {
    return {
        who: {
            label: t('crm.tasks.filters.who'),
            description: t('crm.tasks.filters.whoDesc'),
            group: tGroup('attributes'),
            icon: User,
            options: TASK_WHO_VALUES.map((value) => ({ value: value as string, label: t(`crm.tasks.who.${value}`) })).concat(
                colleagues.map((c) => ({ value: c.id, label: c.name })),
            ),
            multiple: false,
            // Absent means mine: clearing the filter goes back to My tasks.
            resetBehavior: 'resetsToDefault',
        },
    } as const;
}

/** The toolbar's filter, with every colleague but the reader as an option. */
export function buildCrmTaskFilters(t: T, tGroup: TGroup, colleagues: ReadonlyArray<{ id: string; name: string }>) {
    return createTypedFilterDefs()(taskFilterDefsInput(t, tGroup, colleagues)).filters;
}
