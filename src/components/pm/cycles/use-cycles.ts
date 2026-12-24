'use client';

/**
 * The PM cycle pages' reads and writes (Islestone module A6c; Islestone's
 * `components/cycles/use-cycles.ts`, same licensor): every team's
 * cycles, one cycle, its burn-up and a team's cycle schedule, read through
 * `use-tenant-swr.ts` at the routes' own paths; writes through `pmSend`, then
 * the lists are read again. Deleting an upcoming cycle goes through the undo
 * toast: it leaves the list at once and the DELETE is sent when the window
 * closes. A change notice of a cycle reads what shows it again (A28b); its
 * counts follow the cycle's own notices only (Islestone's decision 497).
 */
import { useTranslations } from 'next-intl';
import { useCallback, useMemo } from 'react';
import { useSWRConfig } from 'swr';

import { useLiveRevalidate } from '@/components/pm/live/live-updates';
import { useToast, useToastWithUndo } from '@/components/ui/hooks';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { ApiClientError, pmSend } from '@/lib/pm/data/api-client';
import type { BurnUpData, BurnUpMeasureName, CycleData, CycleScheduleData } from '@/lib/pm/work-items/types';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

export const CYCLE_PATHS = {
    list: '/pm/cycles',
    one: (id: string) => `/pm/cycles/${encodeURIComponent(id)}`,
    /** Items by default; points or hours (A19b) when the cycle's team estimates in them. */
    burnUp: (id: string, measure: BurnUpMeasureName = 'items') => `/pm/cycles/${encodeURIComponent(id)}/burn-up${measure === 'items' ? '' : `?measure=${measure}`}`,
    schedule: (teamId: string) => `/pm/teams/${encodeURIComponent(teamId)}/cycle-schedule`,
} as const;

const CYCLE_KINDS = ['cycle'] as const;

/** The workspace's cycles, read again when one changes. */
export function useCycles(fallback?: CycleData[]) {
    useLiveRevalidate(CYCLE_KINDS, () => [`${CYCLE_PATHS.list}$`]);
    return useTenantSWR<CycleData[]>(CYCLE_PATHS.list, fallback ? { fallbackData: fallback } : {});
}

/** One cycle, read again when it changes. */
export function useCycle(id: string, fallback?: CycleData) {
    const path = CYCLE_PATHS.one(id);
    useLiveRevalidate(CYCLE_KINDS, (notice) => (notice.kind === 'cycle' && notice.id === id ? [`${path}$`] : null));
    return useTenantSWR<CycleData>(path, fallback ? { fallbackData: fallback } : {});
}

/** A cycle's burn-up in one measure, read again when the cycle changes. While another measure loads, the last one's answer stays (`keepPreviousData`, the hook's default). */
export function useBurnUp(id: string, measure: BurnUpMeasureName = 'items') {
    const path = CYCLE_PATHS.burnUp(id, measure);
    useLiveRevalidate(CYCLE_KINDS, (notice) => (notice.kind === 'cycle' && notice.id === id ? [`${path}$`] : null));
    return useTenantSWR<BurnUpData>(path);
}

/** A team's cycle schedule, read only while `teamId` is given (an open dialog). */
export const useCycleSchedule = (teamId: string | null) => useTenantSWR<CycleScheduleData>(teamId ? CYCLE_PATHS.schedule(teamId) : null);

/** The refusal a person reads: the server's sentence, or `fallback`. */
export function cycleRefusal(err: unknown, fallback: string): string {
    return err instanceof ApiClientError && err.reason ? err.reason : fallback;
}

export interface CycleFormInput {
    name?: string | null;
    startsOn: string;
    endsOn: string;
}

export function useCycleWrites() {
    const apiUrl = useTenantApiUrl();
    const { mutate } = useSWRConfig();
    const triggerUndo = useToastWithUndo();
    const toast = useToast();
    const t = useTranslations('modules.pm.cycles');

    const revalidate = useCallback(
        (...paths: string[]) => Promise.all([CYCLE_PATHS.list, ...paths].map((p) => mutate(apiUrl(p)))),
        [apiUrl, mutate],
    );

    const remove = useCallback(
        (cycle: CycleData, shown?: CycleData[]) => {
            let before: CycleData[] | undefined;
            void mutate<CycleData[]>(
                apiUrl(CYCLE_PATHS.list),
                (current) => {
                    // Before the first read the page shows the server's list (`shown`).
                    before = current ?? shown;
                    return before?.filter((c) => c.id !== cycle.id);
                },
                { revalidate: false },
            );
            const putBack = () => mutate<CycleData[]>(apiUrl(CYCLE_PATHS.list), () => before, { revalidate: false });
            triggerUndo({
                message: t('deleted'),
                undoMessage: t('undo'),
                action: () => pmSend('DELETE', apiUrl(CYCLE_PATHS.one(cycle.id))),
                undoAction: () => {
                    void putBack();
                },
                onCommit: () => {
                    void revalidate();
                },
                onError: (err) => {
                    void putBack().then(() => revalidate());
                    toast.error(cycleRefusal(err, t('failed')));
                },
            });
        },
        [apiUrl, mutate, triggerUndo, toast, t, revalidate],
    );

    return useMemo(
        () => ({
            create: async (teamId: string, input: CycleFormInput) => {
                const created = await pmSend<CycleData>('POST', apiUrl(CYCLE_PATHS.list), { teamId, ...input });
                await revalidate();
                return created;
            },
            update: async (id: string, input: Partial<CycleFormInput>) => {
                const saved = await pmSend<CycleData>('PATCH', apiUrl(CYCLE_PATHS.one(id)), input);
                await revalidate(CYCLE_PATHS.one(id), CYCLE_PATHS.burnUp(id), CYCLE_PATHS.burnUp(id, 'points'), CYCLE_PATHS.burnUp(id, 'hours'));
                return saved;
            },
            saveSchedule: async (teamId: string, input: Omit<CycleScheduleData, 'teamId' | 'saved'>) => {
                const saved = await pmSend<CycleScheduleData>('PUT', apiUrl(CYCLE_PATHS.schedule(teamId)), input);
                await revalidate(CYCLE_PATHS.schedule(teamId));
                return saved;
            },
            remove,
        }),
        [apiUrl, revalidate, remove],
    );
}
