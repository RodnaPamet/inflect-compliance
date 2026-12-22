'use client';

/**
 * The checklists' reads and writes in the browser (Islestone module A33c; Islestone's
 * `use-checklists.ts`, same licensor). Reads go through the tenant SWR cache at the
 * routes' own paths and are read again on a `checklist` change notice; a write reads
 * again what it changed. A save names the version it was based on (`If-Match`).
 * Archiving is not a delete: it is confirmed and sent at once, and restore brings the
 * checklist back.
 *
 * Nothing here decides who may write: the pages receive the affordances, asked on the
 * server.
 */
import { useCallback } from 'react';
import { useSWRConfig } from 'swr';

import { useLiveRevalidate } from '@/components/pm/live/live-updates';
import { pmSend } from '@/lib/pm/data/api-client';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import {
    checklistReadPath,
    checklistVersionsPath,
    checklistWritePath,
    projectChecklistsApiPath,
    workspaceChecklistsApiPath,
    type ChecklistContentInput,
    type ChecklistData,
    type ChecklistSaveResult,
    type ChecklistSummary,
    type ChecklistVersionSummary,
} from '@/lib/pm/checklists/types';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

/** Whose checklists a page lists: every readable one, or one project's own. */
export type ChecklistListScope = { kind: 'all' } | { kind: 'project'; projectId: string };

export function checklistListPath(scope: ChecklistListScope): string {
    return `${scope.kind === 'all' ? workspaceChecklistsApiPath() : projectChecklistsApiPath(scope.projectId)}?includeArchived=1`;
}

const CHECKLIST_KINDS = ['checklist'] as const;

export function useChecklistList(scope: ChecklistListScope, fallback?: ChecklistSummary[]) {
    useLiveRevalidate(CHECKLIST_KINDS, () => [checklistListPath(scope)]);
    return useTenantSWR<ChecklistSummary[]>(checklistListPath(scope), fallback ? { fallbackData: fallback } : undefined);
}

export function useChecklist(checklistId: string | null, fallback?: ChecklistData) {
    return useTenantSWR<ChecklistData>(checklistId ? checklistReadPath(checklistId) : null, fallback ? { fallbackData: fallback } : undefined);
}

export function useChecklistVersions(checklistId: string | null) {
    return useTenantSWR<ChecklistVersionSummary[]>(checklistId ? checklistVersionsPath(checklistId) : null);
}

export function useChecklistWrites() {
    const apiUrl = useTenantApiUrl();
    const { mutate } = useSWRConfig();

    /** Re-read every checklist read: lists, the checklist and its versions. */
    const revalidate = useCallback(
        () => {
            const prefix = apiUrl('');
            return mutate((key) => typeof key === 'string' && key.startsWith(prefix) && key.includes('/checklists'));
        },
        [mutate, apiUrl],
    );

    const create = useCallback(
        async (projectId: string | null, content: ChecklistContentInput): Promise<ChecklistSaveResult> => {
            const path = projectId === null ? workspaceChecklistsApiPath() : projectChecklistsApiPath(projectId);
            const result = await pmSend<ChecklistSaveResult>('POST', apiUrl(path), content);
            await revalidate();
            return result;
        },
        [apiUrl, revalidate],
    );

    const save = useCallback(
        async (checklist: Pick<ChecklistSummary, 'id' | 'projectId' | 'currentVersionNumber'>, content: ChecklistContentInput): Promise<ChecklistSaveResult> => {
            const result = await pmSend<ChecklistSaveResult>('PUT', apiUrl(checklistWritePath(checklist)), content, { ifMatch: checklist.currentVersionNumber });
            await mutate(apiUrl(checklistReadPath(checklist.id)), result.checklist, { revalidate: false });
            await revalidate();
            return result;
        },
        [apiUrl, mutate, revalidate],
    );

    const setArchived = useCallback(
        async (checklist: Pick<ChecklistSummary, 'id' | 'projectId'>, archived: boolean): Promise<ChecklistSummary> => {
            const result = await pmSend<ChecklistSummary>('POST', apiUrl(`${checklistWritePath(checklist)}/${archived ? 'archive' : 'restore'}`));
            // The answer is the checklist as it now stands: the editor shows it
            // archived (or restored) from it, not from the re-read that follows.
            await mutate(
                apiUrl(checklistReadPath(checklist.id)),
                (current: ChecklistData | undefined) => (current ? { ...current, ...result } : current),
                { revalidate: false },
            );
            await revalidate();
            return result;
        },
        [apiUrl, mutate, revalidate],
    );

    return { create, save, setArchived };
}
