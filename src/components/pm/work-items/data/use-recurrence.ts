'use client';

/**
 * A PM work item's place in a series (Islestone module A7d2; Islestone's
 * `data/use-recurrence.ts`, same licensor): the repeat set on it and the
 * series it is an occurrence of, read through `use-tenant-swr.ts` at the
 * route's own path, with what the viewer may do asked on the server.
 * Setting, changing, holding and resuming go through `pmSend`, then the read
 * is refreshed; stopping goes through the undo toast: the DELETE is sent when
 * the window closes. A repeat row carries no version, so no `If-Match`.
 */
import { useTranslations } from 'next-intl';
import { useCallback, useMemo } from 'react';

import { useToast, useToastWithUndo } from '@/components/ui/hooks';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { ApiClientError, pmSend } from '@/lib/pm/data/api-client';
import type { RecurrenceData, RecurrenceFrequencyName, WorkItemSeriesData } from '@/lib/pm/work-items/types';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

export interface RepeatInput {
    frequency: RecurrenceFrequencyName;
    interval: number;
    weekdays: number[];
    endsOn: string | null;
    maxOccurrences: number | null;
    leadDays: number;
    onHold?: boolean;
}

export const seriesPath = (itemId: string) => `/pm/work-items/${encodeURIComponent(itemId)}/recurrence`;

export function useWorkItemSeries(itemId: string) {
    const path = seriesPath(itemId);
    const { data, error, isLoading, mutate } = useTenantSWR<WorkItemSeriesData>(path);
    const apiUrl = useTenantApiUrl();
    const toast = useToast();
    const triggerUndo = useToastWithUndo();
    const t = useTranslations('modules.pm.workItems.repeat');

    const save = useCallback(
        async (input: RepeatInput): Promise<RecurrenceData | ApiClientError> => {
            try {
                const rule = await pmSend<RecurrenceData>('PUT', apiUrl(path), input);
                await mutate();
                return rule;
            } catch (err) {
                if (err instanceof ApiClientError) return err;
                throw err;
            }
        },
        [apiUrl, path, mutate],
    );

    const stop = useCallback(() => {
        let before: WorkItemSeriesData | undefined;
        void mutate(
            (current) => {
                before = current;
                return current ? { ...current, rule: null } : current;
            },
            { revalidate: false },
        );
        triggerUndo({
            message: t('stopped'),
            undoMessage: t('undo'),
            action: () => pmSend('DELETE', apiUrl(path)),
            undoAction: () => {
                void mutate(before, { revalidate: false });
            },
            onCommit: () => {
                void mutate();
            },
            onError: (err) => {
                void mutate(before, { revalidate: true });
                toast.error(err instanceof ApiClientError && err.reason ? err.reason : t('failed'));
            },
        });
    }, [mutate, triggerUndo, t, apiUrl, path, toast]);

    return useMemo(() => ({ series: data, error, isLoading, save, stop }), [data, error, isLoading, save, stop]);
}
