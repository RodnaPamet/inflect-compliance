'use client';

/**
 * The Roadmap entry's reads and writes (Islestone module A16d; Islestone's
 * `components/goals/use-goals.ts`, sub-phase 3.2b, same licensor): the goals
 * and initiatives lists, one goal's and one initiative's page, read through
 * `use-tenant-swr.ts` at the routes' own paths; writes through `pmSend` (a
 * change of a title, name or description and a health name the version they
 * read as `If-Match`), then every goals, initiatives and roadmap read is read
 * again.
 * Deleting a goal or an initiative and taking a project off an initiative go
 * through the undo toast: the row leaves at once and the request is sent when
 * the window closes.
 */
import { useTranslations } from 'next-intl';
import { useCallback, useMemo } from 'react';
import { useSWRConfig } from 'swr';

import { useToast, useToastWithUndo } from '@/components/ui/hooks';
import { takeBackRemoval } from '@/components/ui/hooks/use-toast-with-undo';
import { ApiClientError, pmSend } from '@/lib/pm/data/api-client';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import type { GoalData, GoalDetail, GoalStatusValue, GoalSummary, HealthValue, InitiativeData, InitiativeDetail, InitiativeSummary } from '@/lib/pm/goals/types';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

export const GOAL_PATHS = {
    goals: (query = '') => `/pm/goals${query}`,
    goal: (id: string) => `/pm/goals/${encodeURIComponent(id)}`,
    initiatives: (query = '') => `/pm/initiatives${query}`,
    initiative: (id: string) => `/pm/initiatives/${encodeURIComponent(id)}`,
    roadmap: (query = '') => `/pm/roadmap${query}`,
    projectInitiative: (projectId: string) => `/pm/projects/${encodeURIComponent(projectId)}/initiative`,
} as const;

/** A list query from the filter state: comma-joined values, empty keys left out. */
export function listQuery(params: Record<string, string | undefined>): string {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v) q.set(k, v);
    const s = q.toString();
    return s ? `?${s}` : '';
}

export const useGoalList = (query: string, fallback?: { goals: GoalSummary[] }) =>
    useTenantSWR<{ goals: GoalSummary[] }>(GOAL_PATHS.goals(query), fallback ? { fallbackData: fallback } : {});
export const useInitiativeList = (query: string, fallback?: { initiatives: InitiativeSummary[] }) =>
    useTenantSWR<{ initiatives: InitiativeSummary[] }>(GOAL_PATHS.initiatives(query), fallback ? { fallbackData: fallback } : {});
export const useGoalDetail = (id: string, fallback?: GoalDetail) => useTenantSWR<GoalDetail>(GOAL_PATHS.goal(id), fallback ? { fallbackData: fallback } : {});
export const useInitiativeDetail = (id: string, fallback?: InitiativeDetail) =>
    useTenantSWR<InitiativeDetail>(GOAL_PATHS.initiative(id), fallback ? { fallbackData: fallback } : {});

/** The refusal a person reads: the server's sentence, or `fallback`. */
export function goalRefusal(err: unknown, fallback: string): string {
    return err instanceof ApiClientError && err.reason ? err.reason : fallback;
}

export interface GoalFormInput {
    title: string;
    description: string | null;
    status: GoalStatusValue;
    dueDate: string | null;
    leadUserId: string | null;
    parentId: string | null;
}

export interface InitiativeFormInput {
    name: string;
    description: string | null;
    status: GoalStatusValue;
    dueDate: string | null;
    leadUserId: string | null;
    goalId: string | null;
}

type Kind = 'goal' | 'initiative';

export function useGoalWrites() {
    const apiUrl = useTenantApiUrl();
    const { mutate } = useSWRConfig();
    const triggerUndo = useToastWithUndo();
    const toast = useToast();
    const t = useTranslations('modules.pm.roadmap');
    const tGoals = useTranslations('modules.pm.goals');
    const tInitiatives = useTranslations('modules.pm.initiatives');
    const goalsUrl = apiUrl(GOAL_PATHS.goals());
    const initiativesUrl = apiUrl(GOAL_PATHS.initiatives());
    const roadmapUrl = apiUrl(GOAL_PATHS.roadmap());

    /** Every goals, initiatives and roadmap read again: progress, dates and links move together. */
    const revalidate = useCallback(
        () => mutate((key) => typeof key === 'string' && [goalsUrl, initiativesUrl, roadmapUrl].some((url) => key.startsWith(url))),
        [goalsUrl, initiativesUrl, roadmapUrl, mutate],
    );

    const pathOf = useCallback((kind: Kind, id: string) => apiUrl(kind === 'goal' ? GOAL_PATHS.goal(id) : GOAL_PATHS.initiative(id)), [apiUrl]);

    /**
     * Delete through the undo toast: `onLeave` hides the row (or leaves the
     * page) at once; `onUndo` puts it back. The DELETE is sent when the window
     * closes.
     */
    const remove = useCallback(
        (kind: Kind, id: string, hooks: { onLeave?: () => void; onUndo?: () => void } = {}) => {
            hooks.onLeave?.();
            triggerUndo({
                message: kind === 'goal' ? tGoals('deletedToast') : tInitiatives('deletedToast'),
                undoMessage: t('undo'),
                action: () => pmSend('DELETE', pathOf(kind, id)),
                undoAction: () => hooks.onUndo?.(),
                onCommit: () => {
                    void revalidate();
                },
                onError: (err) => {
                    hooks.onUndo?.();
                    void revalidate();
                    toast.error(goalRefusal(err, t('failed')));
                },
            });
        },
        [pathOf, revalidate, t, tGoals, tInitiatives, toast, triggerUndo],
    );

    /** Take a project off an initiative through the undo toast; the PUT is sent when the window closes. */
    const unlinkProject = useCallback(
        (project: { id: string; name: string }, initiativeId: string) => {
            triggerUndo({
                message: tInitiatives('detail.unlinked', { project: project.name }),
                undoMessage: t('undo'),
                subject: GOAL_PATHS.projectInitiative(project.id),
                removedFrom: [{ key: pathOf('initiative', initiativeId), without: (d: InitiativeDetail) => ({ ...d, projects: d.projects.filter((p) => p.id !== project.id) }) }],
                action: () => pmSend('PUT', apiUrl(GOAL_PATHS.projectInitiative(project.id)), { initiativeId: null }),
                onCommit: () => {
                    void revalidate();
                },
                onError: (err) => {
                    void revalidate();
                    toast.error(goalRefusal(err, t('failed')));
                },
            });
        },
        [apiUrl, pathOf, revalidate, t, tInitiatives, toast, triggerUndo],
    );

    return useMemo(
        () => ({
            revalidate,
            createGoal: async (input: GoalFormInput) => {
                const created = await pmSend<GoalData>('POST', goalsUrl, input);
                await revalidate();
                return created;
            },
            updateGoal: async (id: string, version: number, input: Partial<GoalFormInput>) => {
                const saved = await pmSend<GoalData>('PATCH', pathOf('goal', id), input, { ifMatch: version });
                await revalidate();
                return saved;
            },
            createInitiative: async (input: InitiativeFormInput) => {
                const created = await pmSend<InitiativeData>('POST', initiativesUrl, input);
                await revalidate();
                return created;
            },
            updateInitiative: async (id: string, version: number, input: Partial<InitiativeFormInput>) => {
                const saved = await pmSend<InitiativeData>('PATCH', pathOf('initiative', id), input, { ifMatch: version });
                await revalidate();
                return saved;
            },
            setArchived: async (kind: Kind, id: string, archived: boolean) => {
                try {
                    await pmSend('POST', `${pathOf(kind, id)}/archive`, { archived });
                } catch (err) {
                    toast.error(goalRefusal(err, t('failed')));
                }
                await revalidate();
            },
            /** Health is a person's act (decision 214); the version read is named as `If-Match`. */
            setHealth: async (kind: Kind, id: string, version: number, health: HealthValue | null) => {
                try {
                    await pmSend('PUT', `${pathOf(kind, id)}/health`, { health }, { ifMatch: version });
                    toast.success(t('healthControl.saved', { health: t(`health.${health ?? 'none'}`) }));
                } catch (err) {
                    toast.error(goalRefusal(err, t('failed')));
                }
                await revalidate();
            },
            restore: async (kind: Kind, id: string, name: string) => {
                try {
                    await pmSend('POST', `${pathOf(kind, id)}/restore`);
                    toast.success(t('restored', { name }));
                } catch (err) {
                    toast.error(goalRefusal(err, t('failed')));
                }
                await revalidate();
            },
            linkProject: async (projectId: string, initiativeId: string) => {
                // Taken off another a moment ago: that would be sent after this and clear it.
                takeBackRemoval(GOAL_PATHS.projectInitiative(projectId));
                await pmSend('PUT', apiUrl(GOAL_PATHS.projectInitiative(projectId)), { initiativeId });
                await revalidate();
            },
            remove,
            unlinkProject,
        }),
        [apiUrl, goalsUrl, initiativesUrl, pathOf, remove, revalidate, t, toast, unlinkProject],
    );
}
