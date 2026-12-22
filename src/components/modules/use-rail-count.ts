'use client';

/**
 * The count beside a module rail's entry (Islestone module A12f: PM's Inbox),
 * from the route its manifest names (`ModuleNavItem.count`). Loaded with the
 * rail, so a workspace that holds no module carries none of it.
 *
 * As the Calendar badge does (`use-calendar-badge.ts`): plain SWR on the
 * route's own address, so the desktop sidebar and the drawer share one
 * request, and whoever changes the count re-reads it by that address; a
 * failed read keeps the last count; nothing is read in the browser suites'
 * test mode, where an interval request keeps a page from settling.
 */
import useSWR from 'swr';

import { SUPPRESS_IN_TEST } from '@/components/layout/use-calendar-badge';
import { apiGet } from '@/lib/api-client';

const REFRESH_MS = 60_000;

/** The count, `99+` past 99, or undefined at zero, before the first answer and for an entry without one (`null`). */
export function useRailCount(url: string | null): string | number | undefined {
    const { data } = useSWR<{ count: number }>(SUPPRESS_IN_TEST ? null : url, (u: string) => apiGet<{ count: number }>(u), {
        refreshInterval: REFRESH_MS,
        revalidateOnFocus: true,
        keepPreviousData: true,
        errorRetryCount: 1,
    });
    const count = data?.count ?? 0;
    if (count <= 0) return undefined;
    return count > 99 ? '99+' : count;
}
