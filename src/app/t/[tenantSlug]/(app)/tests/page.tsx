'use client';

import { formatDate } from '@inflect/ui/lib/format-date';
import { useHydratedNow } from '@/lib/hooks/use-hydrated-now';
import { useCallback, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useLocalizedPlanName } from '@/lib/agentic/use-localized-plan-name';
import Link from 'next/link';
import { TableTitleCell } from '@/components/ui/table-title-cell';
import { TextLink } from '@/components/ui/text-link';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { usePublishDisplayedOrder } from '@/lib/hooks/use-entity-list-ids';
import { CACHE_KEYS } from '@/lib/swr-keys';
import { DataTable, createColumns, useColumnsDropdown, sortRowsByDisplay, type SortAccessors } from '@/components/ui/table';
import { ListPageShell } from '@/components/layout/ListPageShell';
import { useRouter } from 'next/navigation';
import { useGuardedPush } from '@/lib/nav/use-guarded-push';
import { useTenantApiUrl, useTenantHref, useTenantContext } from '@/lib/tenant-context-provider';
import { BulkActionBar, type BulkActionDef } from '@/components/ui/bulk-action-bar';
import { UserCombobox } from '@/components/ui/user-combobox';
import { Combobox } from '@/components/ui/combobox';
import { ownerDisplayName } from '@/lib/owner-display';
import { buttonVariants } from '@/components/ui/button-variants';
import { Button } from '@/components/ui/button';
import { IconAction } from '@/components/ui/icon-action';
import { ToggleGroup } from '@/components/ui/toggle-group';
import { Plus } from '@inflect/ui/components/ui/icons/glyphs';
import { NewTestPlanModal } from './_components/NewTestPlanModal';
import {
    buildPlanStatusLabels,
    buildResultLabels,
    PLAN_STATUS_BADGE,
    RESULT_BADGE,
} from '@/components/test-plans/test-plan-labels';
import { FilterProvider, useFilterContext, useFilters, useFilterCardVisibility, type CardDefinition } from '@/components/ui/filter';
import { FilterToolbar } from '@/components/filters/FilterToolbar';
import { StatusBadge, type StatusBadgeVariant } from '@/components/ui/status-badge';
import { ErrorState } from '@/components/ui/error-state';
import { useToast } from '@inflect/ui/components/ui/hooks/use-toast';
import { useThresholdLoadMore } from '@inflect/ui/components/ui/hooks/use-threshold-load-more';
import { useToastWithUndo } from '@/components/ui/hooks/use-toast-with-undo';
import { Heading } from '@/components/ui/typography';
import { KpiFilterCard } from '@/components/ui/kpi-filter-card';
import { KpiStrip } from '@/components/ui/kpi-strip';
import { useKpiFilter, type KpiFilterDef } from '@/components/ui/kpi-filter';
import { useKpiTrends, buildKpiSparklines, buildKpiSparklineNullable, centeredSparklineDomain, assignSparklineVariants } from '@/lib/charts/kpi-trends';
import { PageBreadcrumbs } from '@/components/layout/PageBreadcrumbs';
import { AppIcon } from '@/components/icons/AppIcon';
import { Tooltip } from '@/components/ui/tooltip';
import { buildTestFilters, TEST_FILTER_KEYS } from './filter-defs';
import { apiErrorMessage } from '@/lib/api-error';
import { ContentText } from '@/components/ContentText';

/** Bulk-action status values, in the order the bar offers them. */
const TEST_PLAN_STATUS_VALUES = ['ACTIVE', 'PAUSED', 'ARCHIVED'] as const;

/**
 * The server's own sentence for a refused request, or `fallback`.
 *
 * Every failure on this page used to throw a fixed string and drop the body,
 * which hid the two refusals a person can act on: bulk delete is Owner/Admin
 * only, and a plan that runs an audit procedure may be changed only by the
 * auditor agent's owner (`AUDIT_PROCEDURE_PLAN_OWNER_ONLY`).
 */
async function refusalMessage(res: Response, fallback: string): Promise<string> {
    const body: unknown = await res.json().catch(() => null);
    return apiErrorMessage(body, fallback);
}

interface TestPlanSummary {
    id: string;
    name: string;
    frequency: string;
    status: string;
    nextDueAt: string | null;
    // PR-Q — the cron-derived clock, so overdue reconciles both signals.
    nextRunAt: string | null;
    controlId: string;
    method: string;
    control: { id: string; name: string; code: string | null };
    owner?: { id: string; name: string | null; email: string } | null;
    _count?: { runs: number; steps: number };
    runs?: Array<{
        id: string;
        result: string | null;
        executedAt: string | null;
        status: string;
    }>;
}

// R3-P1 — an automated integration check (IntegrationExecution) for the
// unified /tests surface's "Automated checks" view.
interface ControlCheck {
    id: string;
    provider: string;
    automationKey: string;
    status: string;
    controlId: string | null;
    executedAt: string | null;
    control: { id: string; name: string; code: string | null } | null;
}

// Humanized check-status labels reuse the R2 controls.health.checkStatus.*
// keys (rendered elsewhere too); unknown statuses fall back to the raw value.
const CHECK_STATUS_BADGE: Record<string, StatusBadgeVariant> = {
    PASSED: 'success', FAILED: 'error', ERROR: 'error',
    NOT_APPLICABLE: 'neutral', PENDING: 'info', RUNNING: 'info',
    // A run that produced output but not all of it — not a pass.
    PARTIAL: 'warning',
};

const freqLabels = (t: (key: string) => string): Record<string, string> => ({
    AD_HOC: t('freq.adHoc'), DAILY: t('freq.daily'), WEEKLY: t('freq.weekly'),
    MONTHLY: t('freq.monthly'), QUARTERLY: t('freq.quarterly'), ANNUALLY: t('freq.annually'),
});
// PR-DD — RESULT_BADGE + PLAN_STATUS_BADGE moved to the shared
// `@/components/test-plans/test-plan-labels` module so this register and the plan detail
// view render one vocabulary with one set of tones (they were duplicated).
//
// Audit Coherence S2 — TestPlanStatus values: ACTIVE / PAUSED /
// ARCHIVED. ARCHIVED is the terminal "retired control test" state
// (preserved for historical audit, no new runs). Pre-S2 the UI
// only knew about ACTIVE / PAUSED.

// PR-Q — reconciled due signal: the earliest of the two clocks (nextDueAt from
// frequency, nextRunAt from a cron schedule). Mirrors the server-side
// effectiveDueAt so /tests overdue matches /tests/due and the dashboard.
const effectiveDue = (p: { nextDueAt: string | null; nextRunAt: string | null }): string | null => {
    const ds = [p.nextDueAt, p.nextRunAt].filter((d): d is string => d != null);
    if (ds.length === 0) return null;
    return ds.reduce((a, b) => (new Date(a) <= new Date(b) ? a : b));
};
/**
 * THE definition of an overdue plan, shared with `/tests/due` and the dashboard
 * (`due-planning.ts`): status ACTIVE, and the earliest of the two due clocks is
 * at-or-before now.
 *
 * Both halves used to differ here — this surface counted EVERY status with a
 * strict `<`, while the server counted ACTIVE-only with `<=`. So a paused or
 * archived past-due plan showed as overdue in the list but not in the KPI, and
 * the two disagreed on the exact-equality boundary. ACTIVE-only is the right
 * scope (pausing a plan is a deliberate "stop expecting this"), and `<=`
 * matches the `lte` the authoritative DB queries use.
 */
/**
 * Is this plan past its effective due date?
 *
 * `now` is threaded in rather than read from the clock here. Calling
 * `new Date()` during render means the server pass and the hydration pass
 * compare against DIFFERENT instants, so a plan sitting either side of its
 * due time renders `text-content-error` on one and `text-content-muted` on
 * the other — a hydration mismatch, React error #418.
 *
 * Callers pass `useHydratedNow()`, which is null until the client has
 * painted once; a null `now` reports not-overdue so the SSR HTML and the
 * first client render agree exactly, and the real verdict paints next frame.
 */
const isOverdue = (
    p: { nextDueAt: string | null; nextRunAt: string | null; status: string },
    now: Date | null,
) => {
    if (!now) return false;
    if (p.status !== 'ACTIVE') return false;
    const d = effectiveDue(p);
    return d ? new Date(d) <= now : false;
};

/** Seven days, in ms — the queue's lookahead window. */
const DUE_SOON_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * The `/tests/due` QUEUE predicate, expressed on this surface.
 *
 * Deliberately identical to `getDueQueue` (`due-planning.ts`): status ACTIVE
 * and `min(nextDueAt, nextRunAt) <= now + 7d`. That upper-bound-only form is
 * what makes it a SUPERSET of overdue rather than a disjoint "next week"
 * bucket — the queue has always answered "what must I run this week",
 * which includes everything already late.
 *
 * Getting that wrong is the trap here: the server's `next7d` query parameter
 * (`due-planning.ts`) carries a `gte: now` LOWER bound, so it EXCLUDES overdue
 * work. Mirroring that shape would have produced a filter that silently drops
 * the most urgent rows — the opposite of what the queue shows. It is not used
 * by this page for that reason.
 *
 * `now` is threaded in for the same hydration reason as `isOverdue`.
 */
const isDueWithin7Days = (
    p: { nextDueAt: string | null; nextRunAt: string | null; status: string },
    now: Date | null,
) => {
    if (!now) return false;
    if (p.status !== 'ACTIVE') return false;
    const d = effectiveDue(p);
    return d ? new Date(d).getTime() <= now.getTime() + DUE_SOON_WINDOW_MS : false;
};

// R4-P3 #5 — the "last result" of a plan whose newest run is still
// PLANNED/RUNNING has no verdict yet. Reading `runs[0].result` alone rendered
// "No runs" next to a Runs count of 12 and dropped the plan into the NONE
// filter. Distinguish IN_PROGRESS (a run exists, no verdict) from NONE (never
// run). The key drives the badge, the filter bucket, AND the sort order.
type LastResultKey = 'PASS' | 'FAIL' | 'INCONCLUSIVE' | 'IN_PROGRESS' | 'NONE';
const getLastResultKey = (plan: TestPlanSummary): LastResultKey => {
    const run = plan.runs?.[0];
    if (!run) return 'NONE';
    if (run.result) return run.result as 'PASS' | 'FAIL' | 'INCONCLUSIVE';
    return 'IN_PROGRESS';
};

/**
 * The plan-list filter predicate — ONE implementation, used by the table and
 * by the KPI card counts.
 *
 * Extracted because the counts must answer "how many rows will this card's
 * click produce", which means running the same filters the table runs, minus
 * the dimension the card itself sets. Two copies of this logic would drift,
 * and the drift would be exactly the defect: a card whose number disagrees
 * with the table it filters.
 *
 * `hydratedNow` is threaded rather than read from a hook so the function stays
 * pure — and because it is load-bearing. `useHydratedNow()` returns null on
 * the first client render, and `isOverdue(_, null)` is false by design, so a
 * caller that forgets to pass it computes "nothing is overdue" and caches it.
 * That is not hypothetical: it is how `?due=overdue` showed an empty table
 * permanently, before the dep was added to the memo below.
 */
function filterPlans(
    plans: TestPlanSummary[],
    state: Record<string, string[] | undefined>,
    search: string,
    hydratedNow: Date | null,
): TestPlanSummary[] {
    const statusSel = state.status ?? [];
    const resultSel = state.result ?? [];
    const freqSel = state.frequency ?? [];
    const dueSel = state.due ?? [];
    const q = search.trim().toLowerCase();
    return plans.filter((p) => {
        if (statusSel.length && !statusSel.includes(p.status)) return false;
        const result = getLastResultKey(p);
        if (resultSel.length && !resultSel.includes(result)) return false;
        if (freqSel.length && !freqSel.includes(p.frequency)) return false;
        if (dueSel.includes('overdue') && !isOverdue(p, hydratedNow)) return false;
        if (dueSel.includes('next7d') && !isDueWithin7Days(p, hydratedNow)) return false;
        if (q && !p.name.toLowerCase().includes(q)) return false;
        return true;
    });
}

export default function TestsRollupPage() {
    // Filter state lives in the URL-synced filter context; the page
    // filters its in-memory plan list off `state` + `search`.
    const filterCtx = useFilterContext([], TEST_FILTER_KEYS, {});
    return (
        <FilterProvider value={filterCtx}>
            <TestsRollupContent />
        </FilterProvider>
    );
}

function TestsRollupContent() {
    // Hydration-safe clock — see the note on isOverdue above.
    const hydratedNow = useHydratedNow();
    const t = useTranslations('controlTests');
    const planName = useLocalizedPlanName();
    const FREQ_LABELS = useMemo(() => freqLabels(t), [t]);
    // PR-R — localized enum→label maps for the plan-status + last-result badges.
    // PR-DD moved the builders into `@/components/test-plans/test-plan-labels` so the plan
    // DETAIL view renders the same vocabulary (it printed raw enums before).
    const PLAN_STATUS_LABELS = useMemo(() => buildPlanStatusLabels(t), [t]);
    const RESULT_LABELS = useMemo(() => buildResultLabels(t), [t]);
    // Displayed "last result" text — the value the column shows, so sort keys
    // group by what the eye sees (R4-P3 #5 + #10), not the raw enum.
    const lastResultLabel = useCallback((p: TestPlanSummary): string => {
        const key = getLastResultKey(p);
        if (key === 'NONE') return t('list.noRuns');
        if (key === 'IN_PROGRESS') return t('list.inProgress');
        return RESULT_LABELS[key] ?? key;
    }, [t, RESULT_LABELS]);
    const tGroup = useTranslations('common.filterGroups');
    const apiUrl = useTenantApiUrl();
    const tenantHref = useTenantHref();
    const { tenantSlug, appPermissions } = useTenantContext();
    // The keys the server checks, not the coarse tier: creating, bulk status
    // and bulk owner take `tests.create`, starting a run takes
    // `tests.execute`, and bulk delete takes `admin.manage` too. Equal for the
    // built-in roles; a custom role can hold one without the others.
    const canManagePlans = appPermissions.tests.create;
    const canRunTests = appPermissions.tests.execute;
    const canBulkDelete = appPermissions.admin.manage && canManagePlans;
    const router = useRouter();
    const guardedPush = useGuardedPush();
    const { state, search, hasActive, clearAll } = useFilters();

    // PR-Q — canonical useTenantSWR reads (Epic 69). `mutate` refetches after
    // bulk mutations; the old fetch-on-mount + setState pattern is gone.
    const { data: plansData, isLoading: loading, error: plansError, mutate } = useTenantSWR<TestPlanSummary[]>(CACHE_KEYS.tests.plans());
    const plans = useMemo(() => plansData ?? [], [plansData]);
    const fetchData = mutate;
    const toast = useToast();
    const triggerUndoToast = useToastWithUndo();

    // R3-P1 — segmented view: manual/scheduled Test plans vs Automated checks.
    // "Show me all my control testing" now has ONE place.
    const [view, setView] = useState<'plans' | 'checks'>('plans');
    const [createOpen, setCreateOpen] = useState(false);

    // Lazy-load automated checks the first time the Checks view is opened
    // (null SWR key until then — the conventional lazy-fetch idiom).
    const { data: checksData, isLoading: checksLoading, error: checksError, mutate: mutateChecks } = useTenantSWR<{ checks: ControlCheck[] }>(
        view === 'checks' ? CACHE_KEYS.tests.checks() : null,
    );
    const checks = useMemo(() => checksData?.checks ?? [], [checksData]);
    // Render a window, not the whole set. This page never virtualizes at its
    // real row counts (the default threshold is 1000), so without a window it
    // re-renders every row on each filter, sort or KPI-card click.
    const {
        visibleRows: visibleChecks,
        hasMore: hasMoreChecks,
        loadMore: loadMoreChecks,
    } = useThresholdLoadMore(checks);


    // ─── Bulk actions (canonical BulkActionBar) ───
    const [selected, setSelected] = useState<Set<string>>(new Set());
    const [bulkApplying, setBulkApplying] = useState(false);
    const handleBulkApply = async (action: string, value: string) => {
        const ids = Array.from(selected);
        if (!action || ids.length === 0) return;

        // Bulk-delete is destructive — route it through the Epic 67 undo toast:
        // optimistically drop the rows, defer the real DELETE 5s, and let Undo
        // cancel it before it ever hits the server. (A committed delete is still
        // recoverable via the bulk/restore endpoint.)
        if (action === 'delete') {
            const idSet = new Set(ids);
            setSelected(new Set());
            void mutate(
                (cur) =>
                    // guardrail-ignore: optimistic-delete cache update (drop the just-deleted rows during the Epic 67 undo window) — NOT display refiltering; mutate() restores on Undo/failure.
                    cur ? cur.filter((p) => !idSet.has(p.id)) : cur,
                { revalidate: false },
            );
            triggerUndoToast({
                message: t('list.bulkDeletedToast', { count: ids.length }),
                undoMessage: t('list.bulkDeleteUndo'),
                action: async () => {
                    const res = await fetch(apiUrl('/tests/plans/bulk/delete'), {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ planIds: ids }),
                    });
                    if (!res.ok) throw new Error(await refusalMessage(res, t('list.bulkFailed')));
                    await mutate();
                },
                undoAction: () => { void mutate(); },
                onError: (err) => {
                    toast.error(err instanceof Error && err.message ? err.message : t('list.bulkFailed'));
                    void mutate();
                },
            });
            return;
        }

        setBulkApplying(true);
        try {
            const url = action === 'status'
                ? apiUrl('/tests/plans/bulk/status')
                : apiUrl('/tests/plans/bulk/assign');
            const body =
                action === 'status'
                    ? { planIds: ids, status: value }
                    : { planIds: ids, ownerUserId: value || null };
            const res = await fetch(url, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body),
            });
            if (!res.ok) throw new Error(await refusalMessage(res, t('list.bulkFailed')));
            await fetchData();
            setSelected(new Set());
            toast.success(t('list.bulkApplied'));
        } catch (err) {
            toast.error(err instanceof Error && err.message ? err.message : t('list.bulkFailed'));
        } finally {
            setBulkApplying(false);
        }
    };
    const planStatusOptions = useMemo(
        () => TEST_PLAN_STATUS_VALUES.map((value) => ({ value, label: t(`planStatus.${value}`) })),
        [t],
    );
    const testBulkActions: BulkActionDef[] = useMemo(
        () => [
            {
                value: 'status',
                label: t('bulk.setStatus'),
                canApply: (v) => v !== '',
                renderInput: ({ value, setValue }) => (
                    <Combobox
                        hideSearch
                        id="bulk-value-input"
                        selected={planStatusOptions.find((o) => o.value === value) ?? null}
                        setSelected={(opt) => setValue(opt?.value ?? '')}
                        options={planStatusOptions}
                        placeholder={t('bulk.selectStatus')}
                        matchTriggerWidth
                        buttonProps={{ className: 'text-sm' }}
                    />
                ),
            },
            {
                value: 'assign',
                label: t('bulk.assignOwner'),
                renderInput: ({ value, setValue, setLabel }) => (
                    <UserCombobox
                        tenantSlug={tenantSlug}
                        selectedId={value || null}
                        onChange={(id, m) => {
                            setValue(id ?? '');
                            setLabel(ownerDisplayName(m?.name, m?.email) ?? '');
                        }}
                        forceDropdown
                        matchTriggerWidth
                        placeholder={t('bulk.ownerPlaceholder')}
                        className="w-full sm:w-44"
                        id="bulk-value-input"
                    />
                ),
            },
            // Offered only to the roles the server lets delete (Owner, Admin):
            // an Editor used to watch the rows vanish, wait out the undo
            // window, and get them back with an error.
            ...(canBulkDelete ? [{ value: 'delete', label: t('bulk.delete'), confirm: true }] : []),
        ],
        [t, tenantSlug, planStatusOptions, canBulkDelete],
    );

    // ── Column-visibility gear (Epic 52/R10) ──
    const {
        columnVisibility,
        setColumnVisibility,
        orderColumns,
        dropdown: columnsDropdown,
    } = useColumnsDropdown({
        storageKey: 'inflect:col-vis:tests',
        columns: [
            { id: 'name', label: t('colHeaders.name') },
            { id: 'status', label: t('colHeaders.status') },
            { id: 'control', label: t('colHeaders.control') },
            { id: 'method', label: t('colHeaders.method') },
            { id: 'frequency', label: t('colHeaders.frequency') },
            { id: 'nextDue', label: t('colHeaders.nextDue') },
            { id: 'lastResult', label: t('colHeaders.lastResult') },
            { id: 'runs', label: t('colHeaders.runs') },
        ],
    });

    const liveFilters = useMemo(
        () =>
            buildTestFilters(
                (k, v) => t(k as Parameters<typeof t>[0], v as Parameters<typeof t>[1]),
                (k) => tGroup(k as Parameters<typeof tGroup>[0]),
            ),
        [t, tGroup],
    );

    // R-filter-gear (#3, 2026-06-07) — the gear controls the quantifiable
    // KPI cards (Total / Active / Paused / Archived), not the filter
    // categories (which stay in the Filter dropdown, always complete).
    // Registering ONLY kind:'kpi' cards under the existing storage key is
    // deliberate: the hook's stale-data migration fires only when EVERY
    // persisted id is dead, so a mixed registration would leave the new
    // cards hidden for anyone who has ever touched the gear.
    const kpiCards: CardDefinition[] = useMemo(
        () => [
            { id: 'total', label: t('kpi.total'), kind: 'kpi' },
            { id: 'active', label: t('kpi.active'), kind: 'kpi' },
            { id: 'paused', label: t('kpi.paused'), kind: 'kpi' },
            { id: 'archived', label: t('kpi.archived'), kind: 'kpi' },
        ],
        [t],
    );
    const { visibleCards: visibleKpiCards, dropdown: filtersDropdown } =
        useFilterCardVisibility({
            storageKey: 'inflect:filter-vis:tests',
            cards: kpiCards,
        });

    // ── Client-side filtering from the filter context ──
    const filteredPlans = useMemo(() => {
        return filterPlans(plans, state, search, hydratedNow);
        // `hydratedNow` is READ inside this memo (the `due=overdue` branch) and
        // must therefore be a dependency. It was missing, and the consequence
        // was not a stale render — it was an empty table.
        //
        // `useHydratedNow()` returns null on the first client render (it sets
        // the clock in an effect, to keep SSR and hydration byte-identical),
        // and `isOverdue(_, null)` returns false by design. So with
        // `?due=overdue` the memo computed "nothing is overdue", cached it, and
        // never recomputed when the clock arrived — because the clock was not a
        // dep. The filter showed zero rows permanently.
        //
        // That is the exact link the tests dashboard hands users
        // (`dashboard/page.tsx` → `/tests?due=overdue`).
    }, [plans, state, search, hydratedNow]);

    /**
     * "Run now" — moved here from `/tests/due` (U3).
     *
     * The due queue owned the only way to start a run from a list. Folding the
     * queue into this page's `due` filter would have retired that affordance
     * along with the route, so it moves to the row it acts on. Same POST, same
     * navigation to the created run.
     */
    const handleQuickRun = useCallback(
        async (planId: string) => {
            try {
                const res = await fetch(apiUrl(`/tests/plans/${planId}/runs`), {
                    method: 'POST',
                });
                if (!res.ok) throw new Error(await refusalMessage(res, t('due.runFailed')));
                const run = await res.json();
                router.push(tenantHref(`/tests/runs/${run.id}`));
            } catch (err) {
                toast.error(err instanceof Error && err.message ? err.message : t('due.runFailed'));
            }
        },
        [apiUrl, router, tenantHref, t, toast],
    );

    /**
     * "Run due planning" — the bulk sweep the due queue's header owned (U3).
     *
     * Not a per-plan action, so it is not a row action: it asks the server to
     * open runs for everything currently due. It sits in the toolbar beside
     * the other page-level affordances, and refetches so the table reflects
     * the runs it just created.
     */
    const [planning, setPlanning] = useState(false);
    const handleRunDuePlanning = useCallback(async () => {
        setPlanning(true);
        try {
            const res = await fetch(apiUrl('/tests/due'), { method: 'POST' });
            if (!res.ok) throw new Error(await refusalMessage(res, t('due.planningFailed')));
            const result = (await res.json().catch(() => null)) as
                | { checked?: number; created?: number; alreadyPending?: number }
                | null;
            await mutate();
            toast.success(
                result && typeof result.checked === 'number'
                    ? t('due.planningResult', {
                          checked: result.checked,
                          created: result.created ?? 0,
                          alreadyPending: result.alreadyPending ?? 0,
                      })
                    : t('due.planningDone'),
            );
        } catch (err) {
            toast.error(err instanceof Error && err.message ? err.message : t('due.planningFailed'));
        } finally {
            setPlanning(false);
        }
    }, [apiUrl, mutate, t, toast]);

    // ─── Sortable headers (per-column asc/desc, parity with Controls) ───
    const [sortBy, setSortBy] = useState<string | undefined>(undefined);
    const [sortOrder, setSortOrder] = useState<'asc' | 'desc' | undefined>(
        undefined,
    );
    const sortableColumns = useMemo(
        () => ['name', 'status', 'control', 'frequency', 'nextDue', 'lastResult', 'runs'],
        [],
    );
    // Each accessor returns the value its column DISPLAYS, so sorting groups
    // same-displayed-value rows contiguously (case-insensitive via the shared
    // helper's locale compare).
    const sortAccessors = useMemo<SortAccessors<TestPlanSummary>>(
        () => ({
            name: (p) => p.name ?? '',
            // #10 — sort by the localized label the cell renders, not the raw
            // enum, so alphabetical order matches what the user sees.
            status: (p) => PLAN_STATUS_LABELS[p.status] ?? p.status ?? '',
            control: (p) => p.control?.code || p.control?.name || '',
            frequency: (p) => FREQ_LABELS[p.frequency] || p.frequency || '',
            nextDue: (p) => effectiveDue(p) ?? '',
            lastResult: (p) => lastResultLabel(p),
            runs: (p) => p._count?.runs ?? 0,
        }),
        [FREQ_LABELS, PLAN_STATUS_LABELS, lastResultLabel],
    );
    const sortedPlans = useMemo(
        () => sortRowsByDisplay(filteredPlans, sortAccessors, sortBy, sortOrder),
        [filteredPlans, sortAccessors, sortBy, sortOrder],
    );
    // #107 PUBLISH side. `sortedPlans` — the filtered + client-sorted array —
    // not `visiblePlans`: the progressive-disclosure window below is a
    // rendering budget that grows as the user scrolls, and the stepper should
    // walk the whole result set the user filtered down to.
    usePublishDisplayedOrder(CACHE_KEYS.tests.plans(), sortedPlans);

    const {
        visibleRows: visiblePlans,
        hasMore: hasMorePlans,
        loadMore: loadMorePlans,
    } = useThresholdLoadMore(sortedPlans);

    // KPI-card counts — total + the three TestPlanStatus buckets.
    //
    // FILTER-AWARE, and deliberately still CLIENT-SIDE. A filter card's number
    // is a promise about its own click, and these cards set the STATUS filter
    // on top of whatever else is active. Counting the whole array meant that
    // with, say, a frequency filter set, the card advertised rows its own
    // click would not return.
    //
    // Why not a server-side kpiCounts, which is what the sibling surfaces got:
    // this page's filters are not all server filters. `result` comes from
    // `getLastResultKey(p)` and the due buckets from `isOverdue(p,
    // hydratedNow)` — both DERIVED CLIENT-SIDE from the fetched row and the
    // hydration clock. A server count cannot mirror a click that filters on a
    // value the server never computes, so lifting these would have made the
    // cards disagree with the table rather than agree with the click.
    //
    // `total` clears every filter, so it stays the whole set.
    const plansMatchingNonStatus = useMemo(
        () => filterPlans(plans, { ...state, status: undefined }, search, hydratedNow),
        [plans, state, search, hydratedNow],
    );
    const totalPlans = plans.length;
    const activePlans = plansMatchingNonStatus.filter((p) => p.status === 'ACTIVE').length;
    const pausedPlans = plansMatchingNonStatus.filter((p) => p.status === 'PAUSED').length;
    const archivedPlans = plansMatchingNonStatus.filter((p) => p.status === 'ARCHIVED').length;

    // Canonical KPI-card sparklines (shared hook). total is an always-present
    // series; active/paused/archived are forward-only nullable columns (PR3) —
    // empty until ~2 days of snapshot history accrue, never a fake ramp.
    const trendsQuery = useKpiTrends(tenantSlug);
    const testTrends = useMemo(() => {
        const points = trendsQuery.data?.dataPoints;
        const base = buildKpiSparklines(points, (d) => d.testPlansTotal, {
            total: (d) => d.testPlansTotal,
        });
        return {
            ...base,
            active: buildKpiSparklineNullable(points, (d) => d.testPlansActive),
            paused: buildKpiSparklineNullable(points, (d) => d.testPlansPaused),
            archived: buildKpiSparklineNullable(points, (d) => d.testPlansArchived),
        };
    }, [trendsQuery.data]);
    // Distinct sparkline colour per card (canonical allocator).
    const sparkColors = useMemo(
        () => assignSparklineVariants(['total', 'active', 'paused', 'archived']),
        [],
    );

    // Clickable-KPI → table-filter wiring. "Total" clears all filters; each
    // status card toggles the `status` filter to its bucket (mutually
    // exclusive — the hook clears sibling status keys before applying).
    type TestKpiId = 'total' | 'active' | 'paused' | 'archived';
    const testKpiDefs: ReadonlyArray<KpiFilterDef<TestKpiId>> = useMemo(
        () => [
            {
                id: 'total',
                apply: (ctx) => ctx.clearAll(),
                isActive: (s) => Object.keys(s).length === 0,
            },
            {
                id: 'active',
                apply: (ctx) => ctx.set('status', 'ACTIVE'),
                isActive: (s) => (s.status ?? []).includes('ACTIVE'),
                clear: (ctx) => ctx.removeAll('status'),
            },
            {
                id: 'paused',
                apply: (ctx) => ctx.set('status', 'PAUSED'),
                isActive: (s) => (s.status ?? []).includes('PAUSED'),
                clear: (ctx) => ctx.removeAll('status'),
            },
            {
                id: 'archived',
                apply: (ctx) => ctx.set('status', 'ARCHIVED'),
                isActive: (s) => (s.status ?? []).includes('ARCHIVED'),
                clear: (ctx) => ctx.removeAll('status'),
            },
        ],
        [],
    );
    const { activeKpiId: activeTestKpi, toggle: toggleTestKpi } =
        useKpiFilter(testKpiDefs);

    const planColumns = useMemo(
        () =>
            orderColumns(createColumns<TestPlanSummary>([
                {
                    id: 'name', header: t('colHeaders.name'), accessorKey: 'name',
                    cell: ({ row }) => (
                        <TableTitleCell
                            href={tenantHref(`/tests/plans/${row.original.id}`)}
                            className="hover:text-[var(--brand-default)]"
                        >
                            {planName(row.original.name)}
                        </TableTitleCell>
                    ),
                },
                {
                    id: 'status', header: t('colHeaders.status'), accessorKey: 'status',
                    cell: ({ row }) => (
                        <StatusBadge variant={PLAN_STATUS_BADGE[row.original.status] ?? 'neutral'} size="sm">
                            {PLAN_STATUS_LABELS[row.original.status] ?? row.original.status}
                        </StatusBadge>
                    ),
                },
                {
                    id: 'control', header: t('colHeaders.control'), accessorFn: (p) => p.control?.code || p.control?.name || '—',
                    cell: ({ row }) => (
                        <TextLink href={tenantHref(`/controls/${row.original.control.id}`)} tone="muted" className="text-xs">
                            {row.original.control?.code
                                || (row.original.control?.name ? <ContentText text={row.original.control.name} /> : '—')}
                        </TextLink>
                    ),
                },
                {
                    // R3-P1 — method column so manual vs automated plans are
                    // distinguishable on the canonical list (the inherited
                    // panel already shows one; this must not be less informative).
                    id: 'method', header: t('colHeaders.method'),
                    accessorFn: (p) => p.method,
                    cell: ({ row }) => {
                        const m = row.original.method;
                        return (
                            <StatusBadge variant={m === 'AUTOMATED' ? 'info' : 'neutral'} size="sm">
                                {t(`method.${m}` as Parameters<typeof t>[0])}
                            </StatusBadge>
                        );
                    },
                },
                { id: 'frequency', header: t('colHeaders.frequency'), accessorFn: (p) => FREQ_LABELS[p.frequency] || p.frequency },
                {
                    id: 'nextDue', header: t('colHeaders.nextDue'), accessorKey: 'nextDueAt',
                    cell: ({ row }) => {
                        const due = effectiveDue(row.original);
                        return due ? (
                            <span className={isOverdue(row.original, hydratedNow) ? 'text-content-error font-semibold' : 'text-content-muted'}>
                                {formatDate(due)}
                            </span>
                        ) : <span className="text-content-subtle">—</span>;
                    },
                },
                {
                    id: 'lastResult', header: t('colHeaders.lastResult'),
                    accessorFn: (p) => lastResultLabel(p),
                    cell: ({ row }) => {
                        const key = getLastResultKey(row.original);
                        if (key === 'NONE') return <span className="text-content-subtle text-xs">{t('list.noRuns')}</span>;
                        // In-progress is a transient state, not a verdict — keep it
                        // quiet inline text so the result badge stays the one loud
                        // signal in the row (badge-density discipline).
                        if (key === 'IN_PROGRESS') return <span className="text-content-info text-xs">{t('list.inProgress')}</span>;
                        return <StatusBadge variant={RESULT_BADGE[key] || 'neutral'} size="sm">{RESULT_LABELS[key] ?? key}</StatusBadge>;
                    },
                },
                {
                    id: 'runs', header: t('colHeaders.runs'),
                    accessorFn: (p) => p._count?.runs ?? 0,
                    cell: ({ getValue }) => <span className="text-content-subtle">{getValue() as number}</span>,
                },
                {
                    // U3 — the due queue's per-row "Run now", on the row it acts
                    // on. Offered only where it was: an ACTIVE plan that is due
                    // and has no run already open. A plan with an open run shows
                    // nothing rather than a disabled button — the queue made the
                    // same choice, and a second click would mint a duplicate.
                    id: 'quickRun', header: '',
                    enableSorting: false,
                    cell: ({ row }) =>
                        canRunTests &&
                        isDueWithin7Days(row.original, hydratedNow) &&
                        getLastResultKey(row.original) !== 'IN_PROGRESS' ? (
                            <Button
                                // Secondary, not primary: on the register this
                                // repeats once per due row. It was primary on
                                // /tests/due because there it was THE action on
                                // a dedicated queue; a column of primaries here
                                // would compete with the page's own create.
                                variant="secondary"
                                size="xs"
                                onClick={(e) => {
                                    // The row itself navigates to the plan.
                                    e.stopPropagation();
                                    void handleQuickRun(row.original.id);
                                }}
                            >
                                {t('due.runNow')}
                            </Button>
                        ) : null,
                },
            ])),
        [t, tenantHref, orderColumns, FREQ_LABELS, PLAN_STATUS_LABELS, RESULT_LABELS, canRunTests, hydratedNow, handleQuickRun, planName],
    );

    // R3-P1 — columns for the Automated checks view.
    const checkColumns = useMemo(
        () =>
            createColumns<ControlCheck>([
                {
                    id: 'check', header: t('checksList.colCheck'), accessorFn: (c) => c.automationKey,
                    cell: ({ row }) => (
                        <span className="text-xs font-mono text-content-default">{row.original.automationKey}</span>
                    ),
                },
                {
                    id: 'control', header: t('colHeaders.control'),
                    accessorFn: (c) => c.control?.code || c.control?.name || '',
                    cell: ({ row }) => row.original.control ? (
                        <TextLink href={tenantHref(`/controls/${row.original.control.id}`)} tone="muted" className="text-xs">
                            {row.original.control.code || <ContentText text={row.original.control.name} />}
                        </TextLink>
                    ) : <span className="text-content-subtle text-xs">—</span>,
                },
                {
                    id: 'provider', header: t('checksList.colProvider'), accessorFn: (c) => c.provider,
                    cell: ({ row }) => <span className="text-xs text-content-muted">{row.original.provider}</span>,
                },
                {
                    id: 'status', header: t('colHeaders.status'), accessorFn: (c) => c.status,
                    cell: ({ row }) => (
                        <StatusBadge variant={CHECK_STATUS_BADGE[row.original.status] ?? 'neutral'} size="sm">
                            {t.has(`checkStatus.${row.original.status}`)
                                ? t(`checkStatus.${row.original.status}` as Parameters<typeof t>[0])
                                : row.original.status}
                        </StatusBadge>
                    ),
                },
                {
                    id: 'executedAt', header: t('checksList.colExecuted'), accessorKey: 'executedAt',
                    cell: ({ row }) => row.original.executedAt ? (
                        <span className="text-content-muted text-xs">{formatDate(row.original.executedAt)}</span>
                    ) : <span className="text-content-subtle">—</span>,
                },
            ]),
        [t, tenantHref],
    );

    if (loading) return <div className="p-12 text-center text-content-subtle animate-pulse">{t('list.loading')}</div>;

    return (
        <ListPageShell className="animate-fadeIn gap-section">
            <ListPageShell.Header>
                <PageBreadcrumbs
                    items={[
                        { label: t('crumb.dashboard'), href: tenantHref('/dashboard') },
                        { label: t('crumb.tests') },
                    ]}
                    className="mb-1"
                />
                {/* `flex-wrap` + `min-w-0`: on a phone the plans/checks toggle
                    (whose labels never wrap) and the create button do not fit
                    one row, and without these the button was pushed past the
                    edge. */}
                <div className="flex flex-wrap items-start justify-between gap-default">
                    <div className="min-w-0">
                        {/* U4 — sr-only, matching risks / assets / evidence /
                            vendors / tasks. The visible page title is the
                            breadcrumb trail; a second visible H1 directly under
                            it repeated the word "Tests" twice in a row. The
                            heading itself stays for the accessibility tree and
                            for the skip-link target. */}
                        <Heading level={1} id="tests-page-title" className="sr-only">{t('list.title')}</Heading>
                        {/* R3-P1 — the tests-vs-checks distinction, explained at the
                            GLOBAL level (not only inline on a control's two tabs). */}
                        <p className="text-sm text-content-muted mt-1">{t('unified.explanation')}</p>
                        <div className="mt-3">
                            <ToggleGroup
                                ariaLabel={t('unified.viewAria')}
                                selected={view}
                                selectAction={(v) => {
                                    const next = v as 'plans' | 'checks';
                                    setView(next);
                                    // R4-P3 #9 — the plan filters aren't rendered on the
                                    // Checks view, so leaving chips set would strand them
                                    // invisible + inert (and silently re-applied on return).
                                    // Clear them when leaving Plans.
                                    if (next === 'checks') clearAll();
                                }}
                                options={[
                                    { value: 'plans', label: t('unified.tabPlans') },
                                    { value: 'checks', label: t('unified.tabChecks') },
                                ]}
                            />
                        </div>
                    </div>
                    {view === 'plans' && canManagePlans && (
                        <Button variant="primary" icon={<Plus />} onClick={() => setCreateOpen(true)} id="tests-create-plan-btn">
                            {t('unified.testPlanNoun')}
                        </Button>
                    )}
                </div>
            </ListPageShell.Header>

            <ListPageShell.Filters className="space-y-section">
                {view === 'plans' && (<>
                {/* KPI strip — clickable cards filter the table by status. */}
                <KpiStrip>
                    {visibleKpiCards.map((card) => {
                        const cfg: Record<
                            string,
                            {
                                value: number;
                                tone?: 'default' | 'success' | 'attention';
                                sparkline: typeof testTrends.total;
                                sparklineVariant: typeof sparkColors.total;
                            }
                        > = {
                            total: {
                                value: totalPlans,
                                sparkline: testTrends.total,
                                sparklineVariant: sparkColors.total,
                            },
                            active: {
                                value: activePlans,
                                tone: 'success',
                                sparkline: testTrends.active,
                                sparklineVariant: sparkColors.active,
                            },
                            paused: {
                                value: pausedPlans,
                                tone: pausedPlans > 0 ? 'attention' : 'default',
                                sparkline: testTrends.paused,
                                sparklineVariant: sparkColors.paused,
                            },
                            archived: {
                                value: archivedPlans,
                                sparkline: testTrends.archived,
                                sparklineVariant: sparkColors.archived,
                            },
                        };
                        const c = cfg[card.id];
                        if (!c) return null;
                        return (
                            <KpiFilterCard
                                key={card.id}
                                label={card.label}
                                value={c.value}
                                tone={c.tone}
                                sparkline={c.sparkline}
                                sparklineVariant={c.sparklineVariant}
                                sparklineDomain={centeredSparklineDomain(c.sparkline)}
                                onClick={() => toggleTestKpi(card.id as TestKpiId)}
                                selected={activeTestKpi === card.id}
                            />
                        );
                    })}
                </KpiStrip>

                {/* Filter bar (Status / Last Result / Frequency / Due) +
                    live content search + column-visibility gear. Replaces
                    the old All/Overdue/Failed toggle blade. */}
                <FilterToolbar
                    filters={liveFilters}
                    searchId="tests-search"
                    searchPlaceholder={t('list.searchPlaceholder')}
                    actions={
                        <>
                            {/* U2 — the dashboard is reached by an ICON here, not
                                by a tab. `TestsSubNav` was the only bottom-bordered
                                tab nav in the product; the canonical affordance is
                                an icon-only Link in this slot (ControlsClient does
                                the same), stated normatively in views-menu.tsx.

                                The route itself stays. Unlike tasks/dashboard —
                                whose content folded into its list — this one carries
                                completion/pass/fail rates, a ProgressCircle gauge and
                                repeated-failure rollups that have no home on a list
                                page. Only the affordance changed. */}
                            <Tooltip content={t('nav.dashboard')}>
                                <Link href={tenantHref('/tests/dashboard')} aria-label={t('nav.dashboard')} className={buttonVariants({ variant: 'secondary', size: 'icon' })} id="tests-dashboard-btn">
                                    <AppIcon name="dashboard" size={16} />
                                </Link>
                            </Tooltip>
                            {canManagePlans && (
                                <IconAction
                                    variant="primary"
                                    onClick={() => void handleRunDuePlanning()}
                                    loading={planning}
                                    id="run-due-planning-btn"
                                    icon={<AppIcon name="run" size={16} />}
                                    label={t('due.runPlanning')}
                                />
                            )}
                            <Tooltip content={t('nav.accessReviews')}>
                                <Link href={tenantHref('/access-reviews')} aria-label={t('nav.accessReviews')} className={buttonVariants({ variant: 'secondary', size: 'icon' })} id="tests-uar-btn">
                                    <AppIcon name="userCheck" size={16} />
                                </Link>
                            </Tooltip>
                            {columnsDropdown}{filtersDropdown}
                        </>
                    }
                />
                </>)}
            </ListPageShell.Filters>

            <ListPageShell.Body>
                {/* Error + retry — the header/sub-nav above stay mounted so the
                    user keeps their bearings and can jump elsewhere. A failed
                    fetch must not read as "no data". */}
                {((view === 'plans' && plansError) || (view === 'checks' && checksError)) ? (
                    <ErrorState
                        title={t('list.loadErrorTitle')}
                        description={t('list.loadErrorBody')}
                        onRetry={() => { if (view === 'checks') { void mutateChecks(); } else { void mutate(); } }}
                        retryLabel={t('list.retry')}
                        data-testid="tests-load-error"
                    />
                ) : view === 'checks' ? (
                    <DataTable
                        fillBody
                        data={visibleChecks}
                        onReachEnd={hasMoreChecks ? loadMoreChecks : undefined}
                        columns={checkColumns}
                        getRowId={(c) => c.id}
                        loading={checksLoading}
                        selectionEnabled={false}
                        emptyState={t('checksList.empty')}
                        resourceName={(p) => p ? t('checksList.entityPlural') : t('checksList.entitySingular')}
                        data-testid="tests-checks-table"
                        onRowClick={(row) =>
                            row.original.control && guardedPush(tenantHref(`/controls/${row.original.control.id}`))
                        }
                    />
                ) : (
                <DataTable
                    fillBody
                    data={visiblePlans}
                    onReachEnd={hasMorePlans ? loadMorePlans : undefined}
                    columns={planColumns}
                    sortableColumns={sortableColumns}
                    sortBy={sortBy}
                    sortOrder={sortOrder}
                    onSortChange={({ sortBy: nextBy, sortOrder: nextOrder }) => {
                        setSortBy(nextBy);
                        setSortOrder(nextOrder);
                    }}
                    getRowId={(p) => p.id}
                    columnVisibility={columnVisibility}
                    onColumnVisibilityChange={setColumnVisibility}
                    selectionEnabled={canManagePlans}
                    selectedRows={Object.fromEntries(
                        Array.from(selected).map((id) => [id, true]),
                    )}
                    onRowSelectionChange={(rows) =>
                        setSelected(new Set(rows.map((r) => r.original.id)))
                    }
                    selectionControls={() => (
                        <BulkActionBar
                            actions={testBulkActions}
                            onApply={handleBulkApply}
                            applying={bulkApplying}
                            selectedCount={selected.size}
                            entityLabel={t('list.entityPlural')}
                        />
                    )}
                    emptyState={
                        hasActive
                            ? t('list.emptyFiltered')
                            : t('list.emptyNone')
                    }
                    resourceName={(p) => p ? t('list.entityPlural') : t('list.entitySingular')}
                    data-testid="tests-rollup-table"
                    // Row hover band + brand left-band (and double-click →
                    // open the plan), matching every other list table.
                    onRowClick={(row) =>
                        guardedPush(
                            tenantHref(`/tests/plans/${row.original.id}`),
                        )
                    }
                />
                )}
            </ListPageShell.Body>

            <NewTestPlanModal open={createOpen} onClose={() => setCreateOpen(false)} onCreated={fetchData} />
        </ListPageShell>
    );
}
