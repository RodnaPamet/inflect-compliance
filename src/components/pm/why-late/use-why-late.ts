'use client';

/**
 * The reads behind "Why is this late?" (roadmap 7.5a): the answer for an item or
 * a milestone, and the same answer with one change tried on it.
 *
 * The server reads the whole project's timeline for each, so nothing here is
 * asked for by itself more than it must be: not on focus, not again after a
 * failure. It is asked again when the record it is about changes (`stamp`), and
 * for an item when somebody changes its relations (`live-work-items.ts`).
 */
import { useEffect, useRef } from 'react';

import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import type { WhatIfAsked, WhyLate } from '@/lib/pm/work-items/why-late';

export type WhyLateAbout = { kind: 'ITEM'; workItemId: string } | { kind: 'MILESTONE'; projectId: string; milestoneId: string };

export const whyLatePath = (about: WhyLateAbout): string =>
    about.kind === 'ITEM'
        ? `/pm/work-items/${encodeURIComponent(about.workItemId)}/why-late`
        : `/pm/projects/${encodeURIComponent(about.projectId)}/milestones/${encodeURIComponent(about.milestoneId)}/why-late`;

export function whatIfPath(about: WhyLateAbout, { workItemId, ...change }: WhatIfAsked): string {
    const query = new URLSearchParams({ workItemId });
    for (const [field, value] of Object.entries(change)) query.set(field, String(value));
    return `${whyLatePath(about)}?${query}`;
}

const ONCE = { revalidateOnFocus: false, revalidateOnReconnect: false, shouldRetryOnError: false, keepPreviousData: false } as const;

export function useWhyLate(about: WhyLateAbout, stamp: string): WhyLate | undefined {
    const { data, error, mutate } = useTenantSWR<WhyLate>(whyLatePath(about), ONCE);
    const asked = useRef(stamp);
    useEffect(() => {
        if (asked.current === stamp) return;
        asked.current = stamp;
        void mutate();
    }, [stamp, mutate]);
    return error ? undefined : data;
}

/**
 * The answer to one change; nothing is asked while `asked` is null. A plan that
 * no longer says a day (its items block each other by now, or the item was
 * closed) has no answer to it, which reads as a failure and not as a wait.
 * `again` asks the same once more.
 */
export function useWhatIf(about: WhyLateAbout, asked: WhatIfAsked | null) {
    const { data, error, isValidating, mutate } = useTenantSWR<WhyLate>(asked && whatIfPath(about, asked), ONCE);
    const answer = error ? undefined : (data?.whatIf ?? undefined);
    return { answer, failed: !answer && !isValidating && Boolean(error || data), again: () => void mutate() };
}
