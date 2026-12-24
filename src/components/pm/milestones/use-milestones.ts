'use client';

/**
 * The PM milestone pages' reads and writes (Islestone module A7b; Islestone's
 * `components/milestones/use-milestones.ts`, same licensor): a project's
 * milestones with their progress, read through `use-tenant-swr.ts` at the
 * route's own path; writes through `pmSend`, then the list is read again.
 * Deleting a milestone goes through the undo toast: it leaves the list at
 * once and the DELETE is sent when the window closes. A change notice of one
 * of the project's milestones reads the list again (A28b).
 */
import { useTranslations } from 'next-intl';
import { useCallback, useMemo } from 'react';
import { useSWRConfig } from 'swr';

import { useLiveRevalidate } from '@/components/pm/live/live-updates';
import { useToast, useToastWithUndo } from '@/components/ui/hooks';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { ApiClientError, pmSend } from '@/lib/pm/data/api-client';
import type { MilestoneData } from '@/lib/pm/work-items/types';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

export const MILESTONE_PATHS = {
    list: (projectId: string) => `/pm/projects/${encodeURIComponent(projectId)}/milestones`,
    one: (projectId: string, id: string) => `/pm/projects/${encodeURIComponent(projectId)}/milestones/${encodeURIComponent(id)}`,
} as const;

const MILESTONE_KINDS = ['milestone'] as const;

/** A project's milestones, read again when one of them changes. */
export function useMilestones(projectId: string, fallback?: MilestoneData[]) {
    const path = MILESTONE_PATHS.list(projectId);
    useLiveRevalidate(MILESTONE_KINDS, (notice) => (notice.kind === 'milestone' && notice.projectId === projectId ? [`${path}$`] : null));
    return useTenantSWR<MilestoneData[]>(path, fallback ? { fallbackData: fallback } : {});
}

/** The refusal a person reads: the server's sentence, or `fallback`. */
export function milestoneRefusal(err: unknown, fallback: string): string {
    return err instanceof ApiClientError && err.reason ? err.reason : fallback;
}

export interface MilestoneFormInput {
    name: string;
    dueDate: string | null;
}

export function useMilestoneWrites(projectId: string) {
    const apiUrl = useTenantApiUrl();
    const { mutate } = useSWRConfig();
    const triggerUndo = useToastWithUndo();
    const toast = useToast();
    const t = useTranslations('modules.pm.milestones');
    const listUrl = apiUrl(MILESTONE_PATHS.list(projectId));

    const revalidate = useCallback(() => mutate(listUrl), [listUrl, mutate]);

    const remove = useCallback(
        (milestone: MilestoneData, shown?: MilestoneData[]) => {
            let before: MilestoneData[] | undefined;
            void mutate<MilestoneData[]>(
                listUrl,
                (current) => {
                    // Before the first read the page shows the server's list (`shown`).
                    before = current ?? shown;
                    return before?.filter((m) => m.id !== milestone.id);
                },
                { revalidate: false },
            );
            const putBack = () => mutate<MilestoneData[]>(listUrl, () => before, { revalidate: false });
            triggerUndo({
                message: t('deleted'),
                undoMessage: t('undo'),
                action: () => pmSend('DELETE', apiUrl(MILESTONE_PATHS.one(projectId, milestone.id))),
                undoAction: () => {
                    void putBack();
                },
                onCommit: () => {
                    void revalidate();
                },
                onError: (err) => {
                    void putBack().then(() => revalidate());
                    toast.error(milestoneRefusal(err, t('failed')));
                },
            });
        },
        [apiUrl, listUrl, mutate, projectId, triggerUndo, toast, t, revalidate],
    );

    return useMemo(
        () => ({
            create: async (input: MilestoneFormInput) => {
                const created = await pmSend<MilestoneData>('POST', listUrl, input);
                await revalidate();
                return created;
            },
            update: async (id: string, input: Partial<MilestoneFormInput>) => {
                const saved = await pmSend<MilestoneData>('PATCH', apiUrl(MILESTONE_PATHS.one(projectId, id)), input);
                await revalidate();
                return saved;
            },
            /** Place `id` right after or right before another milestone of the project. */
            move: async (id: string, position: { afterId: string } | { beforeId: string }) => {
                try {
                    await pmSend<MilestoneData>('PATCH', apiUrl(MILESTONE_PATHS.one(projectId, id)), { position });
                } catch (err) {
                    toast.error(milestoneRefusal(err, t('failed')));
                }
                await revalidate();
            },
            remove,
        }),
        [apiUrl, listUrl, projectId, revalidate, remove, toast, t],
    );
}
