'use client';

/**
 * The Analytics page as a dashboard (Islestone module A23d; Islestone's
 * `components/analytics/dashboard/DashboardView.tsx`, sub-phase 3.6d, same
 * licensor, itself made from Platform's organization `PortfolioDashboard`;
 * its owner decisions 326 to 328).
 *
 *   - **View mode** (the default): the widgets in their places, each its own
 *     read; the dashboards menu (the default composition, one's own and every
 *     shared one); "Customise" saves a personal copy of the default,
 *     "Duplicate" of any dashboard one can see.
 *   - **Edit mode** (a dashboard the reader may change, the server's
 *     `viewer.change`): drag and resize from the widget's handle, "Add
 *     widget", a widget's settings and its removal (through the undo toast).
 *     Each change sends the whole widget list with the dashboard's version as
 *     `If-Match`; a version conflict shows the server's layout and says it was
 *     changed by someone else. Rename, share and delete follow the server's
 *     affordances; nothing here asks a role or a key.
 *
 * The grid with its charts, and the widget picker, load on their own
 * (`next/dynamic`).
 */
import dynamic from 'next/dynamic';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { DashboardLayout } from '@/components/layout/DashboardLayout';
import { SettingsFormModal } from '@/components/pm/settings/SettingsFormModal';
import { Button } from '@/components/ui/button';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import type { WidgetLayoutChange } from '@/components/ui/dashboard-widgets/DashboardGrid';
import { FormField } from '@/components/ui/form-field';
import { useLocalStorage, useToast } from '@/components/ui/hooks';
import { InlineEmptyState } from '@/components/ui/inline-empty-state';
import { Input } from '@/components/ui/input';
import { ToggleGroup } from '@/components/ui/toggle-group';
import { DASHBOARD_LIMITS, type DashboardData, type DashboardPageAffordances, type DashboardSummary, type DashboardVisibilityName, type DashboardWidgetData } from '@/lib/pm/analytics/dashboard';
import { DEFAULT_DASHBOARD } from '@/lib/pm/analytics/default-dashboard';
import { useTenantHref } from '@/lib/tenant-context-provider';
import { uiStorageKey } from '@/lib/ui-storage';

import { conflictDashboard, refusalSentence, useDashboardList, useDashboardWrites } from './use-dashboards';

const WidgetGrid = dynamic(() => import('./WidgetGrid').then((m) => m.WidgetGrid), { ssr: false });
const WidgetPicker = dynamic(() => import('./WidgetPicker').then((m) => m.WidgetPicker), { ssr: false });

/** The reader's last dashboard opened, in this browser (Islestone's decision 326). */
export const LAST_DASHBOARD_KEY = uiStorageKey('pm', 'analytics', 'dashboard');
export const DEFAULT_ID = 'default';
export const DASHBOARD_PAGES = {
    default: '/pm/analytics',
    one: (id: string) => `/pm/analytics/dashboards/${encodeURIComponent(id)}`,
} as const;

/** The grid's last row. */
const LAST_ROW = 47;

/** Where a new widget goes: below every widget there is, within the grid. */
export function nextRow(widgets: readonly DashboardWidgetData[]): number {
    return Math.min(LAST_ROW, widgets.reduce((y, w) => Math.max(y, w.position.y + w.size.h), 0));
}

export interface DashboardViewProps {
    /** The dashboard shown; null for the default composition. */
    dashboard: DashboardData | null;
    affordances: DashboardPageAffordances;
    /** Today in the workspace calendar's zone. */
    today: string;
    /** The workspace calendar's zone: a widget over one team is read in the team's own. */
    timeZone: string;
    /** Open in edit mode (a dashboard just made by Customise, Duplicate or New). */
    startEditing?: boolean;
    /** A saved dashboard's way back to Analytics; the Analytics page itself has none. */
    back?: { smart: true };
}

export function DashboardView({ dashboard, affordances, today, timeZone, startEditing = false, back }: DashboardViewProps) {
    const t = useTranslations('modules.pm.analytics.dashboards');
    const tPage = useTranslations('modules.pm.analytics');
    const router = useRouter();
    const href = useTenantHref();
    const toast = useToast();
    const writes = useDashboardWrites();
    const list = useDashboardList();
    const [, setLast] = useLocalStorage<string>(LAST_DASHBOARD_KEY, DEFAULT_ID);

    const canChange = dashboard?.viewer.change === true;
    const [editMode, setEditMode] = useState(startEditing && canChange);
    const [widgets, setWidgetsState] = useState<DashboardWidgetData[]>(() => (dashboard ?? DEFAULT_DASHBOARD).widgets);
    // What the writes read: the widgets on screen, the version they were read
    // at, how many layout writes were answered and how many wait.
    const widgetsRef = useRef(widgets);
    const versionRef = useRef(dashboard?.version ?? 1);
    const savesRef = useRef(0);
    const pendingRef = useRef(0);
    // Removals waiting in the undo toast: the grid's compaction meanwhile is placed, and sent with the removal's own write.
    const removalsRef = useRef(0);
    const unsentRef = useRef(false);
    const chainRef = useRef<Promise<unknown>>(Promise.resolve());
    const [picking, setPicking] = useState<{ editing: DashboardWidgetData | null } | null>(null);
    const [dialog, setDialog] = useState<'new' | 'rename' | null>(null);
    const [name, setName] = useState('');
    const [visibility, setVisibility] = useState<DashboardVisibilityName>('PERSONAL');

    // A saved dashboard is remembered as the reader's last one; the default when it is chosen from the menu.
    const dashboardId = dashboard?.id ?? null;
    useEffect(() => {
        if (dashboardId) setLast(dashboardId);
    }, [dashboardId, setLast]);

    const place = useCallback((next: DashboardWidgetData[]) => {
        widgetsRef.current = next;
        setWidgetsState(next);
    }, []);

    /** Adopt the server's dashboard after a conflict. */
    const adopt = useCallback(
        (d: DashboardData) => {
            versionRef.current = d.version;
            place(d.widgets);
        },
        [place],
    );

    /** A refused write as its sentence; a conflict shows the server's dashboard first. */
    const refusalOf = useCallback(
        (err: unknown): string => {
            const server = conflictDashboard(err);
            if (!server) return refusalSentence(err, t('failed'));
            adopt(server);
            return t('changedElsewhere');
        },
        [adopt, t],
    );

    /** Send the whole widget list on the version held, one write after another; the sentence to show when it was refused. */
    const save = useCallback(
        (next: readonly DashboardWidgetData[]): Promise<string | null> => {
            if (!dashboardId) return Promise.resolve(null);
            unsentRef.current = false;
            const send = async () => {
                try {
                    const answer = await writes.setWidgets(dashboardId, versionRef.current, next);
                    savesRef.current += 1;
                    versionRef.current = answer.version;
                    // Newer changes are on screen and on their way: only the last answer replaces them.
                    if (pendingRef.current === 1 && removalsRef.current === 0) place(answer.widgets);
                    return null;
                } catch (err) {
                    return refusalOf(err);
                } finally {
                    pendingRef.current -= 1;
                }
            };
            // With nothing before it, sent at once: a removal that is sent as the page is left has no later turn (#6731).
            const first = pendingRef.current === 0;
            pendingRef.current += 1;
            const run = first ? send() : chainRef.current.then(send);
            chainRef.current = run;
            return run;
        },
        [dashboardId, place, refusalOf, writes],
    );

    const onLayoutChange = useCallback(
        (changes: WidgetLayoutChange[]) => {
            if (!editMode || changes.length === 0) return;
            const byId = new Map(changes.map((c) => [c.id, c]));
            const next = widgetsRef.current.map((w) => {
                const c = byId.get(w.id);
                return c ? { ...w, position: c.position, size: c.size } : w;
            });
            place(next);
            // Sent with the removal that is waiting, or when that is undone.
            if (removalsRef.current > 0) {
                unsentRef.current = true;
                return;
            }
            void save(next).then((refusal) => refusal && toast.error(refusal));
        },
        [editMode, place, save, toast],
    );

    const saveWidget = useCallback(
        async (widget: DashboardWidgetData): Promise<string | null> => {
            const current = widgetsRef.current;
            const exists = current.some((w) => w.id === widget.id);
            if (!exists && current.length >= DASHBOARD_LIMITS.widgets) return t('tooMany', { limit: DASHBOARD_LIMITS.widgets });
            const next = exists ? current.map((w) => (w.id === widget.id ? widget : w)) : [...current, { ...widget, position: { x: 0, y: nextRow(current) } }];
            place(next);
            const refusal = await save(next);
            // Refused for another reason than a conflict (which shows the server's): what was there before.
            if (refusal && widgetsRef.current === next) place(current);
            return refusal;
        },
        [place, save, t],
    );

    const removeWidget = useCallback(
        (widget: DashboardWidgetData, title: string) => {
            const index = widgetsRef.current.findIndex((w) => w.id === widget.id);
            if (index < 0) return;
            const savesAtRemoval = savesRef.current;
            let waiting = false;
            const settle = () => {
                if (waiting) removalsRef.current -= 1;
                waiting = false;
            };
            writes.removeWidget(title, {
                onLeave: () => {
                    waiting = true;
                    removalsRef.current += 1;
                    place(widgetsRef.current.filter((w) => w.id !== widget.id));
                },
                commit: async () => {
                    settle();
                    const refusal = await save(widgetsRef.current);
                    if (refusal) throw new Error(refusal);
                },
                onUndo: () => {
                    // Undo, or a refused write: the toast is settled either way.
                    settle();
                    if (widgetsRef.current.some((w) => w.id === widget.id)) return;
                    const next = [...widgetsRef.current];
                    next.splice(Math.min(index, next.length), 0, widget);
                    place(next);
                    // A layout write since the removal already dropped it on the server: put it back there too.
                    // And what was placed while it waited has not been sent by anybody.
                    if (savesRef.current !== savesAtRemoval || (unsentRef.current && removalsRef.current === 0)) void save(next).then((refusal) => refusal && toast.error(refusal));
                },
            });
        },
        [place, save, toast, writes],
    );

    // ── Dashboards: open, make, copy, rename, share, delete ──

    const open = useCallback(
        (id: string, edit = false) => {
            if (id === DEFAULT_ID) setLast(DEFAULT_ID);
            router.push(href(id === DEFAULT_ID ? DASHBOARD_PAGES.default : `${DASHBOARD_PAGES.one(id)}${edit ? '?edit=1' : ''}`));
        },
        [href, router, setLast],
    );

    const copy = async (named: string, from: readonly DashboardWidgetData[]) => {
        try {
            const created = await writes.create({ name: named.slice(0, DASHBOARD_LIMITS.nameLength), visibility: 'PERSONAL', widgets: from });
            open(created.id, true);
        } catch (err) {
            toast.error(refusalOf(err));
        }
    };

    /** Editing ends; the address that opened in it goes too, so a reload shows the dashboard. */
    const done = () => {
        setEditMode(false);
        if (startEditing && dashboardId) router.replace(href(DASHBOARD_PAGES.one(dashboardId)), { scroll: false });
    };

    const openDialog = (kind: 'new' | 'rename') => {
        setName(kind === 'rename' && dashboard ? dashboard.name : '');
        setVisibility(kind === 'rename' && dashboard ? dashboard.visibility : 'PERSONAL');
        setDialog(kind);
    };

    const submitDialog = async (): Promise<string | null> => {
        try {
            if (dialog === 'new') {
                const created = await writes.create({ name, visibility });
                open(created.id, true);
            } else if (dashboardId) {
                versionRef.current = (await writes.update({ id: dashboardId, version: versionRef.current }, { name, visibility })).version;
            }
            return null;
        } catch (err) {
            return refusalOf(err);
        }
    };

    const remove = () => {
        if (dashboard) writes.remove(dashboard, () => open(DEFAULT_ID));
    };

    const rows = list.data?.dashboards;
    const menuOptions = useMemo<ComboboxOption[]>(() => {
        const label = (d: DashboardSummary) => {
            if (d.visibility === 'PERSONAL') return d.name;
            return t(d.mine ? 'menu.sharedMine' : d.createdByFormerMember ? 'menu.sharedFormer' : 'menu.shared', { name: d.name });
        };
        const listed = rows ?? [];
        // The one on screen stands in the menu before the list arrives, and past its cap.
        const shown = dashboard && !listed.some((d) => d.id === dashboard.id) ? [dashboard, ...listed] : listed;
        return [{ value: DEFAULT_ID, label: t('defaultName') }, ...shown.map((d) => ({ value: d.id, label: label(d) }))];
    }, [dashboard, rows, t]);

    const described = !dashboard
        ? t('describedDefault')
        : dashboard.visibility === 'PERSONAL'
          ? t('describedPersonal')
          : t(dashboard.mine ? 'describedSharedMine' : dashboard.createdByFormerMember ? 'describedSharedFormer' : 'describedShared');

    const actions = (
        <div className="flex flex-wrap items-center gap-tight">
            <Combobox
                id="pm-dashboard-menu-input"
                selected={menuOptions.find((o) => o.value === (dashboardId ?? DEFAULT_ID)) ?? null}
                setSelected={(o) => o && open(o.value)}
                options={menuOptions}
                caret
                buttonProps={{ 'aria-label': t('menu.label') }}
            />
            {affordances.createPersonal && !editMode && (
                <>
                    {dashboard ? (
                        <Button variant="secondary" text={t('duplicate')} onClick={() => void copy(t('copyName', { name: dashboard.name }), widgetsRef.current)} />
                    ) : (
                        <Button id="pm-dashboard-customise-btn" variant="secondary" text={t('customise')} onClick={() => void copy(t('customisedName'), DEFAULT_DASHBOARD.widgets)} />
                    )}
                    <Button variant="secondary" text={t('new')} onClick={() => openDialog('new')} />
                </>
            )}
            {canChange && !editMode && <Button id="pm-dashboard-edit-btn" variant="secondary" text={t('edit')} onClick={() => setEditMode(true)} />}
            {canChange && editMode && (
                <>
                    <Button id="pm-dashboard-add-widget-btn" variant="secondary" text={t('addWidget')} onClick={() => setPicking({ editing: null })} />
                    <Button variant="secondary" text={t('rename')} onClick={() => openDialog('rename')} />
                </>
            )}
            {dashboard?.viewer.delete && (editMode || !canChange) && <Button variant="secondary" text={t('delete')} onClick={remove} />}
            {canChange && editMode && <Button id="pm-dashboard-done-btn" variant="primary" text={t('done')} onClick={done} />}
        </div>
    );

    return (
        <DashboardLayout header={{ title: dashboard ? dashboard.name : tPage('title'), description: described, actions, back }} data-testid="pm-analytics-page">
            {widgets.length === 0 ? (
                <InlineEmptyState title={t('emptyTitle')} description={t(!canChange ? 'emptyReader' : editMode ? 'emptyEditing' : 'emptyEditor')} />
            ) : (
                <WidgetGrid widgets={widgets} today={today} editing={editMode} onLayoutChange={onLayoutChange} onSettings={(w) => setPicking({ editing: w })} onRemove={removeWidget} />
            )}
            <p className="text-xs text-content-muted" data-testid="pm-analytics-frame">
                {t('daysCut', { timeZone })}
            </p>

            {picking && <WidgetPicker editing={picking.editing} onClose={() => setPicking(null)} onSave={saveWidget} />}

            <SettingsFormModal
                open={dialog !== null}
                onOpenChange={(v) => !v && setDialog(null)}
                title={dialog === 'rename' ? t('renameTitle') : t('newTitle')}
                submitLabel={dialog === 'rename' ? t('save') : t('create')}
                onSubmit={submitDialog}
                submitDisabled={!name.trim()}
            >
                <FormField label={t('name')} required>
                    <Input id="pm-dashboard-name-input" value={name} onChange={(e) => setName(e.target.value)} maxLength={DASHBOARD_LIMITS.nameLength} autoFocus />
                </FormField>
                {affordances.createShared && (
                    <FormField label={t('visibility')}>
                        <ToggleGroup
                            ariaLabel={t('visibility')}
                            options={[
                                { value: 'PERSONAL', label: t('personal') },
                                { value: 'SHARED', label: t('shared') },
                            ]}
                            selected={visibility}
                            selectAction={(v) => setVisibility(v === 'SHARED' ? 'SHARED' : 'PERSONAL')}
                        />
                    </FormField>
                )}
            </SettingsFormModal>
        </DashboardLayout>
    );
}
