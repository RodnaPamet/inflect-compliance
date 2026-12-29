"use client";

/**
 * Epic 41 page rewire — main interactive dashboard component.
 *
 * The org overview page now reads `OrgDashboardWidget` rows from
 * the DB (via the API at `/api/org/<slug>/dashboard/widgets`) and
 * renders them through the typed widget dispatcher + grid + picker
 * primitives this PR shipped.
 *
 * Two modes:
 *
 *   - **View mode** (default, ORG_READER + ORG_ADMIN) — widgets
 *     render in their persisted positions; drag/resize disabled.
 *     Clicks pass through to widget contents (drill-down links,
 *     tenant rows, etc.).
 *
 *   - **Edit mode** (ORG_ADMIN only, via "Edit" button) — drag /
 *     resize (by pointer, or by each widget's move button) /
 *     per-widget delete enabled; "Add widget" button
 *     opens the picker. Layout changes PATCH the API per row;
 *     adds POST; deletes DELETE.
 *
 * Persistence is API-driven — no local-only state. A failed PATCH
 * (e.g. 403, 500) snaps the tile back via the next render
 * because the source of truth is the parent's `widgets` state,
 * which is only updated on a successful response.
 */

import { useCallback, useEffect, useState } from 'react';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Building2, Pencil, Plus, RotateCcw, Settings2, Trash2, X } from 'lucide-react';

// From their own modules, not the barrel: the barrel also re-exports the
// widget picker, which is loaded on demand below. The grid itself is loaded
// on demand too (see `DashboardGrid` below), so only its types are imported.
import type {
    DashboardGrid as DashboardGridComponent,
    WidgetLayoutChange,
} from '@/components/ui/dashboard-widgets/DashboardGrid';
import { AnimatedNumber } from '@/components/ui/animated-number';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { useToastWithUndo } from '@/components/ui/hooks';
import { formatDateTimeLong, formatRelativeTime } from '@inflect/ui/lib/format-date';
import type {
    CreateOrgDashboardWidgetInput,
    OrgDashboardWidgetDto,
    UpdateOrgDashboardWidgetInput,
} from '@/app-layer/schemas/org-dashboard-widget.schemas';

import { DispatchedWidget, type PortfolioData } from './widget-dispatcher';
import { localizedWidgetTitle } from '@/lib/org-dashboard-widget-titles';
// PR-3 — org dashboard now uses the same `<DashboardLayout>` shell
// the tenant dashboard sits inside. The shell carries the
// canonical PageHeader (title + description + meta + actions
// trio) + the animate-dashboard-rise-in entry motion + the
// space-y-section vertical rhythm that every other dashboard
// surface uses. Pre-PR-3 the org dashboard hand-rolled its own
// `<header>` block; the tenant + org dashboards drifted on
// chrome polish even though both were built by the same team.
import { DashboardLayout } from '@/components/layout/DashboardLayout';

/**
 * The widget picker is a modal opened on demand, with its own form controls
 * (the `Checkbox` primitive among them). Loaded as its own chunk so those stay
 * out of the org pages' first load: imported statically, they moved into the
 * chunk every org route shares (+2.4 KB on each, +6.8 on this one).
 */
const WidgetPicker = dynamic(
    () => import('@/components/ui/dashboard-widgets/WidgetPicker').then((m) => m.WidgetPicker),
    { ssr: false },
);

/**
 * The grid (`react-grid-layout` with `react-draggable` and `react-resizable`,
 * about 28 KB gzipped) is loaded when the dashboard first renders it, not with
 * the page. Next merges this page's client entry into the client-reference
 * manifest of every route below `/org/:slug`, so a static import put the grid
 * in the First Load JS of every org page, not only this one. react-grid-layout
 * 2.4.0 grew it, and the org routes went 593.3 -> 602.2 KB against the 598
 * budget (#6144). Until the chunk arrives the dashboard shows blank tiles in
 * the grid's place, so the layout does not jump.
 *
 * `next/dynamic` drops the generic signature, so it is cast back to the
 * grid's own type (imported as a type only, which keeps the module out).
 */
const DashboardGrid = dynamic(
    () => import('@/components/ui/dashboard-widgets/DashboardGrid').then((m) => m.DashboardGrid),
    {
        ssr: false,
        loading: () => (
            <div
                className="grid grid-cols-1 gap-compact md:grid-cols-2 xl:grid-cols-3"
                aria-hidden
                data-testid="dashboard-grid-loading"
            >
                {[0, 1, 2].map((i) => (
                    <div key={i} className="h-64 rounded-lg border border-border-subtle bg-bg-subtle" />
                ))}
            </div>
        ),
    },
) as typeof DashboardGridComponent;

// ─── Props ──────────────────────────────────────────────────────────

export interface PortfolioDashboardProps {
    initialWidgets: OrgDashboardWidgetDto[];
    data: PortfolioData;
    /** True when the caller is allowed to edit the dashboard. */
    canEdit: boolean;
    /**
     * True when the caller may create workspaces (`canManageTenants`, an
     * organization owner since #4576). The onboarding state offers the
     * workspaces page only to them; an ORG_ADMIN is told to ask an owner.
     */
    canManageTenants: boolean;
}

// ─── API client (small, focused on this page only) ─────────────────

async function patchWidget(
    orgSlug: string,
    id: string,
    body: UpdateOrgDashboardWidgetInput,
): Promise<OrgDashboardWidgetDto> {
    const res = await fetch(
        `/api/org/${orgSlug}/dashboard/widgets/${id}`,
        {
            method: 'PATCH',
            headers: { 'content-type': 'application/json' },
            credentials: 'same-origin',
            body: JSON.stringify(body),
        },
    );
    if (!res.ok) throw new Error('request failed');
    const json = (await res.json()) as { widget: OrgDashboardWidgetDto };
    return json.widget;
}

async function postWidget(
    orgSlug: string,
    body: CreateOrgDashboardWidgetInput,
): Promise<OrgDashboardWidgetDto> {
    const res = await fetch(`/api/org/${orgSlug}/dashboard/widgets`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error('request failed');
    const json = (await res.json()) as { widget: OrgDashboardWidgetDto };
    return json.widget;
}

async function deleteWidget(orgSlug: string, id: string): Promise<void> {
    const res = await fetch(
        `/api/org/${orgSlug}/dashboard/widgets/${id}`,
        { method: 'DELETE', credentials: 'same-origin' },
    );
    if (!res.ok) throw new Error('request failed');
}

async function resetWidgets(
    orgSlug: string,
): Promise<OrgDashboardWidgetDto[]> {
    const res = await fetch(`/api/org/${orgSlug}/dashboard/widgets/reset`, {
        method: 'POST',
        credentials: 'same-origin',
    });
    if (!res.ok) throw new Error('request failed');
    const json = (await res.json()) as { widgets: OrgDashboardWidgetDto[] };
    return json.widgets;
}

// ─── Dashboard-level "last refreshed" ──────────────────────────────
//
// Shown ONCE in the header, sourced from the summary's server-computed
// `generatedAt`. Provider-free (no Radix tooltip) so it renders in any
// tree; the relative form is computed AFTER mount to avoid a server/
// client hydration mismatch, with the absolute timestamp as the
// native `title`.
function RefreshedAt({ iso }: { iso: string }) {
    const t = useTranslations('org');
    const [now, setNow] = useState<Date | null>(null);
    useEffect(() => {
        // eslint-disable-next-line react-hooks/set-state-in-effect
        setNow(new Date());
    }, []);
    // Before mount (and on the server) `now` is null, so fall back to the
    // absolute long form; after mount, show the relative "… ago".
    const relative = formatRelativeTime(iso, now, {}, '');
    const display = relative || formatDateTimeLong(iso, '');
    return (
        <span
            data-testid="portfolio-refreshed-at"
            className="text-xs text-content-muted"
        >
            {t('dashboard.refreshedAt', { when: display ? ` ${display}` : '' })}
        </span>
    );
}

// ─── Component ──────────────────────────────────────────────────────

export function PortfolioDashboard({
    initialWidgets,
    data,
    canEdit,
    canManageTenants,
}: PortfolioDashboardProps) {
    const router = useRouter();
    const t = useTranslations('org');
    const [widgets, setWidgets] = useState<OrgDashboardWidgetDto[]>(
        () => [...initialWidgets],
    );
    const [editMode, setEditMode] = useState(false);
    const [pickerOpen, setPickerOpen] = useState(false);
    // The widget currently being reconfigured (edit mode), or null when
    // the picker is in add mode.
    const [editWidget, setEditWidget] = useState<OrgDashboardWidgetDto | null>(null);
    const [resetConfirmOpen, setResetConfirmOpen] = useState(false);
    const [error, setError] = useState<string | null>(null);

    // ── Layout-change handler ──
    //
    // Fires after every drag/resize stop. The grid emits ONLY the
    // diff (rows whose (x,y,w,h) actually moved). For each, fire a
    // PATCH and reflect the response in local state. Errors snap
    // the tile back via re-render.
    const handleLayoutChange = useCallback(
        async (changes: WidgetLayoutChange[]) => {
            if (changes.length === 0) return;
            setError(null);
            try {
                const updates = await Promise.all(
                    changes.map((c) =>
                        patchWidget(data.orgSlug, c.id, {
                            position: c.position,
                            size: c.size,
                        }),
                    ),
                );
                setWidgets((prev) => {
                    const byId = new Map(updates.map((u) => [u.id, u]));
                    return prev.map((w) => byId.get(w.id) ?? w);
                });
            } catch {
                // The sentence, never the request's status code (#4842).
                setError(t('dashboard.failedSaveLayout'));
            }
        },
        [data.orgSlug, t],
    );

    const handleCreate = useCallback(
        async (input: CreateOrgDashboardWidgetInput) => {
            const created = await postWidget(data.orgSlug, input);
            setWidgets((prev) => [...prev, created]);
            return created;
        },
        [data.orgSlug],
    );

    // ── Reconfigure (edit) an existing widget ──
    // PATCHes title/chartType/config and reflects the response in local
    // state so the tile re-renders with the new config without a reload.
    const handleUpdate = useCallback(
        async (id: string, patch: UpdateOrgDashboardWidgetInput) => {
            const updated = await patchWidget(data.orgSlug, id, patch);
            setWidgets((prev) => prev.map((w) => (w.id === id ? updated : w)));
            return updated;
        },
        [data.orgSlug],
    );

    /** A widget's name, as its card shows it. */
    const widgetName = useCallback(
        (w: OrgDashboardWidgetDto) => localizedWidgetTitle(w.type, w.chartType, w.title, (k) => t(`widgets.${k}`)),
        [t],
    );

    // ── Remove a widget, with Undo (#4842, Epic 67) ──
    // The tile leaves the grid at once; the DELETE is sent when the undo
    // window closes. Undo, or a refused DELETE, puts it back where it was.
    const triggerUndoToast = useToastWithUndo();
    const handleDelete = useCallback((id: string) => {
        const index = widgets.findIndex((w) => w.id === id);
        const removed = index >= 0 ? widgets[index] : undefined;
        if (!removed) return;
        setError(null);
        setWidgets((prev) => prev.filter((w) => w.id !== id));
        const restore = () =>
            setWidgets((prev) => {
                if (prev.some((w) => w.id === id)) return prev;
                const next = [...prev];
                next.splice(Math.min(index, next.length), 0, removed);
                return next;
            });
        triggerUndoToast({
            action: () => deleteWidget(data.orgSlug, id),
            undoAction: restore,
            message: t('dashboard.widgetRemoved', { name: widgetName(removed) }),
            undoMessage: t('dashboard.undo'),
            onError: () => {
                restore();
                setError(t('dashboard.failedDeleteWidget'));
            },
        });
    }, [widgets, widgetName, data.orgSlug, triggerUndoToast, t]);

    // ── Reset-to-preset handler ──
    //
    // Discards the current (possibly drifted) layout and re-seeds the
    // recommended default preset. Destructive — guarded by a danger
    // ConfirmDialog. On success, reflect the new widget list locally
    // AND router.refresh() so the server-rendered shell re-reads the
    // freshly-seeded rows.
    const handleReset = useCallback(async () => {
        setError(null);
        try {
            const next = await resetWidgets(data.orgSlug);
            setWidgets(next);
            setEditMode(false);
            router.refresh();
        } catch {
            setError(t('dashboard.failedResetLayout'));
        }
    }, [data.orgSlug, router, t]);

    // PR-3 — DashboardLayout PageHeader description preserves the
    // pre-PR-3 stats line (tenant count + pending snapshot count)
    // but threads it through the shared header trio so an external
    // observer (E2E / a11y) sees the same shape org + tenant
    // dashboards expose.
    const headerDescription = (
        <span data-portfolio-header-stats>
            <AnimatedNumber
                value={data.summary.tenants.total}
                format={{ kind: 'integer' }}
            />
            {' '}{data.summary.tenants.total === 1 ? t('dashboard.tenantOne') : t('dashboard.tenantOther')}
            {data.summary.tenants.pending > 0 && (
                <>
                    {' · '}
                    <AnimatedNumber
                        value={data.summary.tenants.pending}
                        format={{ kind: 'integer' }}
                    />
                    {' '}{t('dashboard.pendingFirstSnapshot')}
                </>
            )}
        </span>
    );

    // Dashboard-level "last refreshed" — shown ONCE here, not repeated on
    // every card. (Per-tenant cards still carry their own "Last activity"
    // because that is per-tenant data — which tenant is stale — not a
    // dashboard-wide refresh signal.) Sourced from the summary's
    // server-computed `generatedAt`.
    const headerMeta = <RefreshedAt iso={data.summary.generatedAt} />;

    const headerActions = (
        <div className="flex items-center gap-tight">
            {canEdit && !editMode && (
                <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => setEditMode(true)}
                    data-testid="dashboard-edit-toggle"
                >
                    <Pencil className="size-3.5" aria-hidden="true" />
                    {t('dashboard.editDashboard')}
                </Button>
            )}
            {canEdit && editMode && (
                <>
                    <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        onClick={() => {
                            setEditWidget(null);
                            setPickerOpen(true);
                        }}
                        data-testid="dashboard-add-widget"
                    >
                        <Plus className="size-3.5" aria-hidden="true" />
                        {t('dashboard.addWidget')}
                    </Button>
                    <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        onClick={() => setResetConfirmOpen(true)}
                        data-testid="dashboard-reset-layout"
                    >
                        <RotateCcw className="size-3.5" aria-hidden="true" />
                        {t('dashboard.resetLayout')}
                    </Button>
                    <Button
                        type="button"
                        variant="primary"
                        size="sm"
                        onClick={() => setEditMode(false)}
                        data-testid="dashboard-edit-done"
                    >
                        <X className="size-3.5" aria-hidden="true" />
                        {t('dashboard.done')}
                    </Button>
                </>
            )}
        </div>
    );

    return (
        <DashboardLayout
            data-testid="org-dashboard"
            className="space-y-default"
            header={{
                title: t('dashboard.title'),
                description: headerDescription,
                meta: headerMeta,
                actions: headerActions,
            }}
        >

            {error && (
                <div
                    role="alert"
                    data-testid="dashboard-error"
                    className="rounded-md border border-border-error bg-bg-error/10 px-3 py-2 text-sm text-content-error"
                >
                    {error}
                </div>
            )}

            {/* Empty-state for a dashboard with no widgets. The POST /api/org
             *  seed lands new orgs with the preset pre-installed. An editor is
             *  told what to click (#4842: this said to run a backfill script);
             *  a reader who to ask. */}
            {widgets.length === 0 && (
                <div
                    data-testid="dashboard-empty-state"
                    className="rounded-md border border-border-subtle bg-bg-muted/20 px-4 py-6 text-center"
                >
                    <p className="text-sm font-medium text-content-emphasis">
                        {t('dashboard.emptyTitle')}
                    </p>
                    <p className="text-xs text-content-muted mt-1">
                        {canEdit
                            ? t('dashboard.emptyAdmin')
                            : t('dashboard.emptyReader')}
                    </p>
                </div>
            )}

            {/* No-data onboarding. A seeded org with ZERO tenants would
             *  otherwise render a grid of zero-value cards — noise, not
             *  signal. Show a purposeful onboarding state instead, until
             *  the first tenant's snapshot rolls up. Only an organization
             *  owner can create a workspace (`canManageTenants`), so only an
             *  owner is sent to the workspaces page; anybody else is told
             *  to ask one (#5313). */}
            {widgets.length > 0 && data.summary.tenants.total === 0 && (
                <EmptyState
                    variant="no-records"
                    icon={Building2}
                    title={
                        canManageTenants
                            ? t('dashboard.onboardingTitle')
                            : t('dashboard.onboardingTitleAskOwner')
                    }
                    description={
                        canManageTenants
                            ? t('dashboard.onboardingDesc')
                            : t('dashboard.onboardingDescAskOwner')
                    }
                    primaryAction={
                        canManageTenants
                            ? {
                                  label: t('dashboard.manageTenants'),
                                  href: `/org/${data.orgSlug}/tenants`,
                              }
                            : undefined
                    }
                    data-testid="dashboard-onboarding-empty-state"
                />
            )}

            {/* Grid — only once there is portfolio data to show. */}
            {widgets.length > 0 && data.summary.tenants.total > 0 && (
                <DashboardGrid<OrgDashboardWidgetDto>
                    widgets={widgets}
                    editable={editMode}
                    onLayoutChange={handleLayoutChange}
                    widgetName={widgetName}
                    renderWidget={(w, placement) => (
                        <DispatchedWidget
                            widget={w}
                            data={data}
                            actionsSlot={
                                editMode ? (
                                    <div className="flex items-center gap-tight">
                                        {placement}
                                        <button
                                            type="button"
                                            onClick={() => {
                                                setEditWidget(w);
                                                setPickerOpen(true);
                                            }}
                                            aria-label={t('dashboard.editWidgetAria', { name: widgetName(w) })}
                                            data-testid={`dashboard-edit-widget-${w.id}`}
                                            className="text-content-subtle hover:text-content-emphasis transition-colors p-1 rounded"
                                        >
                                            <Settings2 className="size-3.5" aria-hidden="true" />
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() => {
                                                handleDelete(w.id);
                                            }}
                                            aria-label={t('dashboard.deleteWidgetAria', { name: widgetName(w) })}
                                            data-testid={`dashboard-delete-widget-${w.id}`}
                                            className="text-content-subtle hover:text-content-error transition-colors p-1 rounded"
                                        >
                                            <Trash2 className="size-3.5" aria-hidden="true" />
                                        </button>
                                    </div>
                                ) : null
                            }
                        />
                    )}
                />
            )}

            {/* Picker modal — add (editWidget null) or reconfigure. */}
            <WidgetPicker
                open={pickerOpen}
                onOpenChange={(next) => {
                    setPickerOpen(next);
                    if (!next) setEditWidget(null);
                }}
                onSubmit={handleCreate}
                onUpdate={handleUpdate}
                editWidget={editWidget}
            />

            {/* Reset-to-preset confirmation — destructive: the current
             *  layout (positions, added widgets, edits) is discarded. */}
            <ConfirmDialog
                showModal={resetConfirmOpen}
                setShowModal={setResetConfirmOpen}
                tone="danger"
                title={t('dashboard.resetConfirmTitle')}
                description={t('dashboard.resetConfirmDesc')}
                confirmLabel={t('dashboard.resetLayout')}
                onConfirm={handleReset}
            />
        </DashboardLayout>
    );
}
