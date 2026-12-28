'use client';

/**
 * Time off in the browser (Islestone module A21c; Islestone's
 * `components/workload/data/use-time-off.ts`, sub-phase 3.5, same licensor;
 * its owner decisions 286 to 289 and 303): the one place the Workload page's
 * "My capacity and time off" and Settings → Workload read and write a person's
 * dates.
 *
 *   - Reads `/pm/time-off?from&to&userId`. The type is on a date only when the
 *     server sent it (the person, or a holder of `pm_workload.manage`);
 *     nothing here decides that. What was read for another range or person is
 *     never shown in the meantime (`keepPreviousData` off): the dates' versions
 *     are what a write replaces.
 *   - Writes are batches that carry each date's version in the body (none for
 *     a new date), all or nothing. Removing dates goes through the undo toast:
 *     they leave the calendar at once and the request is sent when the window
 *     closes.
 */
import { useTranslations } from 'next-intl';
import { useCallback, useMemo } from 'react';
import { useSWRConfig } from 'swr';

import { useToast, useToastWithUndo } from '@/components/ui/hooks';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { pmSend } from '@/lib/pm/data/api-client';
import type { TimeOffType } from '@/lib/pm/workload/time-off';
import type { TimeOffData } from '@/lib/pm/workload/types';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

import { isWorkloadKey, workloadRefusal } from './use-workload';

export interface TimeOffWindow extends TimeOffData {
    calendar: { workingWeekdays: number[]; holidays: string[] };
}

export const TIME_OFF_PATHS = {
    read: (from: string, to: string, userId?: string) =>
        `/pm/time-off?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}${userId ? `&userId=${encodeURIComponent(userId)}` : ''}`,
    days: '/pm/time-off/days',
    remove: '/pm/time-off/days/remove',
} as const;

/** A person's dates in a range; `null` reads nothing. */
export function useTimeOff(range: { from: string; to: string } | null, userId?: string) {
    return useTenantSWR<TimeOffWindow>(range ? TIME_OFF_PATHS.read(range.from, range.to, userId) : null, { keepPreviousData: false });
}

export interface TimeOffDayWrite {
    day: string;
    minutes: number | null;
    type: TimeOffType;
    /** The version read; absent for a date with no time off yet. */
    version?: number;
}

/** `userId`: another member's dates (a holder of `pm_workload.manage`); one's own when absent. */
export function useTimeOffWrites(userId?: string) {
    const apiUrl = useTenantApiUrl();
    const { mutate } = useSWRConfig();
    const toast = useToast();
    const triggerUndo = useToastWithUndo();
    const t = useTranslations('modules.pm.workload.writes');

    const revalidate = useCallback(() => mutate((key) => isWorkloadKey(key)), [mutate]);

    return useMemo(() => {
        const whose = userId ? { userId } : {};
        return {
            /** Record or replace dates in one batch. Answers `null`, or the refusal's sentence for the caller to show. */
            setDays: async (rows: readonly TimeOffDayWrite[]): Promise<string | null> => {
                try {
                    await pmSend('PUT', apiUrl(TIME_OFF_PATHS.days), {
                        ...whose,
                        days: rows.map((d) => ({ day: d.day, minutes: d.minutes, type: d.type, ...(d.version !== undefined ? { version: d.version } : {}) })),
                    });
                    return null;
                } catch (err) {
                    return workloadRefusal(err, t('failed'));
                } finally {
                    await revalidate();
                }
            },
            /** Remove dates for good, held behind the undo toast. */
            removeDays: (rows: readonly { day: string; version: number }[]) => {
                if (rows.length === 0) return;
                const gone = new Set(rows.map((d) => d.day));
                void mutate(
                    (key) => typeof key === 'string' && key.includes('/pm/time-off?') && (userId ? key.endsWith(`&userId=${encodeURIComponent(userId)}`) : !key.includes('&userId=')),
                    (read: TimeOffWindow | undefined) => (read ? { ...read, days: read.days.filter((d) => !gone.has(d.day)) } : read),
                    { revalidate: false },
                );
                triggerUndo({
                    message: t('timeOffRemoved', { count: rows.length }),
                    undoMessage: t('undo'),
                    action: () => pmSend('POST', apiUrl(TIME_OFF_PATHS.remove), { ...whose, days: rows.map((d) => ({ day: d.day, version: d.version })) }),
                    undoAction: () => {
                        void revalidate();
                    },
                    onCommit: () => {
                        void revalidate();
                    },
                    onError: (err) => {
                        void revalidate();
                        toast.error(workloadRefusal(err, t('failed')));
                    },
                });
            },
        };
    }, [apiUrl, mutate, revalidate, t, toast, triggerUndo, userId]);
}
