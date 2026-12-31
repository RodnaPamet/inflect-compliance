'use client';

/**
 * Who can see a project, as the page reads and changes it (Islestone module 8.4d).
 * A change answers with the project as whoever made it sees it now, or with nothing
 * once they do not see it any more. Nothing here decides who may: the server says so
 * in what it answers (`canManage`, `isIn`).
 */
import { useMemo } from 'react';
import { useSWRConfig } from 'swr';

import { useChangeNotices } from '@/components/pm/live/live-updates';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { ApiClientError, pmSend, refusalReasonOf } from '@/lib/pm/data/api-client';
import type { MoveChangesSight, ProjectAccessChange, ProjectAccessData, ProjectAccessEnds } from '@/lib/pm/projects/access';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

const project = (projectId: string) => `/pm/projects/${encodeURIComponent(projectId)}`;

export const PROJECT_ACCESS_PATHS = {
    page: (keyPrefix: string) => `/pm/projects/${encodeURIComponent(keyPrefix)}/people`,
    access: (projectId: string) => `${project(projectId)}/access`,
    preview: (projectId: string) => `${project(projectId)}/access/preview`,
    people: (projectId: string) => `${project(projectId)}/people`,
    person: (projectId: string, userId: string) => `${project(projectId)}/people/${encodeURIComponent(userId)}`,
} as const;

/** What a change answers: what it ended, and how the project stands for whoever made it. */
interface Changed {
    ends: ProjectAccessEnds;
    access: ProjectAccessData | null;
}

export function useProjectAccess(projectId: string, initial: ProjectAccessData) {
    const read = useTenantSWR<ProjectAccessData>(PROJECT_ACCESS_PATHS.access(projectId), { fallbackData: initial });
    // Somebody else put people in or took them out while the page is open.
    useChangeNotices(['project'], () => void read.mutate());
    return read;
}

export function useProjectAccessWrites(projectId: string) {
    const apiUrl = useTenantApiUrl();
    const { mutate } = useSWRConfig();
    return useMemo(() => {
        const key = apiUrl(PROJECT_ACCESS_PATHS.access(projectId));
        const change = async (method: 'PUT' | 'POST' | 'DELETE', path: string, body?: unknown): Promise<Changed> => {
            const changed = await pmSend<Changed>(method, apiUrl(path), body);
            if (changed.access) await mutate(key, changed.access, { revalidate: false });
            return changed;
        };
        return {
            preview: (what: ProjectAccessChange) => pmSend<ProjectAccessEnds>('POST', apiUrl(PROJECT_ACCESS_PATHS.preview(projectId)), what),
            makePrivate: (userIds: readonly string[]) => change('PUT', PROJECT_ACCESS_PATHS.access(projectId), { isPrivate: true, userIds }),
            openIt: () => change('PUT', PROJECT_ACCESS_PATHS.access(projectId), { isPrivate: false }),
            add: (userIds: readonly string[]) => change('POST', PROJECT_ACCESS_PATHS.people(projectId), { userIds }),
            takeOut: (userId: string) => change('DELETE', PROJECT_ACCESS_PATHS.person(projectId, userId)),
        };
    }, [apiUrl, mutate, projectId]);
}

/** The server's sentence, or the fallback. */
export const accessRefusal = (err: unknown, fallback: string): string => (err instanceof ApiClientError && err.reason ? err.reason : fallback);

/** What a refused move would change for people (409 `MOVE_CHANGES_WHO_SEES`), or null for any other refusal. */
export function sightOfRefusedMove(err: unknown): MoveChangesSight | null {
    return refusalReasonOf(err) === 'MOVE_CHANGES_WHO_SEES' ? ((err as ApiClientError).details as MoveChangesSight) : null;
}
