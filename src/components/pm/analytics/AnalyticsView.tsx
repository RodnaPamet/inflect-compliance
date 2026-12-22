'use client';

/**
 * The Analytics page (Islestone module A22c; the fixed page of Islestone's
 * 3.6a and 3.6b, same licensor; its owner decisions 311 to 317, 329, 330, 335
 * and 336): the list's filters over the work items the reader sees, a window
 * of weeks ending today, and the charts, which load on their own
 * (`AnalyticsCharts`).
 *
 * The filters on state and due date are not offered: a past day has its own
 * states, so the server sets them aside, and one named in an old link is
 * dropped here. Dashboards one arranges are A23.
 */
import dynamic from 'next/dynamic';
import { useTranslations } from 'next-intl';
import { useMemo } from 'react';

import { EntityListPage } from '@/components/layout/EntityListPage';
import { useListFiltersFromContext, useWorkItemFilterContext } from '@/components/pm/work-items/use-work-item-filter-context';
import { FilterProvider, type FilterType } from '@/components/ui/filter';
import { useLocalStorage } from '@/components/ui/hooks';
import { ToggleGroup } from '@/components/ui/toggle-group';
import { ANALYTICS_SET_ASIDE_FILTERS, ANALYTICS_WINDOW_WEEKS, type AnalyticsWindowWeeks } from '@/lib/pm/analytics/types';
import { addDays } from '@/lib/pm/time/week';

const AnalyticsCharts = dynamic(() => import('./AnalyticsCharts').then((m) => m.AnalyticsCharts), { ssr: false });

const DEFAULT_WEEKS: AnalyticsWindowWeeks = 12;
const SET_ASIDE: readonly string[] = ANALYTICS_SET_ASIDE_FILTERS;

export interface AnalyticsViewProps {
    /** Today in the workspace calendar's zone, from the server. */
    today: string;
    timeZone: string;
    serverFilters?: Record<string, string>;
}

export function AnalyticsView({ serverFilters, ...props }: AnalyticsViewProps) {
    const offered = useMemo(() => Object.fromEntries(Object.entries(serverFilters ?? {}).filter(([key]) => !SET_ASIDE.includes(key))), [serverFilters]);
    const { filterCtx, filterDefs } = useWorkItemFilterContext({}, offered);
    const defs = useMemo(() => filterDefs.filter((d) => !SET_ASIDE.includes(d.key)), [filterDefs]);
    // The toolbar counts and lists what applies here: never a filter set aside.
    const applied = useMemo(() => {
        const state = Object.fromEntries(Object.entries(filterCtx.state).filter(([key]) => !SET_ASIDE.includes(key)));
        const activeCount = Object.values(state).filter((values) => values.length > 0).length;
        return { ...filterCtx, state, activeCount, hasActive: activeCount > 0 };
    }, [filterCtx]);
    return (
        <FilterProvider value={applied}>
            <AnalyticsBody {...props} filterDefs={defs} />
        </FilterProvider>
    );
}

function AnalyticsBody({ today, timeZone, filterDefs }: Omit<AnalyticsViewProps, 'serverFilters'> & { filterDefs: FilterType[] }) {
    const t = useTranslations('modules.pm.analytics');
    const [stored, setWeeks] = useLocalStorage<number>('inflect:pm:analytics:weeks', DEFAULT_WEEKS);
    const weeks = ANALYTICS_WINDOW_WEEKS.find((w) => w === stored) ?? DEFAULT_WEEKS;
    const filters = useListFiltersFromContext();
    const window = useMemo(() => ({ from: addDays(today, 1 - weeks * 7), to: today }), [today, weeks]);
    return (
        <EntityListPage<never>
            header={{ title: t('title'), description: t('description') }}
            filters={{
                defs: filterDefs,
                toolbarActions: (
                    <ToggleGroup
                        size="sm"
                        ariaLabel={t('window.label')}
                        options={ANALYTICS_WINDOW_WEEKS.map((w) => ({ value: String(w), label: t('window.weeks', { weeks: w }) }))}
                        selected={String(weeks)}
                        selectAction={(v) => setWeeks(Number(v))}
                    />
                ),
            }}
            body={<AnalyticsCharts filters={filters} window={window} timeZone={timeZone} />}
        />
    );
}
