'use client';

/**
 * Timesheets, billable rates and Time totals in the browser (Islestone module
 * A20c; Islestone's `components/time/data/use-timesheets.ts` and
 * `use-time-totals.ts`, sub-phases 3.4c and 3.4d, same licensor; its owner
 * decisions 256 and 268 to 275): the one place My time's status line, the
 * Timesheets and Time totals pages, the settings and a project's rates read
 * and write them.
 *
 *   - Reads through `use-tenant-swr.ts` at the routes' own paths.
 *   - Writes through `pmSend`; each act on a week sends its version as
 *     `If-Match`. A write answers `null`, or the refusal's sentence for the
 *     caller to show, and reads every time and timesheet read again.
 *   - Removing a rate that is not yet in force goes through the undo toast:
 *     the DELETE is sent when the window closes. A return and a reopening ask
 *     for their explanation first; nothing else here deletes.
 */
import { useTranslations } from 'next-intl';
import { useCallback, useMemo, useState } from 'react';
import { useSWRConfig } from 'swr';

import { useToast, useToastWithUndo } from '@/components/ui/hooks';
import { takeBackRemoval } from '@/components/ui/hooks/use-toast-with-undo';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { apiGet } from '@/lib/api-client';
import { pmSend } from '@/lib/pm/data/api-client';
import type { TimeExportFormat } from '@/lib/pm/time/export';
import type { TimeSettingsData, TimesheetData, TimesheetDetailData, TimesheetListData, TimesheetListRow, TimesheetWeekData } from '@/lib/pm/time/timesheets';
import type { BillableRateData, BillableRatesData, TimeTotalsData, TimeTotalsFilter, TimeTotalsGroupBy } from '@/lib/pm/time/totals';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

import { isTimeKey, isTimesheetKey, timeRefusal } from './use-time';

/** Which rates: the workspace's, a project's or a member's. */
export type RateScope = { level: 'WORKSPACE' } | { level: 'PROJECT'; projectId: string } | { level: 'MEMBER'; userId: string };

/** Which weeks the Timesheets page lists. */
export type TimesheetsView = 'SUBMITTED' | 'DECIDED';

/** A filter as the totals' query names it. */
export function totalsQuery(filter: TimeTotalsFilter): string {
    const q = new URLSearchParams({ from: filter.from, to: filter.to });
    if (filter.projectId) q.set('projectId', filter.projectId);
    if (filter.userId) q.set('userId', filter.userId);
    if (filter.billable !== undefined) q.set('billable', String(filter.billable));
    return q.toString();
}

export const TIMESHEET_PATHS = {
    submit: '/pm/timesheets',
    list: (view: TimesheetsView, cursor?: string) => `/pm/timesheets?status=${view}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
    week: (week: string) => `/pm/timesheets/week?week=${encodeURIComponent(week)}`,
    one: (id: string) => `/pm/timesheets/${encodeURIComponent(id)}`,
    act: (id: string, act: 'approve' | 'reopen' | 'return' | 'withdraw') => `/pm/timesheets/${encodeURIComponent(id)}/${act}`,
    settings: '/pm/time-settings',
    totals: (filter: TimeTotalsFilter, groupBy: TimeTotalsGroupBy) => `/pm/time-totals?${totalsQuery(filter)}&groupBy=${groupBy}`,
    /** The entries behind the filter as a file: a download, never read through the cache. */
    export: (filter: TimeTotalsFilter, format: TimeExportFormat) => `/pm/time-totals/export?${totalsQuery(filter)}&format=${format}`,
    rates: '/pm/billable-rates',
    rate: (id: string) => `/pm/billable-rates/${encodeURIComponent(id)}`,
    ratesOf: (scope: RateScope) =>
        scope.level === 'WORKSPACE'
            ? '/pm/billable-rates/workspace'
            : scope.level === 'PROJECT'
              ? `/pm/projects/${encodeURIComponent(scope.projectId)}/billable-rates`
              : `/pm/members/${encodeURIComponent(scope.userId)}/billable-rates`,
    project: (id: string) => `/pm/projects/${encodeURIComponent(id)}`,
    billableDefault: (id: string) => `/pm/projects/${encodeURIComponent(id)}/billable-default`,
} as const;

/** The caller's own week's status. */
export const useTimesheetWeek = (week: string) => useTenantSWR<TimesheetWeekData>(TIMESHEET_PATHS.week(week));
/** One submitted or decided week with its entries (an approver's read); `null` reads nothing. */
export const useTimesheet = (id: string | null) => useTenantSWR<TimesheetDetailData>(id ? TIMESHEET_PATHS.one(id) : null);
export const useTimeSettings = () => useTenantSWR<TimeSettingsData>(TIMESHEET_PATHS.settings);
export const useTimeTotals = (filter: TimeTotalsFilter, groupBy: TimeTotalsGroupBy) => useTenantSWR<TimeTotalsData>(TIMESHEET_PATHS.totals(filter, groupBy));
/** Every rate of the workspace: mounted only for whoever the server lets see rates. */
export const useBillableRates = () => useTenantSWR<BillableRatesData>(TIMESHEET_PATHS.rates);
/** A project's version and billable default, read when its dialog opens. */
export const useProjectForTime = (projectId: string | null) =>
    useTenantSWR<{ id: string; name: string; keyPrefix: string; version: number; timeBillableByDefault: boolean }>(projectId ? TIMESHEET_PATHS.project(projectId) : null);

/** The weeks of a view: the first page through the cache, later ones added by `loadMore`. */
export function useTimesheetList(view: TimesheetsView) {
    const apiUrl = useTenantApiUrl();
    const first = useTenantSWR<TimesheetListData>(TIMESHEET_PATHS.list(view));
    // Later pages hang on the first page they followed: a decision reads that one again, and they go.
    const [later, setLater] = useState<{ after: TimesheetListData; pages: TimesheetListData[] } | null>(null);
    const [loadingMore, setLoadingMore] = useState(false);
    const [moreFailed, setMoreFailed] = useState(false);
    const pages = useMemo(() => (first.data && later?.after === first.data ? later.pages : []), [first.data, later]);
    const rows = useMemo<TimesheetListRow[]>(() => [...(first.data?.rows ?? []), ...pages.flatMap((p) => p.rows)], [first.data, pages]);
    const last = pages.at(-1) ?? first.data;
    const loadMore = useCallback(async () => {
        if (!first.data || !last?.pageInfo.nextCursor) return;
        setLoadingMore(true);
        setMoreFailed(false);
        try {
            const page = await apiGet<TimesheetListData>(apiUrl(TIMESHEET_PATHS.list(view, last.pageInfo.nextCursor)));
            setLater({ after: first.data, pages: [...pages, page] });
        } catch {
            setMoreFailed(true);
        }
        setLoadingMore(false);
    }, [apiUrl, first.data, last, pages, view]);
    return { rows, error: first.error, isLoading: first.isLoading, hasNextPage: last?.pageInfo.hasNextPage ?? false, loadMore, loadingMore, moreFailed };
}

export function useTimesheetWrites() {
    const apiUrl = useTenantApiUrl();
    const { mutate } = useSWRConfig();
    const toast = useToast();
    const triggerUndo = useToastWithUndo();
    const t = useTranslations('modules.pm.time');

    return useMemo(() => {
        const revalidate = () => mutate((key) => isTimeKey(key) || isTimesheetKey(key));
        const send = async (method: 'POST' | 'PUT', path: string, body?: unknown, ifMatch?: number): Promise<string | null> => {
            try {
                await pmSend(method, apiUrl(path), body, ifMatch === undefined ? {} : { ifMatch });
                return null;
            } catch (err) {
                return timeRefusal(err, t('failed'));
            } finally {
                await revalidate();
            }
        };
        type Week = Pick<TimesheetData, 'id' | 'version'>;
        return {
            submit: (week: string) => send('POST', TIMESHEET_PATHS.submit, { week }),
            withdraw: (sheet: Week) => send('POST', TIMESHEET_PATHS.act(sheet.id, 'withdraw'), undefined, sheet.version),
            approve: (sheet: Week) => send('POST', TIMESHEET_PATHS.act(sheet.id, 'approve'), undefined, sheet.version),
            returnWeek: (sheet: Week, explanation: string) => send('POST', TIMESHEET_PATHS.act(sheet.id, 'return'), { explanation }, sheet.version),
            reopen: (sheet: Week, explanation: string) => send('POST', TIMESHEET_PATHS.act(sheet.id, 'reopen'), { explanation }, sheet.version),
            saveSettings: (input: { approvalRequired?: boolean; approvalRecipientListId?: string | null; currency?: string }, version: number) =>
                send('PUT', TIMESHEET_PATHS.settings, input, version > 0 ? version : undefined),
            setRate(scope: RateScope, input: { effectiveFrom: string; hourlyRateMinor: number | null }) {
                // One rate a scope and day: this write is of the row that waits to be removed.
                takeBackRemoval(`${TIMESHEET_PATHS.ratesOf(scope)}/${input.effectiveFrom}`);
                return send('PUT', TIMESHEET_PATHS.ratesOf(scope), input);
            },
            /** Remove a rate not yet in force, held behind the undo toast. */
            removeRate: (scope: RateScope, rate: Pick<BillableRateData, 'id' | 'effectiveFrom'>) => {
                const book = apiUrl(TIMESHEET_PATHS.rates);
                triggerUndo({
                    message: t('rates.removed'),
                    subject: `${TIMESHEET_PATHS.ratesOf(scope)}/${rate.effectiveFrom}`,
                    undoMessage: t('writes.undo'),
                    removedFrom: [{ key: book, without: (b: BillableRatesData) => ({ ...b, rates: b.rates.filter((r) => r.id !== rate.id) }) }],
                    action: () => pmSend('DELETE', apiUrl(TIMESHEET_PATHS.rate(rate.id))),
                    onCommit: () => {
                        void mutate((key) => key !== book && (isTimeKey(key) || isTimesheetKey(key)));
                    },
                    onError: (err) => {
                        void revalidate();
                        toast.error(timeRefusal(err, t('failed')));
                    },
                });
            },
            /** Whether a project's new time is billable, by the project's version; its page and lists are read again. */
            setBillableDefault: async (project: { id: string; version: number }, billableByDefault: boolean): Promise<string | null> => {
                const refused = await send('PUT', TIMESHEET_PATHS.billableDefault(project.id), { billableByDefault }, project.version);
                await mutate((key) => typeof key === 'string' && /\/pm\/projects(?:[/?]|$)/.test(key));
                return refused;
            },
        };
    }, [apiUrl, mutate, toast, triggerUndo, t]);
}
