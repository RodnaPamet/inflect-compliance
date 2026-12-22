'use client';

/**
 * The Roadmap page (Islestone module A16e; Islestone's
 * `components/goals/RoadmapPageView.tsx`, sub-phase 3.2c, same licensor; its
 * owner decisions 216, 217 and 222): the Roadmap entry's landing page, beside
 * Goals and Initiatives (the tab bar). The filters (goal, initiative, team,
 * lead, health, status, archived) go through the shared filter system, synced
 * to the address; "Group by: Initiative / Goal" is a control of the view,
 * remembered per viewer. The chart, the table and the "No dates" list are
 * `RoadmapView`'s.
 */
import { useTranslations } from 'next-intl';
import { useMemo } from 'react';

import { EntityListPage } from '@/components/layout/EntityListPage';
import { FilterProvider, useFilters, type FilterType } from '@/components/ui/filter';
import { useLocalStorage } from '@/components/ui/hooks';
import type { RoadmapFilters, RoadmapGroupBy, RoadmapProject } from '@/lib/pm/goals/roadmap';
import type { ViewGoal, ViewInitiative } from '@/lib/pm/goals/types';

import { RoadmapTabs } from './goal-parts';
import { RoadmapView } from './RoadmapView';
import { useRoadmapFilterContext } from './use-goal-filters';

export interface RoadmapPageOptions {
    goals: ViewGoal[];
    initiatives: ViewInitiative[];
    teams: Array<{ id: string; name: string }>;
}

export function RoadmapPageView({ options, serverFilters }: { options: RoadmapPageOptions; serverFilters?: Record<string, string> }) {
    const { filterCtx, filterDefs } = useRoadmapFilterContext(options, serverFilters);
    return (
        <FilterProvider value={filterCtx}>
            <RoadmapPageBody filterDefs={filterDefs} />
        </FilterProvider>
    );
}

function RoadmapPageBody({ filterDefs }: { filterDefs: FilterType[] }) {
    const t = useTranslations('modules.pm.roadmap.page');
    const { state } = useFilters();
    const [storedGroupBy, setGroupBy] = useLocalStorage<RoadmapGroupBy>('inflect:pm:roadmap:group-by', 'initiative');
    const groupBy: RoadmapGroupBy = storedGroupBy === 'goal' ? 'goal' : 'initiative';
    const filters = useMemo<RoadmapFilters>(
        () => ({
            goalId: state.goalId?.[0],
            initiativeId: state.initiativeId?.[0],
            teamId: state.teamId?.[0],
            leadUserId: state.leadUserId?.[0],
            health: state.health?.join(',') || undefined,
            status: state.status?.join(',') || undefined,
            archived: state.archived?.includes('true') ? 'true' : undefined,
            groupBy: groupBy === 'goal' ? 'goal' : undefined,
        }),
        [state, groupBy],
    );
    return (
        <EntityListPage<RoadmapProject>
            header={{ title: t('title'), description: t('description') }}
            kpis={<RoadmapTabs />}
            filters={{ defs: filterDefs }}
            body={<RoadmapView filters={filters} groupBy={{ value: groupBy, onChange: setGroupBy }} />}
        />
    );
}
