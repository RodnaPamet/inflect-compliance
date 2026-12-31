'use client';

/**
 * Dashboards' reads and writes (Islestone module A23d; Islestone's
 * `components/analytics/data/use-dashboards.ts`, sub-phase 3.6d, same
 * licensor; its owner decisions 326 to 328): reads through `useTenantSWR` at
 * the routes' own paths; every write through `pmSend`, the layout's with the
 * dashboard's version as `If-Match`. A dashboard's delete is sent from inside
 * the undo toast; so is a widget's removal, which is a layout write without
 * it.
 */
import { useTranslations } from 'next-intl';
import { useCallback, useMemo } from 'react';
import { useSWRConfig } from 'swr';

import { useToast, useToastWithUndo } from '@/components/ui/hooks';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import type { DashboardData, DashboardListResponse, DashboardVisibilityName, DashboardWidgetData } from '@/lib/pm/analytics/dashboard';
import { ApiClientError, pmSend, refusalReasonOf } from '@/lib/pm/data/api-client';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

export const DASHBOARD_PATHS = {
    list: '/pm/dashboards',
    one: (id: string) => `/pm/dashboards/${encodeURIComponent(id)}`,
    widgets: (id: string) => `/pm/dashboards/${encodeURIComponent(id)}/widgets`,
} as const;

export function useDashboardList() {
    return useTenantSWR<DashboardListResponse>(DASHBOARD_PATHS.list);
}

export function useDashboard(id: string) {
    // Another dashboard's widgets never stand in for the one being read.
    return useTenantSWR<DashboardData>(DASHBOARD_PATHS.one(id), { keepPreviousData: false });
}

/** A widget as a layout write sends it: what it is, its title and its place (its id when it is already on the dashboard). One that cannot be read is left out: the server holds what it can parse. */
export function widgetInputOf(w: DashboardWidgetData, keepId = true) {
    if (!w.shape) return null;
    return { ...(keepId ? { id: w.id } : {}), type: w.shape.type, config: w.shape.config, title: w.title, position: w.position, size: w.size };
}

const inputsOf = (widgets: readonly DashboardWidgetData[], keepId: boolean) => widgets.map((w) => widgetInputOf(w, keepId)).filter((w) => w !== null);

/** The server's dashboard a version conflict carries, or null. */
export function conflictDashboard(err: unknown): DashboardData | null {
    if (!(err instanceof ApiClientError) || err.status !== 409 || refusalReasonOf(err) !== 'VERSION_CONFLICT') return null;
    return (err.details as { dashboard?: DashboardData }).dashboard ?? null;
}

/** The server's refusal as a sentence, or the generic one. */
export function refusalSentence(err: unknown, fallback: string): string {
    return err instanceof ApiClientError && err.reason ? err.reason : fallback;
}

export function useDashboardWrites() {
    const apiUrl = useTenantApiUrl();
    const { mutate } = useSWRConfig();
    const triggerUndo = useToastWithUndo();
    const toast = useToast();
    const t = useTranslations('modules.pm.analytics.dashboards');
    const listUrl = apiUrl(DASHBOARD_PATHS.list);

    const placeDashboard = useCallback(
        async (d: DashboardData) => {
            await mutate(apiUrl(DASHBOARD_PATHS.one(d.id)), d, { revalidate: false });
            await mutate(listUrl);
        },
        [apiUrl, listUrl, mutate],
    );

    /** Save a dashboard (personal or shared), with widgets when copying one ("Customise", "Duplicate"). */
    const create = useCallback(
        async (input: { name: string; visibility: DashboardVisibilityName; widgets?: readonly DashboardWidgetData[] }) => {
            const created = await pmSend<DashboardData>('POST', listUrl, { name: input.name, visibility: input.visibility, widgets: inputsOf(input.widgets ?? [], false) });
            await placeDashboard(created);
            return created;
        },
        [listUrl, placeDashboard],
    );

    /** Rename, share or unshare, on the version read. */
    const update = useCallback(
        async (d: { id: string; version: number }, change: { name?: string; visibility?: DashboardVisibilityName }) => {
            const next = await pmSend<DashboardData>('PATCH', apiUrl(DASHBOARD_PATHS.one(d.id)), change, { ifMatch: d.version });
            await placeDashboard(next);
            return next;
        },
        [apiUrl, placeDashboard],
    );

    /** Replace the widgets on the version read; a conflict throws, carrying the server's dashboard (`conflictDashboard`). */
    const setWidgets = useCallback(
        async (id: string, version: number, widgets: readonly DashboardWidgetData[]) => {
            const next = await pmSend<DashboardData>('PUT', apiUrl(DASHBOARD_PATHS.widgets(id)), { widgets: inputsOf(widgets, true) }, { ifMatch: version });
            await mutate(apiUrl(DASHBOARD_PATHS.one(id)), next, { revalidate: false });
            return next;
        },
        [apiUrl, mutate],
    );

    /** Delete a dashboard through the undo toast; the DELETE is sent when the window closes. */
    const remove = useCallback(
        (d: { id: string; name: string }, onLeave: () => void) => {
            onLeave();
            triggerUndo({
                message: t('deletedToast', { name: d.name }),
                undoMessage: t('undo'),
                removedFrom: [{ key: listUrl, without: (list: DashboardListResponse) => ({ ...list, dashboards: list.dashboards.filter((one) => one.id !== d.id) }) }],
                action: () => pmSend('DELETE', apiUrl(DASHBOARD_PATHS.one(d.id))),
                onError: (err) => {
                    void mutate(listUrl);
                    toast.error(refusalSentence(err, t('failed')));
                },
            });
        },
        [apiUrl, listUrl, mutate, t, toast, triggerUndo],
    );

    /**
     * Remove a widget through the undo toast: it leaves the grid at once
     * (`onLeave`), and the layout write without it (`commit`, which reads the
     * page's current widgets) is sent when the window closes; Undo puts it back.
     */
    const removeWidget = useCallback(
        (title: string, hooks: { onLeave: () => void; onUndo: () => void; commit: () => Promise<unknown> }) => {
            hooks.onLeave();
            triggerUndo({
                message: t('widgetRemoved', { name: title }),
                undoMessage: t('undo'),
                action: () => hooks.commit(),
                undoAction: () => hooks.onUndo(),
                onError: (err) => {
                    hooks.onUndo();
                    toast.error(err instanceof Error && err.message ? err.message : t('failed'));
                },
            });
        },
        [t, toast, triggerUndo],
    );

    return useMemo(() => ({ create, update, setWidgets, remove, removeWidget }), [create, update, setWidgets, remove, removeWidget]);
}
