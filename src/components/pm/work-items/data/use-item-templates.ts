'use client';

/**
 * A PM project's item templates (Islestone module A7c3; Islestone's
 * `data/use-item-templates.ts`, same licensor): the live ones for the create
 * dialog's template picker, and every one, archived included, for the
 * templates manager. Read through `use-tenant-swr.ts` at the route's own
 * path; the manager's writes go through `pmSend` and read both lists again,
 * so the picker sees its changes. A delete goes through the undo toast: the
 * template leaves the list at once and the DELETE is sent when the window
 * closes.
 */
import { useTranslations } from 'next-intl';
import { useCallback, useMemo } from 'react';
import { useSWRConfig } from 'swr';

import { useToast, useToastWithUndo } from '@/components/ui/hooks';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { ApiClientError, pmSend } from '@/lib/pm/data/api-client';
import type { WorkItemTemplateData } from '@/lib/pm/work-items/types';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

export const itemTemplatesPath = (projectId: string, opts: { includeArchived?: boolean } = {}) =>
    `/pm/projects/${encodeURIComponent(projectId)}/item-templates${opts.includeArchived ? '?includeArchived=true' : ''}`;

/** A project's live item templates (the create dialog's picker); nothing is read without a project. */
export const useItemTemplates = (projectId: string | null) => useTenantSWR<WorkItemTemplateData[]>(projectId ? itemTemplatesPath(projectId) : null);

/** The templates manager's reads and writes: every template of the project, archived ones included. */
export function useItemTemplateManager(projectId: string, enabled = true) {
    const path = enabled ? itemTemplatesPath(projectId, { includeArchived: true }) : null;
    const { data, error, isLoading, mutate } = useTenantSWR<WorkItemTemplateData[]>(path);
    const apiUrl = useTenantApiUrl();
    const { mutate: mutateKey } = useSWRConfig();
    const toast = useToast();
    const triggerUndo = useToastWithUndo();
    const t = useTranslations('modules.pm.workItems.templates');

    const refresh = useCallback(async () => {
        await Promise.all([mutate(), mutateKey(apiUrl(itemTemplatesPath(projectId)))]);
    }, [mutate, mutateKey, apiUrl, projectId]);

    const run = useCallback(
        async <T,>(method: 'POST' | 'PATCH', sub: string, body: unknown): Promise<T | ApiClientError> => {
            try {
                const out = await pmSend<T>(method, apiUrl(`${itemTemplatesPath(projectId)}${sub}`), body);
                await refresh();
                return out;
            } catch (err) {
                if (err instanceof ApiClientError) return err;
                throw err;
            }
        },
        [apiUrl, projectId, refresh],
    );

    const remove = useCallback(
        (template: WorkItemTemplateData) => {
            let before: WorkItemTemplateData[] | undefined;
            void mutate(
                (current) => {
                    before = current;
                    return current?.filter((x) => x.id !== template.id);
                },
                { revalidate: false },
            );
            triggerUndo({
                message: t('deleted', { name: template.name }),
                undoMessage: t('undo'),
                action: () => pmSend('DELETE', apiUrl(`${itemTemplatesPath(projectId)}/${encodeURIComponent(template.id)}`)),
                undoAction: () => {
                    void mutate(before, { revalidate: false });
                },
                onCommit: () => {
                    void refresh();
                },
                onError: (err) => {
                    void mutate(before, { revalidate: true });
                    toast.error(err instanceof ApiClientError && err.reason ? err.reason : t('failed'));
                },
            });
        },
        [mutate, triggerUndo, t, apiUrl, projectId, refresh, toast],
    );

    return useMemo(
        () => ({
            templates: data ?? [],
            error,
            isLoading,
            create: (input: Record<string, unknown>) => run<WorkItemTemplateData>('POST', '', input),
            update: (id: string, input: Record<string, unknown>) => run<WorkItemTemplateData>('PATCH', `/${encodeURIComponent(id)}`, input),
            remove,
        }),
        [data, error, isLoading, run, remove],
    );
}
