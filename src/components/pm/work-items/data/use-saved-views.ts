'use client';

/**
 * The PM module's saved views on a page (Islestone module A5c4; Islestone's
 * `use-saved-views.ts`, same licensor): the views a page offers
 * (`GET /pm/views`, one scope: a project, or the workspace's Work items page;
 * every scope for the Views page) and their writes, each followed by a fresh
 * read. A delete goes through the undo toast: the view leaves the menu at
 * once and the DELETE is sent from inside the toast's action. A change notice
 * of a view the reader may see reads the list again (A28b).
 */
import { useTranslations } from 'next-intl';
import { useCallback, useMemo } from 'react';
import { useSWRConfig } from 'swr';

import { useLiveRevalidate } from '@/components/pm/live/live-updates';
import { useToast, useToastWithUndo } from '@/components/ui/hooks';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { ApiClientError, pmSend } from '@/lib/pm/data/api-client';
import type { SavedViewData } from '@/lib/pm/work-items/types';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

export interface SavedViewsList {
    views: SavedViewData[];
    truncated: boolean;
}

/** `projectId` for a project's views; `null` for the workspace page's; `undefined` for every scope (the Views page). */
export function savedViewsPath(projectId: string | null | undefined): string {
    if (projectId === undefined) return '/pm/views?scope=all';
    return projectId ? `/pm/views?projectId=${encodeURIComponent(projectId)}` : '/pm/views?scope=workspace';
}

export interface SavedViewInput {
    name: string;
    visibility: 'PERSONAL' | 'SHARED';
    layout: SavedViewData['layout'];
    config: SavedViewData['config'];
}

const SAVED_VIEW_KINDS = ['savedView'] as const;

export function useSavedViews(projectId: string | null | undefined, enabled = true) {
    const path = savedViewsPath(projectId);
    useLiveRevalidate(enabled ? SAVED_VIEW_KINDS : [], () => [`${path}$`]);
    const { data, error, isLoading, mutate } = useTenantSWR<SavedViewsList>(enabled ? path : null);
    const { mutate: mutateKey } = useSWRConfig();
    const apiUrl = useTenantApiUrl();
    const toast = useToast();
    const triggerUndo = useToastWithUndo();
    const t = useTranslations('modules.pm.views');

    const refusal = useCallback((err: unknown) => (err instanceof ApiClientError && err.reason ? err.reason : t('failed')), [t]);
    const revalidateAll = useCallback(() => {
        void mutate();
        // The Views page lists every scope.
        void mutateKey(apiUrl(savedViewsPath(undefined)));
    }, [mutate, mutateKey, apiUrl]);

    const create = useCallback(
        async (input: SavedViewInput): Promise<SavedViewData | null> => {
            try {
                const saved = await pmSend<SavedViewData>('POST', apiUrl('/pm/views'), { ...input, projectId: projectId ?? null });
                revalidateAll();
                return saved;
            } catch (err) {
                toast.error(refusal(err));
                return null;
            }
        },
        [apiUrl, projectId, revalidateAll, toast, refusal],
    );

    const update = useCallback(
        async (id: string, input: Partial<SavedViewInput>): Promise<SavedViewData | null> => {
            try {
                const saved = await pmSend<SavedViewData>('PATCH', apiUrl(`/pm/views/${encodeURIComponent(id)}`), input);
                revalidateAll();
                return saved;
            } catch (err) {
                toast.error(refusal(err));
                return null;
            }
        },
        [apiUrl, revalidateAll, toast, refusal],
    );

    const remove = useCallback(
        (view: SavedViewData) => {
            let before: SavedViewsList | undefined;
            void mutate(
                (current) => {
                    before = current;
                    return current ? { ...current, views: current.views.filter((v) => v.id !== view.id) } : current;
                },
                { revalidate: false },
            );
            triggerUndo({
                message: t('deleted', { name: view.name }),
                undoMessage: t('undo'),
                action: () => pmSend('DELETE', apiUrl(`/pm/views/${encodeURIComponent(view.id)}`)),
                undoAction: () => {
                    void mutate(before, { revalidate: false });
                },
                onCommit: () => revalidateAll(),
                onError: (err) => {
                    void mutate(before, { revalidate: true });
                    toast.error(refusal(err));
                },
            });
        },
        [mutate, triggerUndo, t, apiUrl, revalidateAll, toast, refusal],
    );

    return useMemo(
        () => ({ views: data?.views ?? [], truncated: data?.truncated ?? false, error, isLoading, create, update, remove }),
        [data, error, isLoading, create, update, remove],
    );
}

/** One saved view by id (the `?view=` deep link); `null` skips the read. */
export function useSavedView(id: string | null) {
    return useTenantSWR<SavedViewData>(id ? `/pm/views/${encodeURIComponent(id)}` : null);
}
