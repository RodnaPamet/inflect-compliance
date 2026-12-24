'use client';

/**
 * Time entries and the timer in the browser (Islestone module A19d;
 * Islestone's `components/time/data/use-time.ts` and `use-work-item-time.ts`,
 * sub-phase 3.4b, same licensor; its owner decisions 262, 263, 266 and 277):
 * the one place My time, the item's Time panel and the module's timer bar read
 * and write time.
 *
 *   - Reads through `use-tenant-swr.ts` at the routes' own paths: a week, an
 *     item's time, and the running timer, read again on window focus, so a
 *     timer started on another device shows within one focus.
 *   - Writes through `pmSend`; a change sends the entry's version as
 *     `If-Match`. A delete goes through the undo toast: the entry leaves
 *     every mounted read at once and the DELETE is sent when the window
 *     closes. After any write every mounted time read is read again: a week,
 *     the timer and an item's time all move together.
 */
import { useTranslations } from 'next-intl';
import { useCallback, useMemo } from 'react';
import { useSWRConfig } from 'swr';

import { useToast, useToastWithUndo } from '@/components/ui/hooks';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { ApiClientError, pmSend } from '@/lib/pm/data/api-client';
import type { RunningTimerData, StoppedTimerData, TimeEntryData, TimeWeekData, WorkItemTimeData } from '@/lib/pm/time/entries';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

export const TIME_PATHS = {
    entries: '/pm/time-entries',
    entry: (id: string) => `/pm/time-entries/${encodeURIComponent(id)}`,
    week: (week: string) => `/pm/time-entries?week=${encodeURIComponent(week)}`,
    timer: '/pm/time-entries/timer',
    stop: '/pm/time-entries/timer/stop',
    ofItem: (itemId: string, cursor?: string) => `/pm/work-items/${encodeURIComponent(itemId)}/time${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`,
} as const;

/** Whether an SWR key is one of the time reads. */
export function isTimeKey(key: unknown): boolean {
    return typeof key === 'string' && (key.includes('/pm/time-entries') || /\/pm\/work-items\/[^/?]+\/time(?:\?|$)/.test(key));
}

/** Whether an SWR key is a timesheet, settings, rates or totals read (A20): what a change of time also moves. */
export function isTimesheetKey(key: unknown): boolean {
    return typeof key === 'string' && ['/pm/timesheets', '/pm/time-settings', '/pm/time-totals', '/pm/billable-rates'].some((path) => key.includes(path));
}

/** The caller's own week; nothing is read for `null`. */
export function useTimeWeek(week: string | null) {
    return useTenantSWR<TimeWeekData>(week ? TIME_PATHS.week(week) : null);
}

/** An item's time, a page of entries at a time; nothing is read for `null`. */
export function useWorkItemTime(itemId: string | null, cursor?: string) {
    return useTenantSWR<WorkItemTimeData>(itemId ? TIME_PATHS.ofItem(itemId, cursor) : null);
}

/** The caller's running timer, read again whenever the window gains focus; `enabled` false reads nothing. */
export function useRunningTimer(enabled: boolean) {
    return useTenantSWR<{ timer: RunningTimerData | null }>(enabled ? TIME_PATHS.timer : null, { revalidateOnFocus: true, dedupingInterval: 2_000 });
}

export interface TimeEntryBody {
    workDate: string;
    minutes: number;
    /** Left out, a new entry takes the project's default (Islestone's decision 271). */
    billable?: boolean;
    description: string | null;
}

/** The refusal a person reads: the server's sentence, or `fallback`. */
export function timeRefusal(err: unknown, fallback: string): string {
    return err instanceof ApiClientError && err.reason ? err.reason : fallback;
}

/** A cached time read without the entry `id`, its totals smaller by the entry's minutes; the timer's read is empty when it was the timer. */
export function withoutEntry(current: unknown, id: string): unknown {
    if (typeof current !== 'object' || current === null) return current;
    if ('timer' in current) return (current as { timer: RunningTimerData | null }).timer?.entry.id === id ? { timer: null } : current;
    if (!Array.isArray((current as { entries?: unknown }).entries)) return current;
    if ('weekStart' in current) {
        const week = current as TimeWeekData;
        const gone = week.entries.find((e) => e.id === id);
        if (!gone) return current;
        const minutes = gone.minutes ?? 0;
        return {
            ...week,
            entries: week.entries.filter((e) => e.id !== id),
            dayTotals: week.dayTotals.map((d) => (d.date === gone.workDate ? { ...d, minutes: d.minutes - minutes } : d)),
            totalMinutes: week.totalMinutes - minutes,
        } satisfies TimeWeekData;
    }
    const time = current as WorkItemTimeData;
    const gone = time.entries.find((e) => e.id === id);
    if (!gone) return current;
    const minutes = gone.minutes ?? 0;
    return {
        ...time,
        entries: time.entries.filter((e) => e.id !== id),
        totalMinutes: time.totalMinutes === null ? null : time.totalMinutes - minutes,
        ownMinutes: time.ownMinutes - minutes,
    } satisfies WorkItemTimeData;
}

export function useTimeWrites() {
    const apiUrl = useTenantApiUrl();
    const { mutate } = useSWRConfig();
    const toast = useToast();
    const triggerUndo = useToastWithUndo();
    const t = useTranslations('modules.pm.time');

    /** Every time read again, and the timesheet's, whose sums the time makes. */
    const revalidate = useCallback(() => mutate((key) => isTimeKey(key) || isTimesheetKey(key)), [mutate]);

    /** Send a write, read every time read again (after a refusal too: another tab may have changed it), and pass the refusal on. */
    const send = useCallback(
        async <T,>(method: 'POST' | 'PATCH', path: string, body: unknown, ifMatch?: number): Promise<T> => {
            try {
                return await pmSend<T>(method, apiUrl(path), body, ifMatch === undefined ? {} : { ifMatch });
            } finally {
                await revalidate();
            }
        },
        [apiUrl, revalidate],
    );

    /** Delete one's own entry (decision 277), held behind the undo toast. */
    const remove = useCallback(
        (entry: Pick<TimeEntryData, 'id'>) => {
            void mutate(isTimeKey, (current: unknown) => withoutEntry(current, entry.id), { revalidate: false });
            triggerUndo({
                message: t('writes.deleted'),
                undoMessage: t('writes.undo'),
                action: () => pmSend('DELETE', apiUrl(TIME_PATHS.entry(entry.id))),
                undoAction: () => {
                    void revalidate();
                },
                onCommit: () => {
                    void revalidate();
                },
                onError: (err) => {
                    void revalidate();
                    toast.error(timeRefusal(err, t('failed')));
                },
            });
        },
        [mutate, triggerUndo, t, apiUrl, revalidate, toast],
    );

    return useMemo(
        () => ({
            add: (workItemId: string, body: TimeEntryBody) => send<TimeEntryData>('POST', TIME_PATHS.entries, { workItemId, ...body }),
            change: (entry: Pick<TimeEntryData, 'id' | 'version'>, body: TimeEntryBody) => send<TimeEntryData>('PATCH', TIME_PATHS.entry(entry.id), body, entry.version),
            remove,
            /** Start a timer on an item, counted on today in this browser's zone. */
            startTimer: (workItemId: string) => send<RunningTimerData>('POST', TIME_PATHS.timer, { workItemId, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone }),
            /** Stop it, with the minutes it counted, or the fewer the person states. */
            stopTimer: (minutes?: number) => send<StoppedTimerData>('POST', TIME_PATHS.stop, minutes === undefined ? {} : { minutes }),
        }),
        [send, remove],
    );
}
