'use client';

/**
 * The filters of the Roadmap entry's pages (Islestone module A16d; Islestone's
 * `GoalsView` and `InitiativesView`, sub-phase 3.2b, same licensor): status,
 * health, lead and archived, by goal on the initiatives, and by goal,
 * initiative and team on the roadmap (A16e), in the shared
 * filter system synced to the address. Each option comes from the server or
 * the member roster, never from the loaded rows. The first filters come from
 * the server page's `searchParams`, so a client-side navigation reads the page
 * it lands on, not the one it left.
 */
import { Activity, Archive, CircleDot, Goal, Layers, UserCheck, Users } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useMemo } from 'react';

import { memberLabel, useMembers } from '@/components/pm/work-items/data/use-work-config';
import { createFilterDefs, useFilterContext, useFilters, type FilterDefInput } from '@/components/ui/filter';
import type { ViewGoal, ViewInitiative } from '@/lib/pm/goals/types';

import { HEALTH_OPTIONS, STATUS_OPTIONS } from './goal-parts';
import { listQuery } from './use-goals';

export function useRoadmapFilterContext(
    options: { goals?: readonly ViewGoal[]; initiatives?: readonly ViewInitiative[]; teams?: ReadonlyArray<{ id: string; name: string }> },
    serverFilters?: Record<string, string>,
) {
    const tDefs = useTranslations('modules.pm.roadmap');
    const { members } = useMembers();
    const { goals, initiatives, teams } = options;
    const defs = useMemo(() => {
        const input: Record<string, FilterDefInput> = {
            ...(goals ? { goalId: { label: tDefs('filters.goal'), icon: Goal, singleSelect: true, options: goals.map((g) => ({ value: g.id, label: g.title })) } } : {}),
            ...(initiatives ? { initiativeId: { label: tDefs('filters.initiative'), icon: Layers, singleSelect: true, options: initiatives.map((i) => ({ value: i.id, label: i.name })) } } : {}),
            ...(teams ? { teamId: { label: tDefs('filters.team'), icon: Users, singleSelect: true, options: teams.map((x) => ({ value: x.id, label: x.name })) } } : {}),
            status: { label: tDefs('filters.status'), icon: CircleDot, multiple: true, options: STATUS_OPTIONS.map((s) => ({ value: s, label: tDefs(`status.${s}`) })) },
            health: { label: tDefs('filters.health'), icon: Activity, multiple: true, options: HEALTH_OPTIONS.map((h) => ({ value: h, label: tDefs(`health.${h}`) })) },
            leadUserId: { label: tDefs('filters.lead'), icon: UserCheck, singleSelect: true, options: members.map((m) => ({ value: m.id, label: memberLabel(m) ?? m.id })) },
            archived: { label: tDefs('filters.archived'), icon: Archive, singleSelect: true, options: [{ value: 'true', label: tDefs('filters.showArchived') }] },
        };
        return createFilterDefs(input);
    }, [goals, initiatives, teams, members, tDefs]);
    const filterCtx = useFilterContext(defs.filters, defs.filterKeys, { serverFilters });
    return { filterCtx, filterDefs: defs.filters };
}

/** The list's query from the filter state (comma-joined values; the API reads the same keys). */
export function useRoadmapListQuery(): string {
    const { state } = useFilters();
    return listQuery({
        goalId: state.goalId?.[0],
        status: state.status?.join(','),
        health: state.health?.join(','),
        leadUserId: state.leadUserId?.[0],
        archived: state.archived?.includes('true') ? 'true' : undefined,
    });
}
