'use client';

/**
 * The Status page's one read (Islestone module 7.4a): `GET
 * /pm/projects/:id/status` for a period. A refusal over a bound is an answer,
 * never retried (`tooLargeOf`), and another period's figures are never shown
 * under these dates.
 */
import { tooLargeOf } from '@/components/pm/analytics/use-analytics';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import type { ProjectStatusResponse } from '@/lib/pm/status/types';

export interface StatusDates {
    from: string;
    to: string;
}

export const statusPath = (projectId: string, { from, to }: StatusDates) => `/pm/projects/${encodeURIComponent(projectId)}/status?${new URLSearchParams({ from, to })}`;

export function useProjectStatus(projectId: string, dates: StatusDates) {
    const { data, error, isLoading } = useTenantSWR<ProjectStatusResponse>(statusPath(projectId, dates), {
        keepPreviousData: false,
        // The whole project is read for it: a glance at another tab does not ask again.
        revalidateOnFocus: false,
        shouldRetryOnError: (err: unknown) => tooLargeOf(err) === null,
    });
    return { data: error ? undefined : data, error, isLoading, tooLarge: tooLargeOf(error) };
}
