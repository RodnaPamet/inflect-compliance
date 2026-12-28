'use client';

/**
 * A PM project's custom-field definitions for the field manager (Islestone
 * module A5c; Islestone's `use-custom-fields.ts`, same licensor):
 * `GET /pm/projects/:id/custom-fields?includeArchived=true` and the writes, each
 * followed by a fresh read. Every write also revalidates the views' own read
 * of the project's live fields (`useProjectCustomFields`, the key the detail
 * shares), and the field manager asks the page to refresh when it closes, so
 * the page's configuration carries the new fields.
 */
import { useTranslations } from 'next-intl';
import { useCallback, useMemo } from 'react';
import { useSWRConfig } from 'swr';

import { useToast, useToastWithUndo } from '@/components/ui/hooks';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { ApiClientError, pmSend } from '@/lib/pm/data/api-client';
import type { CustomFieldType } from '@/lib/pm/work-items/custom-fields';
import type { ViewCustomField } from '@/lib/pm/work-items/types';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

export interface ManagedOption {
    id: string;
    name: string;
    color: string | null;
    sortKey: string;
    archived: boolean;
}

export interface ManagedField {
    id: string;
    projectId: string;
    name: string;
    type: CustomFieldType;
    sortKey: string;
    archived: boolean;
    options: ManagedOption[];
}

const fieldsPath = (projectId: string) => `/pm/projects/${encodeURIComponent(projectId)}/custom-fields`;
/** The manager's read, archived fields included; the route takes `true` or `false`, nothing else. */
export const managedFieldsPath = (projectId: string) => `${fieldsPath(projectId)}?includeArchived=true`;

export function useCustomFields(projectId: string, enabled = true) {
    const path = enabled ? managedFieldsPath(projectId) : null;
    const { data, error, isLoading, mutate } = useTenantSWR<ManagedField[]>(path);
    const apiUrl = useTenantApiUrl();
    const toast = useToast();
    const triggerUndo = useToastWithUndo();
    const t = useTranslations('modules.pm.workItems.customFields');
    const { mutate: mutateKey } = useSWRConfig();
    /** The manager's own list (archived included) and the views' list of live fields. */
    const refresh = useCallback(async () => {
        await Promise.all([mutate(), mutateKey(apiUrl(fieldsPath(projectId)))]);
    }, [mutate, mutateKey, apiUrl, projectId]);

    const run = useCallback(
        async <T,>(method: 'POST' | 'PATCH' | 'DELETE', sub: string, body?: unknown): Promise<T | null> => {
            try {
                const out = await pmSend<T>(method, apiUrl(`${fieldsPath(projectId)}${sub}`), body);
                await refresh();
                return out;
            } catch (err) {
                toast.error(err instanceof ApiClientError && err.reason ? err.reason : t('failed'));
                return null;
            }
        },
        [apiUrl, projectId, refresh, toast, t],
    );

    const removeOption = useCallback(
        (field: ManagedField, option: ManagedOption) => {
            let before: ManagedField[] | undefined;
            void mutate(
                (current) => {
                    before = current;
                    return current?.map((f) => (f.id === field.id ? { ...f, options: f.options.filter((o) => o.id !== option.id) } : f));
                },
                { revalidate: false },
            );
            triggerUndo({
                message: t('optionDeleted', { name: option.name }),
                undoMessage: t('undo'),
                action: () => pmSend('DELETE', apiUrl(`${fieldsPath(projectId)}/${field.id}/options/${option.id}`)),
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
        [mutate, refresh, triggerUndo, t, apiUrl, projectId, toast],
    );

    return useMemo(
        () => ({
            fields: data ?? [],
            error,
            isLoading,
            createField: (input: { name: string; type: CustomFieldType; options?: Array<{ name: string }> }) => run<ManagedField>('POST', '', input),
            updateField: (fieldId: string, input: { name?: string; archived?: boolean; position?: { afterId?: string; beforeId?: string } }) =>
                run<ManagedField>('PATCH', `/${fieldId}`, input),
            addOption: (fieldId: string, name: string) => run<ManagedField>('POST', `/${fieldId}/options`, { name }),
            updateOption: (fieldId: string, optionId: string, input: { name?: string; archived?: boolean }) =>
                run<ManagedField>('PATCH', `/${fieldId}/options/${optionId}`, input),
            removeOption,
        }),
        [data, error, isLoading, run, removeOption],
    );
}

/**
 * A project's live fields for the detail (page and sheet), read from the API
 * so the detail shows them wherever it is opened, the lists across projects
 * included (whose page configuration carries no fields).
 */
export function useProjectCustomFields(projectId: string | undefined): ViewCustomField[] {
    const { data } = useTenantSWR<ManagedField[]>(projectId ? fieldsPath(projectId) : null);
    return useMemo(
        () =>
            (data ?? []).map((f) => ({
                id: f.id,
                projectId: f.projectId,
                name: f.name,
                type: f.type,
                archived: f.archived,
                options: f.options.map((o) => ({ id: o.id, name: o.name, color: o.color, archived: o.archived })),
            })),
        [data],
    );
}
