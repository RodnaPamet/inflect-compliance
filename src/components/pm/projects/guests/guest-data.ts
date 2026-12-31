'use client';

/**
 * The guests of a project as its page about people reads and changes them (Islestone
 * module 8.4g). Every change answers with the list as it stands, so the page never
 * guesses. Nothing here decides who may: the server says so (`canManage`, `levels`).
 */
import { useMemo } from 'react';
import { useSWRConfig } from 'swr';

import { useChangeNotices } from '@/components/pm/live/live-updates';
import { apiGet } from '@/lib/api-client';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import type { PmGuestLevel } from '@/lib/modules/pm/contract/guest-routes';
import { pmSend } from '@/lib/pm/data/api-client';
import type { GuestEnded, GuestEnds, GuestInvited, GuestLevelChanged, ProjectGuestsData } from '@/lib/pm/guests/types';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

const project = (projectId: string) => `/pm/projects/${encodeURIComponent(projectId)}`;

export const PROJECT_GUEST_PATHS = {
    guests: (projectId: string) => `${project(projectId)}/guests`,
    guest: (projectId: string, userId: string) => `${project(projectId)}/guests/${encodeURIComponent(userId)}`,
    ends: (projectId: string, userId: string) => `${project(projectId)}/guests/${encodeURIComponent(userId)}/ends`,
    invites: (projectId: string) => `${project(projectId)}/guest-invites`,
    invite: (projectId: string, inviteId: string) => `${project(projectId)}/guest-invites/${encodeURIComponent(inviteId)}`,
} as const;

export function useProjectGuests(projectId: string, initial: ProjectGuestsData) {
    const read = useTenantSWR<ProjectGuestsData>(PROJECT_GUEST_PATHS.guests(projectId), { fallbackData: initial });
    // Somebody else let a guest in, or one accepted, while the page is open.
    useChangeNotices(['project'], () => void read.mutate());
    return read;
}

export function useProjectGuestWrites(projectId: string) {
    const apiUrl = useTenantApiUrl();
    const { mutate } = useSWRConfig();
    return useMemo(() => {
        const kept = async <T extends { guests: ProjectGuestsData }>(answer: T): Promise<T> => {
            await mutate(apiUrl(PROJECT_GUEST_PATHS.guests(projectId)), answer.guests, { revalidate: false });
            return answer;
        };
        return {
            invite: async (email: string, level: PmGuestLevel, firmId: string | null) =>
                kept(await pmSend<GuestInvited>('POST', apiUrl(PROJECT_GUEST_PATHS.invites(projectId)), { email, level, ...(firmId ? { firmId } : {}) })),
            /** A firm the workspace has no record of yet, made while somebody from it is invited (8.4h). */
            createFirm: async (name: string) => (await pmSend<{ firmId: string }>('POST', apiUrl('/pm/firms'), { name })).firmId,
            withdraw: async (inviteId: string) => kept({ guests: await pmSend<ProjectGuestsData>('DELETE', apiUrl(PROJECT_GUEST_PATHS.invite(projectId, inviteId))) }),
            change: async (userId: string, level: PmGuestLevel) => kept(await pmSend<GuestLevelChanged>('PATCH', apiUrl(PROJECT_GUEST_PATHS.guest(projectId, userId)), { level })),
            ends: (userId: string) => apiGet<GuestEnds>(apiUrl(PROJECT_GUEST_PATHS.ends(projectId, userId))),
            end: async (userId: string) => kept(await pmSend<GuestEnded>('DELETE', apiUrl(PROJECT_GUEST_PATHS.guest(projectId, userId)))),
        };
    }, [apiUrl, mutate, projectId]);
}
