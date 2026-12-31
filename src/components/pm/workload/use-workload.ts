'use client';

/**
 * Capacity and the workload read in the browser (Islestone module A21c;
 * Islestone's `components/workload/data/use-workload.ts`, sub-phase 3.5, same
 * licensor; its owner decisions 284, 285, 297 and 298): the one place the
 * Workload page, My Work's line and Settings → Workload read the grid, a
 * week's items, the default and members' capacity, and change them.
 *
 *   - Reads through `use-tenant-swr.ts` at the routes' own paths. The grid and
 *     a week never show what was read for another person or other weeks while
 *     the next answer is on its way (`keepPreviousData` off): both carry a
 *     title and acts that name whom they are about.
 *   - A work-item write anywhere reads every mounted workload read again
 *     (`registerWorkload` in `work-item-cache.ts`): the server computes the
 *     allocation, nothing places it in the cache.
 *   - Writes through `pmSend`; a change names the version read (`If-Match`).
 *     Removing a future capacity change goes through the undo toast: it leaves
 *     the members' table at once and the DELETE is sent when the window closes.
 *   - After any write every mounted workload and time-off read is read again.
 */
import { useTranslations } from 'next-intl';
import { useCallback, useEffect, useMemo, useRef } from 'react';
import { useSWRConfig } from 'swr';

import { useToast, useToastWithUndo } from '@/components/ui/hooks';
import { takeBackRemoval } from '@/components/ui/hooks/use-toast-with-undo';
import { registerWorkload } from '@/components/pm/work-items/data/work-item-cache';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { ApiClientError, pmSend } from '@/lib/pm/data/api-client';
import type { MemberCapacityData, MemberCapacityHistory, WorkloadCellData, WorkloadData, WorkloadMembersData, WorkloadSettingsData } from '@/lib/pm/workload/types';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

/** The people a workload read narrows to: never the figures of those shown. */
export interface WorkloadFilters {
    userId?: string;
    projectId?: string;
    teamId?: string;
    recipientListId?: string;
    over?: boolean;
}

export const WORKLOAD_PATHS = {
    grid: (from: string | null, weeks: number, filters: WorkloadFilters = {}) => {
        const q = new URLSearchParams({ weeks: String(weeks) });
        if (from) q.set('from', from);
        if (filters.userId) q.set('userId', filters.userId);
        if (filters.projectId) q.set('projectId', filters.projectId);
        if (filters.teamId) q.set('teamId', filters.teamId);
        if (filters.recipientListId) q.set('recipientListId', filters.recipientListId);
        if (filters.over) q.set('over', 'true');
        return `/pm/workload?${q.toString()}`;
    },
    cell: (userId: string, week: string) => `/pm/workload/cell?userId=${encodeURIComponent(userId)}&week=${encodeURIComponent(week)}`,
    settings: '/pm/workload-settings',
    members: '/pm/workload/members',
    capacity: (userId: string) => `/pm/members/${encodeURIComponent(userId)}/capacity`,
    capacityChange: (userId: string, id: string) => `/pm/members/${encodeURIComponent(userId)}/capacity/${encodeURIComponent(id)}`,
} as const;

/** Whether an SWR key is one of the workload reads (time off included). */
export function isWorkloadKey(key: unknown): boolean {
    if (typeof key !== 'string') return false;
    return key.includes('/pm/workload') || key.includes('/pm/time-off') || /\/pm\/members\/[^/?]+\/capacity/.test(key);
}

/** The refusal a person reads: the server's sentence, or `fallback`. */
export function workloadRefusal(err: unknown, fallback: string): string {
    return err instanceof ApiClientError && err.reason ? err.reason : fallback;
}

/** A burst of work-item writes costs one read. */
const COALESCE_MS = 300;

/** A work-item write reads `mutate` again. */
function useReReadOnWorkItemWrites(mutate: () => unknown) {
    const latest = useRef(mutate);
    useEffect(() => {
        latest.current = mutate;
    }, [mutate]);
    useEffect(() => {
        let timer: ReturnType<typeof setTimeout> | null = null;
        const unregister = registerWorkload({
            revalidate: () => {
                if (timer) clearTimeout(timer);
                timer = setTimeout(() => {
                    timer = null;
                    void latest.current();
                }, COALESCE_MS);
            },
        });
        return () => {
            if (timer) clearTimeout(timer);
            unregister();
        };
    }, []);
}

/** Everyone's weeks from `from` (`null`: the current week, on the server's clock). */
export function useWorkload(from: string | null, weeks: number, filters: WorkloadFilters = {}) {
    const swr = useTenantSWR<WorkloadData>(WORKLOAD_PATHS.grid(from, weeks, filters), {
        keepPreviousData: false,
        // Too much to place is an answer, not a blip.
        shouldRetryOnError: (err: unknown) => !(err instanceof ApiClientError && err.status === 422),
    });
    useReReadOnWorkItemWrites(swr.mutate);
    return swr;
}

/** The items that fill one person's week; `null` reads nothing. */
export function useWorkloadCell(cell: { userId: string; week: string } | null) {
    const swr = useTenantSWR<WorkloadCellData>(cell ? WORKLOAD_PATHS.cell(cell.userId, cell.week) : null, { keepPreviousData: false });
    useReReadOnWorkItemWrites(swr.mutate);
    return swr;
}

export const useWorkloadSettings = () => useTenantSWR<WorkloadSettingsData>(WORKLOAD_PATHS.settings);

/** Settings → Workload's members (`pm_workload.manage`); `enabled` false reads nothing. */
export const useWorkloadMembers = (enabled: boolean) => useTenantSWR<WorkloadMembersData>(enabled ? WORKLOAD_PATHS.members : null);

export const useMemberCapacity = (userId: string) => useTenantSWR<MemberCapacityHistory>(WORKLOAD_PATHS.capacity(userId), { keepPreviousData: false });

export interface CapacityInput {
    effectiveFrom: string;
    weeklyMinutes: number;
    calendarTeamId: string | null;
}

export function useWorkloadWrites() {
    const apiUrl = useTenantApiUrl();
    const { mutate } = useSWRConfig();
    const toast = useToast();
    const triggerUndo = useToastWithUndo();
    const t = useTranslations('modules.pm.workload.writes');

    const revalidate = useCallback(() => mutate((key) => isWorkloadKey(key)), [mutate]);

    return useMemo(() => {
        /** Answers `null`, or the refusal's sentence for the caller to show. */
        const put = async (path: string, body: unknown, version: number | undefined): Promise<string | null> => {
            try {
                await pmSend('PUT', apiUrl(path), body, version === undefined ? {} : { ifMatch: version });
                return null;
            } catch (err) {
                return workloadRefusal(err, t('failed'));
            } finally {
                await revalidate();
            }
        };
        return {
            /** The default weekly capacity; `version` 0 (no row yet) sends no If-Match. */
            setDefault: (defaultWeeklyMinutes: number, version: number) => put(WORKLOAD_PATHS.settings, { defaultWeeklyMinutes }, version > 0 ? version : undefined),
            /** A member's capacity from a Monday; `version` names that Monday's row when one exists. */
            setCapacity(userId: string, input: CapacityInput, version: number | undefined) {
                // One change a member and Monday: this write is of the row that waits to be removed.
                takeBackRemoval(`${WORKLOAD_PATHS.capacity(userId)}/${input.effectiveFrom}`);
                return put(WORKLOAD_PATHS.capacity(userId), input, version);
            },
            /** Remove a future capacity change, held behind the undo toast. */
            removeCapacity: (row: Pick<MemberCapacityData, 'id' | 'userId' | 'version' | 'effectiveFrom'>) => {
                const members = apiUrl(WORKLOAD_PATHS.members);
                triggerUndo({
                    message: t('capacityRemoved'),
                    subject: `${WORKLOAD_PATHS.capacity(row.userId)}/${row.effectiveFrom}`,
                    undoMessage: t('undo'),
                    removedFrom: [{ key: members, without: (read: WorkloadMembersData) => ({ ...read, members: read.members.map((m) => (m.next?.id === row.id ? { ...m, next: null } : m)) }) }],
                    action: () => pmSend('DELETE', apiUrl(WORKLOAD_PATHS.capacityChange(row.userId, row.id)), undefined, { ifMatch: row.version }),
                    onCommit: () => {
                        void mutate((key) => key !== members && isWorkloadKey(key));
                    },
                    onError: (err) => {
                        void revalidate();
                        toast.error(workloadRefusal(err, t('failed')));
                    },
                });
            },
        };
    }, [apiUrl, mutate, revalidate, t, toast, triggerUndo]);
}
