'use client';

/**
 * The agent register.
 *
 * One row per autonomous agent the tenant runs, showing the four properties
 * that decide how much authority it may hold. Two things about the columns are
 * deliberate and easy to get wrong:
 *
 *   • "Authority tier" and "AI Act" are DIFFERENT taxonomies and sit in
 *     separate columns. One is the agent's operational authority, the other is
 *     the Regulation's classification of the AI system it belongs to. A LOW
 *     agent inside a HIGH AI system is an ordinary combination, and merging the
 *     two columns would make that look like a contradiction.
 *
 *   • An unscored tier renders as "Unscored", never as a dash and never as a
 *     low tier. NULL means nobody has assessed this agent, and the whole
 *     register exists because that is the state you most want to see.
 *
 * ── WHAT CHANGED WHEN THIS BECAME A STANDARD LIST PAGE (AGENTIC UI 1/4) ─────
 *
 * `/agents`, a sidebar destination beside `/policies` and `/vendors`, and the
 * conventions of that shape apply rather than the conventions of an admin leaf:
 *
 *   • NO `back` affordance. A MAIN page has no parent within the tenant, and
 *     `page-segregation.ts` forbids one here.
 *   • The rows and the four KPI numbers both come from the SERVER, filtered by
 *     the same predicate builder. NOTHING on this page filters an array
 *     (#2432).
 *   • `selectionEnabled: false`. There are no batch actions on the register, so
 *     the select column was a control that did nothing AND it stole the single
 *     click — the row's own action silently needed a DOUBLE click (#2434).
 *   • The primary action is `icon={<Plus />}` + the bare noun, in the toolbar
 *     leading slot where every other list page's create button lives.
 *   • Secondary navigation folds into ONE labelled "Views ▾" menu (#2436); the
 *     gears stay outside it and one rung smaller, per the rule recorded at the
 *     ControlsClient call site.
 */
import { useCallback, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useGuardedPush } from '@/lib/nav/use-guarded-push';
import { AI_ACT_TIER_TONE, aiActTierTone } from '@/lib/eu-ai-act/tier-display';
import { Plus } from '@inflect/ui/components/ui/icons/glyphs/plus';
import { Robot } from '@inflect/ui/components/ui/icons/glyphs';
import { EntityListPage } from '@/components/layout/EntityListPage';
import { FilterProvider, useFilterContext, useFilters } from '@/components/ui/filter';
import { useFilterCardVisibility, type CardDefinition } from '@/components/ui/filter';
import { KpiFilterCard } from '@/components/ui/kpi-filter-card';
import { KpiStrip } from '@/components/ui/kpi-strip';
import { createColumns } from '@/components/ui/table';
import { StatusBadge, type StatusBadgeVariant } from '@/components/ui/status-badge';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { InlineNotice } from '@/components/ui/inline-notice';
import { InfoTooltip } from '@/components/ui/tooltip';
import { TruncationBanner } from '@/components/ui/TruncationBanner';
import type { AgentKpiCounts } from '@/app-layer/repositories/RegisteredAgentRepository';
import { BUDGET_RUN_TOKEN_CEILING, MAX_MONTHLY_TOKEN_BUDGET, monthlyBudgetSettingRefusal } from '@/lib/agentic/monthly-budget';
import { isSettableConcurrencyCap, MAX_CONCURRENCY_CAP } from '@/lib/agentic/run-concurrency';
import { apiRefusalMessage } from '@/lib/api-error';
import { localizedCheckTitle } from '@/lib/agentic/agentic-check-titles';
import { useContentText } from '@/lib/content-i18n/use-content-text';
import { NumberStepper } from '@/components/ui/number-stepper';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { AgentsViewsMenu } from './AgentsViewsMenu';
import { buildAgentFilters, AGENT_FILTER_KEYS } from './filter-defs';
import { NewAgentModal, type OwnerOption, type VendorOption } from './NewAgentModal';

export interface AgentRow {
    id: string;
    name: string;
    status: string;
    autonomyLevel: number;
    dataAccessScope: string;
    reversibility: string;
    provenance: string;
    riskTier: string | null;
    isLegacyPlaceholder: boolean;
    /**
     * The accountable human. `RegisteredAgent.ownerUserId` is NOT NULL behind a
     * real FK, so a register row always HAS one; `name` is the nullable half
     * and `email` is what the column falls back to when nobody set a display
     * name. Both are read — see the Agent column's cell.
     */
    owner: { id: string; name: string | null; email: string | null } | null;
    aiSystem: { id: string; riskTier: string; classificationClauseId: string | null } | null;
    _count: { apiKeys: number };
}

interface Props {
    initialRows: AgentRow[];
    tenantSlug: string;
    owners: OwnerOption[];
    vendors: VendorOption[];
    /** Server aggregates — see `RegisteredAgentRepository.kpiCounts`. */
    kpiCounts: AgentKpiCounts;
    /** The three-state governance banner's inputs. */
    governance: GovernanceBannerInput;
    /**
     * The three assurance signals (#2451) — is any of this being CHECKED?
     * `null` when the reader may see the register but not the audit trail; the
     * panel is then absent rather than zeroed, because a zero would answer a
     * question nobody was allowed to ask.
     */
    assurance: AgenticAssurance | null;
    /** Badge count for the Proposals menu entry; `null` when unreadable. */
    proposalsAwaitingReview: number | null;
    /**
     * May this reader REGISTER an agent? Computed on the server by
     * `agentRegisterAffordances` from the three gates a registration passes —
     * the edge, `admin.agent_registry` and `assertAgentGovernanceWrite` — so the
     * button is offered exactly where the server takes the POST (#4471). FALSE
     * for a reader holding only the inventory view key (#3710).
     */
    canWrite: boolean;
    /**
     * May this reader set the concurrent-run cap and the monthly token budget?
     * The same three gates with `assertAgentGovernanceAdmin` as the floor.
     * Defaults to `canWrite`, which it equals for every built-in role.
     */
    canSetCapacity?: boolean;
    /**
     * May this reader schedule the four assurance checks (#5014)? The register
     * write and `tests.create`, computed on the server. Defaults to FALSE.
     */
    canScheduleChecks?: boolean;
    /**
     * `admin.agent_registry` alone — the key the assurance views gate their
     * own pages on. Defaults to `canWrite`.
     */
    canInvestigate?: boolean;
    /** `agentMemoryAffordances`: whether the Memory page opens for this viewer (Step 9). */
    canReadMemories: boolean;
    /**
     * The table holds the first page of a longer register. The KPI cards still
     * count the whole of it, so without a notice the two disagree silently.
     */
    truncated?: boolean;
    /** The page size `truncated` refers to. */
    truncationCap?: number;
    /**
     * May this reader list vendors (`vendors.view`)? The supplier picker is
     * disabled, and says why, when not.
     */
    canListVendors?: boolean;
    /** `mayReadAgentActivity` — the gate the proposals and runs pages ask. */
    canReviewProposals: boolean;
    /** `admin.view` — the compose page's gate (#3710); defaults to `canReviewProposals`. */
    canCompose?: boolean;
    /** `admin.tenant_lifecycle` — the owner-orphan pass page's gate (#3807). */
    canSetOrphanPass?: boolean;
    /** Which assurance surfaces the viewer may read (`agent-oversight-settings.ts`). */
    oversightReads?: Readonly<{ decisions: boolean; receipts: boolean; quarantine: boolean }>;
}

/** Where an agent sits in its lifecycle. Only ACTIVE reaches the agent surface. */
const STATUS_VARIANT: Record<string, StatusBadgeVariant> = {
    DRAFT: 'neutral',
    ACTIVE: 'success',
    SUSPENDED: 'warning',
    RETIRED: 'neutral',
};

/** Operational authority. UNSCORED is rendered separately — it is not a tier. */
const TIER_VARIANT: Record<string, StatusBadgeVariant> = {
    LOW: 'neutral',
    MODERATE: 'info',
    HIGH: 'warning',
    CRITICAL: 'error',
};

const AUTONOMY_MAX = 6;

/**
 * The result of one scheduled agent check, by tone. INCONCLUSIVE is a warning,
 * not a failure: the check could not decide, which is a different thing to act
 * on than a check that decided against the control. A result this client does
 * not know is a warning too, never a pass.
 */
const CHECK_RESULT_CLASS: Record<string, string> = {
    PASS: 'text-content-success',
    FAIL: 'text-content-error',
    INCONCLUSIVE: 'text-content-warning',
};

/** Whether a stored code has a label here: an unknown one is shown as stored. */
function hasOwn(record: Readonly<Record<string, unknown>>, key: string): boolean {
    return Object.prototype.hasOwnProperty.call(record, key);
}

/**
 * The four KPI ids, and the ONLY four.
 *
 * A union rather than `string`, so the card-config record below cannot silently
 * acquire a fifth entry whose filter nobody wrote — and so a rename is a
 * compile error in both the card and its click.
 */
type AgentKpiId = 'total' | 'active' | 'unscored' | 'egress';

export function AgentsClient(props: Props) {
    const t = useTranslations('agents');
    const tGroup = useTranslations('common.filterGroups');
    const filters = useMemo(
        () =>
            buildAgentFilters(
                (k, v) => t(k as Parameters<typeof t>[0], v as Parameters<typeof t>[1]),
                (k) => tGroup(k as Parameters<typeof tGroup>[0]),
            ),
        [t, tGroup],
    );
    const filterCtx = useFilterContext(filters, [...AGENT_FILTER_KEYS]);
    return (
        <FilterProvider value={filterCtx}>
            <AgentsInner {...props} />
        </FilterProvider>
    );
}

function AgentsInner({
    initialRows,
    tenantSlug,
    owners,
    vendors,
    kpiCounts,
    governance,
    assurance,
    proposalsAwaitingReview,
    canWrite,
    canSetCapacity = canWrite,
    canScheduleChecks = false,
    canInvestigate = canWrite,
    canReadMemories,
    truncated = false,
    truncationCap = 200,
    canListVendors = true,
    canReviewProposals,
    canCompose,
    canSetOrphanPass = false,
    oversightReads,
}: Props) {
    const router = useRouter();
    const guardedPush = useGuardedPush();
    const t = useTranslations('agents');
    // `admin.agentDetail.*` stayed in the admin namespace when the register's
    // own copy moved to `agents.register.*` (#2426) — the detail page's ~90
    // keys are a separate move. This page reaches across for exactly ONE of
    // them; see the Agent column's cell for why that sharing is deliberate.
    const tAdmin = useTranslations('admin');
    // The AI-system register's own tier labels, so the two registers name one
    // tier one way.
    const tRisks = useTranslations('risks');
    const tGroup = useTranslations('common.filterGroups');
    const filterDefs = useMemo(
        () =>
            buildAgentFilters(
                (k, v) => t(k as Parameters<typeof t>[0], v as Parameters<typeof t>[1]),
                (k) => tGroup(k as Parameters<typeof tGroup>[0]),
            ),
        [t, tGroup],
    );
    const { state, hasActive, set, clearAll } = useFilters();
    const [showNew, setShowNew] = useState(false);
    const tenantHref = useCallback((path: string) => `/t/${tenantSlug}${path}`, [tenantSlug]);

    // The rows arrive FILTERED. Nothing here narrows them — see the module
    // header and `AgentListFilters`.
    const rows = initialRows;

    // ── KPI strip ───────────────────────────────────────────────────────────
    //
    // Every card registered under this key is `kind: 'kpi'`, deliberately: the
    // visibility hook's stale-data migration only fires when ALL persisted ids
    // are dead, so a mixed registration would leave anyone who ever touched the
    // gear with the new cards hidden.
    const kpiCards: CardDefinition[] = useMemo(
        () => [
            { id: 'total', label: t('register.kpi.total'), kind: 'kpi' },
            { id: 'active', label: t('register.kpi.active'), kind: 'kpi' },
            { id: 'unscored', label: t('register.kpi.unscored'), kind: 'kpi' },
            { id: 'egress', label: t('register.kpi.egress'), kind: 'kpi' },
        ],
        [t],
    );
    const { visibleCards: visibleKpiCards, dropdown: filtersDropdown } =
        useFilterCardVisibility({
            storageKey: 'inflect:filter-vis:agents',
            cards: kpiCards,
        });

    /**
     * The card CLICKS, one per server count, in the same order and with the
     * same term swapped.
     *
     * `set` REPLACES the key's value, which is the move
     * `RegisteredAgentRepository.kpiCounts` counts for. `total` calls
     * `clearAll()` because its number is the unfiltered tenant.
     */
    const applyKpi = useCallback(
        (id: AgentKpiId) => {
            switch (id) {
                case 'total':
                    clearAll();
                    return;
                case 'active':
                    set('status', 'ACTIVE');
                    return;
                case 'unscored':
                    set('riskTier', 'UNSCORED');
                    return;
                case 'egress':
                    set('dataAccessScope', 'EXTERNAL_EGRESS');
                    return;
            }
        },
        [set, clearAll],
    );

    /** Whether a card's own filter is the one currently applied. */
    const kpiSelected = useCallback(
        (id: AgentKpiId): boolean => {
            const one = (key: string, value: string) => {
                const got = (state[key] ?? []) as string[];
                return got.length === 1 && got[0] === value;
            };
            switch (id) {
                case 'total':
                    return !hasActive;
                case 'active':
                    return one('status', 'ACTIVE');
                case 'unscored':
                    return one('riskTier', 'UNSCORED');
                case 'egress':
                    return one('dataAccessScope', 'EXTERNAL_EGRESS');
            }
        },
        [state, hasActive],
    );

    const columns = useMemo(
        () =>
            createColumns<AgentRow>([
                {
                    id: 'name',
                    header: t('register.colAgent'),
                    accessorFn: (r) => r.name,
                    cell: ({ row }) => (
                        <div className="min-w-0" data-testid={`agent-row-${row.original.id}`}>
                            <div className="truncate font-medium text-content-default">
                                {row.original.name}
                            </div>
                            {/* Name, then EMAIL, then "Name not recorded" —
                                never "Unassigned". `ownerUserId` is NOT NULL
                                behind a real FK (the schema calls it "the
                                accountable human", and the two-person rule
                                downstream compares it); only `User.name` is
                                nullable. So the fallback is reachable ONLY for
                                an owner who is on record with no display name,
                                and the register — the surface whose whole job
                                is to answer "who is accountable for this
                                agent" — was answering "nobody" about somebody
                                the database is holding. The email rung comes
                                first because an address is something a reader
                                can act on.

                                The last rung reaches across to the DETAIL
                                page's own key rather than minting a second
                                string for the register, and that is
                                deliberate: the two surfaces answer one
                                question about one agent, and #2380 was them
                                answering it differently. One key is the only
                                arrangement in which they cannot drift apart
                                again. It is read through `tAdmin` because
                                `admin.agentDetail.*` did not move with the
                                register's own copy (#2426).
                                `register.noOwner` — "Unassigned" — is what
                                this rendered before, and nothing should render
                                it again. */}
                            <div className="truncate text-xs text-content-subtle">
                                {row.original.isLegacyPlaceholder
                                    ? t('register.legacyPlaceholder')
                                    : (row.original.owner?.name ??
                                       row.original.owner?.email ??
                                       tAdmin('agentDetail.overview.ownerEmpty'))}
                            </div>
                        </div>
                    ),
                },
                {
                    id: 'status',
                    header: t('register.colStatus'),
                    accessorFn: (r) => r.status,
                    cell: ({ row }) => (
                        <StatusBadge variant={STATUS_VARIANT[row.original.status] ?? 'neutral'}>
                            {t(`register.filterEnums.status.${row.original.status}`)}
                        </StatusBadge>
                    ),
                },
                {
                    id: 'autonomy',
                    header: t('register.colAutonomy'),
                    accessorFn: (r) => r.autonomyLevel,
                    cell: ({ row }) => (
                        <span className="tabular-nums text-content-muted">
                            {t('register.autonomyOf', {
                                level: row.original.autonomyLevel,
                                max: AUTONOMY_MAX,
                            })}
                        </span>
                    ),
                },
                {
                    id: 'dataAccessScope',
                    header: t('register.colAccess'),
                    accessorFn: (r) => r.dataAccessScope,
                    cell: ({ row }) => (
                        <span className="text-content-muted">
                            {t(`register.filterEnums.accessScope.${row.original.dataAccessScope}`)}
                        </span>
                    ),
                },
                {
                    id: 'reversibility',
                    header: t('register.colReversibility'),
                    accessorFn: (r) => r.reversibility,
                    cell: ({ row }) => (
                        <span className="text-content-muted">
                            {t(`register.reversibility.${row.original.reversibility}`)}
                        </span>
                    ),
                },
                {
                    id: 'riskTier',
                    header: t('register.colTier'),
                    accessorFn: (r) => r.riskTier ?? '',
                    cell: ({ row }) =>
                        row.original.riskTier ? (
                            <StatusBadge variant={TIER_VARIANT[row.original.riskTier] ?? 'neutral'}>
                                {/* The filter's own labels. A tier this client
                                    does not know shows as stored rather than as
                                    a missing translation key. */}
                                {hasOwn(TIER_VARIANT, row.original.riskTier)
                                    ? t(`register.filterEnums.riskTier.${row.original.riskTier}`)
                                    : row.original.riskTier}
                            </StatusBadge>
                        ) : (
                            // Not a dash. NULL means nobody has assessed this
                            // agent, and every consumer reads that as deny.
                            <span className="inline-flex items-center gap-tight text-content-subtle">
                                {t('register.unscored')}
                                <InfoTooltip content={t('register.unscoredHint')} />
                            </span>
                        ),
                },
                {
                    id: 'aiAct',
                    header: t('register.colAiAct'),
                    accessorFn: (r) => r.aiSystem?.riskTier ?? '',
                    cell: ({ row }) =>
                        row.original.aiSystem ? (
                            <span className="inline-flex items-center gap-tight">
                                <StatusBadge
                                    // The Regulation's classification of the AI system the agent
                                    // belongs to, toned by the same table as the AI-system
                                    // register; an unknown value is a warning, never neutral.
                                    variant={aiActTierTone(row.original.aiSystem.riskTier)}
                                >
                                    {hasOwn(AI_ACT_TIER_TONE, row.original.aiSystem.riskTier)
                                        ? tRisks(`aiSystems.filterEnums.riskTier.${row.original.aiSystem.riskTier}`)
                                        : row.original.aiSystem.riskTier}
                                </StatusBadge>
                                <span className="tabular-nums text-xs text-content-subtle">
                                    {row.original.aiSystem.classificationClauseId ?? ''}
                                </span>
                            </span>
                        ) : null,
                },
                {
                    id: 'keys',
                    header: t('register.colKeys'),
                    accessorFn: (r) => r._count.apiKeys,
                    cell: ({ row }) => (
                        <span className="tabular-nums text-content-muted">
                            {row.original._count.apiKeys}
                        </span>
                    ),
                },
            ]),
        [t, tAdmin, tRisks],
    );

    // Stable table-model identities — a fresh identity here rebuilds the table
    // model mid-click and kills row interaction (#1678).
    const getAgentRowId = useCallback((r: AgentRow) => r.id, []);

    // The register's only route to the detail page. Without it that page is
    // reachable by typing the URL and by nothing else, so every per-agent
    // surface it hosts (the policy card, the tool pins, the ASI coverage, the
    // circuit breaker, the kill switch) stays as unreachable as it was before
    // the page existed. `onRowClick` is also what makes DataTable mount its
    // trailing chevron column, so the row ADVERTISES that it opens — and with
    // `selectionEnabled: false` below, ONE click is what opens it.
    //
    // `useGuardedPush`, not `router.push`: this is the exact page and the exact
    // click #3099 measured the client router silently dropping during
    // hydration. See src/lib/nav/use-guarded-push.ts.
    const handleAgentRowClick = useCallback(
        (row: { original: AgentRow }) =>
            guardedPush(`/t/${tenantSlug}/agents/${row.original.id}`),
        [guardedPush, tenantSlug],
    );
    // Warm that row's detail route once the pointer RESTS on it, which is what
    // the other seven entity list clients do (`assets`, `controls`, `evidence`,
    // `policies`, `risks`, `tasks`, `vendors`). This register was the only one
    // without it, so an agent row's first click paid the full chunk + RSC wait
    // that no sibling's does — and `/agents/[agentId]` is a heavy page (policy
    // card, tool pins, ASI coverage, circuit breaker, kill switch).
    //
    // `router.prefetch` ONLY, like `policies` and `vendors`. Four siblings also
    // call `usePrefetchTenant()` to warm the detail page's own SWR key; that is
    // a SECOND request per dwelt row, and the route prefetch is the half that
    // removes the chunk + RSC wait. The href is spelled the same way the push
    // above spells it so the two cannot drift apart.
    //
    // NOT a fix for #3099, and must not be read as a test of its hypothesis.
    //
    // (Written as `DataTable` rather than as its JSX opening tag on purpose:
    // `filter-toolbar-coverage` and `columns-dropdown-coverage` decide whether a
    // file mounts a table by matching that opening tag against the file's RAW
    // text, comments included. Writing it that way here made both guards report
    // this file as a table surface with no toolbar and no column gear, which it
    // is not — it mounts no table at all. Twice, in fact: the first attempt to
    // explain the trap quoted the tag and re-triggered it. Tracked separately;
    // the guards should match against code with comments masked.)
    //
    // The shared `DataTable` gates this behind a 120 ms pointer DWELL
    // (`ROW_PREFETCH_DWELL_MS`), while Playwright's `click()` moves the pointer
    // and presses inside one action window — so under E2E the dwell timer is
    // still pending when `handleAgentRowClick` runs and the segment cache is
    // exactly as cold as it was before this existed. A real user who looks at a
    // row before clicking it is the only beneficiary.
    const handleAgentRowPrefetch = useCallback(
        (row: { original: AgentRow }) =>
            router.prefetch(`/t/${tenantSlug}/agents/${row.original.id}`),
        [router, tenantSlug],
    );

    return (
        <>
            <EntityListPage<AgentRow>
                header={{
                    // No `back`. `/agents` is a MAIN page — see the module
                    // header.
                    breadcrumbs: [
                        { label: t('crumbDashboard'), href: tenantHref('/dashboard') },
                        { label: t('register.breadcrumb') },
                    ],
                    title: (
                        <>
                            <Robot className="inline-block mr-2 h-5 w-5 align-text-bottom" />
                            {t('register.title')}
                        </>
                    ),
                    description: t('register.listDescription'),
                }}
                banner={
                    <div className="space-y-compact">
                        <TruncationBanner truncated={truncated} cap={truncationCap} />
                        <GovernanceBanner governance={governance} />
                        {assurance && (
                            <AssurancePanel assurance={assurance} tenantSlug={tenantSlug} canSchedule={canScheduleChecks} />
                        )}
                        <ConcurrencyPanel
                            cap={governance.concurrency.cap}
                            inFlight={governance.concurrency.inFlight}
                            tenantSlug={tenantSlug}
                            canEdit={canSetCapacity}
                        />
                        <BudgetPanel
                            budget={governance.budget?.tokens ?? null}
                            spentThisMonth={governance.budget?.spentThisMonth ?? 0}
                            tenantSlug={tenantSlug}
                            canEdit={canSetCapacity}
                        />
                    </div>
                }
                kpis={
                    <KpiStrip>
                        {visibleKpiCards.map((card) => {
                            const id = card.id as AgentKpiId;
                            const cfg: Record<
                                AgentKpiId,
                                { value: number; tone?: 'default' | 'attention' | 'critical' }
                            > = {
                                total: { value: kpiCounts.total },
                                active: { value: kpiCounts.active },
                                // An unscored agent must not be running, so the
                                // card is loud when it is non-zero and quiet
                                // when it is not. It is never "success" — zero
                                // unscored agents is the ordinary state, not an
                                // achievement.
                                unscored: {
                                    value: kpiCounts.unscored,
                                    tone: kpiCounts.unscored > 0 ? 'critical' : 'default',
                                },
                                egress: {
                                    value: kpiCounts.egress,
                                    tone: kpiCounts.egress > 0 ? 'attention' : 'default',
                                },
                            };
                            const c = cfg[id];
                            if (!c) return null;
                            return (
                                <KpiFilterCard
                                    key={card.id}
                                    // `id` lands on the VALUE span (E2E
                                    // selectors read the number); the
                                    // `data-testid` is the CARD wrapper, which
                                    // is what a rendered test has to scope to
                                    // in order to read a label and its number
                                    // together.
                                    id={`agents-kpi-${card.id}`}
                                    data-testid={`agents-kpi-card-${card.id}`}
                                    label={card.label}
                                    value={c.value}
                                    tone={c.tone}
                                    onClick={() => applyKpi(id)}
                                    selected={kpiSelected(id)}
                                />
                            );
                        })}
                    </KpiStrip>
                }
                filters={{
                    defs: filterDefs,
                    // Search lives INSIDE the filter dropdown — the toolbar's
                    // own contract. There is no separate search bar on any list
                    // page (`r14-no-page-searchbars`).
                    searchId: 'agents-search',
                    searchPlaceholder: t('register.searchPlaceholder'),
                    toolbarLeading: canWrite ? (
                        <Button
                            variant="primary"
                            icon={<Plus />}
                            id="new-agent-btn"
                            onClick={() => setShowNew(true)}
                        >
                            {t('register.addAgent')}
                        </Button>
                    ) : undefined,
                    // The secondary navigation folds into ONE labelled
                    // "Views ▾" menu; the gears stay OUTSIDE it and one rung
                    // smaller — they are table chrome, not views.
                    toolbarActions: (
                        <>
                            <AgentsViewsMenu
                                current="register"
                                tenantSlug={tenantSlug}
                                canReviewProposals={canReviewProposals}
                                canCompose={canCompose}
                                canSetOrphanPass={canSetOrphanPass}
                                oversightReads={oversightReads}
                                // `admin.agent_registry` — the same key the
                                // three assurance surfaces gate themselves on.
                                canInvestigate={canInvestigate}
                                canReadMemories={canReadMemories}
                                // The governance pack asks the INVENTORY read
                                // (#3710), which this page already required.
                                canReadReports
                                proposalsAwaitingReview={proposalsAwaitingReview}
                            />
                            {filtersDropdown}
                        </>
                    ),
                }}
                table={{
                    'data-testid': 'agents-table',
                    data: rows,
                    columns,
                    getRowId: getAgentRowId,
                    onRowClick: handleAgentRowClick,
                    onRowPrefetch: handleAgentRowPrefetch,
                    // No batch actions exist on the register, so the select
                    // column was a checkbox that did nothing AND it took the
                    // single click away from the row's real action (#2434).
                    selectionEnabled: false,
                    resourceName: (plural) =>
                        plural
                            ? t('register.resourcePlural')
                            : t('register.resourceSingular'),
                    emptyState: (
                        <EmptyState
                            icon={Robot}
                            title={
                                hasActive
                                    ? t('register.emptyMatchingTitle')
                                    : t('register.emptyTitle')
                            }
                            description={
                                hasActive
                                    ? t('register.emptyMatchingDesc')
                                    : t('register.emptyDesc')
                            }
                        />
                    ),
                }}
            />
            {showNew && (
                <NewAgentModal
                    tenantSlug={tenantSlug}
                    owners={owners}
                    vendors={vendors}
                    canListVendors={canListVendors}
                    onClose={() => setShowNew(false)}
                    onCreated={() => {
                        setShowNew(false);
                        router.refresh();
                    }}
                />
            )}
        </>
    );
}

/**
 * THE GOVERNANCE STATUS BANNER — three states, one sentence each (#2431).
 *
 * The register's central claim is printed in its own description: "an agent must
 * be ACTIVE here before a credential bound to it may use the agent surface".
 * That claim is CONDITIONAL on `TenantSecuritySettings.requireRegisteredAgent`,
 * and a page that shows the rows without saying so is a page whose headline
 * sentence may be false for the tenant reading it.
 *
 *   NOT ENFORCING      → warning. Every row here is a record and nothing more:
 *                        suspending an agent records the state and stops
 *                        nothing. This is the loudest of the three because it
 *                        is the one where the operator's mental model is wrong.
 *   ENFORCING, N UNBOUND → warning, with N. The gate is on and N live MCP
 *                        credentials name no agent, so each is refused at
 *                        `/api/mcp` with `no_agent_binding`. It presents as an
 *                        integration that stopped working for no visible
 *                        reason, and the fix is on this page.
 *   ENFORCING          → info. On, nothing unbound, nothing to do.
 *
 * All three RENDER. An "everything is fine" state that renders nothing leaves
 * the reader unable to tell "enforcing" from "this page does not say".
 */
/** The three assurance signals, as the register renders them. */
export interface AgenticAssurance {
    riskCoverage: { scored: number; total: number };
    sampleAudit: { answered: number; dissented: number; disagreementRate: number | null };
    controlTests: Array<{
        checkId: string;
        title: string;
        result: string | null;
        lastRunAt: string | Date | null;
        /** Whether a plan runs this check (#5014). Absent reads as scheduled, so nothing is offered on a guess. */
        scheduled?: boolean;
    }>;
}

/**
 * IS ANY OF THIS BEING CHECKED?
 *
 * The banner above says whether the boundary is switched on. This says whether
 * anybody is verifying that it works — the question an assessor asks and the one
 * the register could not previously answer at all.
 *
 * A check that has NEVER RUN renders as "never run", never as absent. Omission
 * reads as a pass, and "no result" and "passed" are the two things an assurance
 * surface must never conflate.
 */
export function AssurancePanel({
    assurance,
    tenantSlug,
    canSchedule = false,
}: {
    assurance: AgenticAssurance;
    tenantSlug?: string;
    /** May this reader schedule the checks (#5014)? Computed on the server. */
    canSchedule?: boolean;
}) {
    const t = useTranslations('agents');
    // The control-test register's own result labels: these are control tests.
    const tTests = useTranslations('controlTests');
    const tChecks = useTranslations('agentChecks');
    const { riskCoverage: rc, sampleAudit: sa, controlTests } = assurance;
    const unscored = rc.total - rc.scored;
    const unscheduled = controlTests.some((c) => c.scheduled === false);

    return (
        <div className="space-y-tight text-sm" data-testid="agents-assurance">
            <p className="text-xs uppercase tracking-wide text-content-subtle">
                {t('register.assurance.heading')}
            </p>

            <p data-testid="agents-assurance-coverage">
                {rc.total === 0
                    ? t('register.assurance.coverageEmpty')
                    : unscored === 0
                      ? t('register.assurance.coverageComplete', { total: rc.total })
                      : t('register.assurance.coveragePartial', { scored: rc.scored, total: rc.total, unscored })}
            </p>

            <p data-testid="agents-assurance-sample">
                {sa.disagreementRate === null
                    ? t('register.assurance.sampleNone')
                    : t('register.assurance.sampleRate', {
                          percent: Math.round(sa.disagreementRate * 100),
                          dissented: sa.dissented,
                          answered: sa.answered,
                      })}
            </p>

            <ul className="space-y-tight" data-testid="agents-assurance-checks">
                {controlTests.map((c) => (
                    <li key={c.checkId}>
                        <span className="text-content-default">{localizedCheckTitle(c.checkId, c.title, tChecks)}</span>{' '}
                        {c.result === null ? (
                            <span className="text-content-warning" data-testid={`agents-assurance-never-${c.checkId}`}>
                                {c.scheduled === false
                                    ? t('register.assurance.checkNotScheduled')
                                    : t('register.assurance.checkNeverRun')}
                            </span>
                        ) : (
                            <span
                                className={hasOwn(CHECK_RESULT_CLASS, c.result) ? CHECK_RESULT_CLASS[c.result] : 'text-content-warning'}
                                data-testid={`agents-assurance-result-${c.checkId}`}
                            >
                                {hasOwn(CHECK_RESULT_CLASS, c.result) ? tTests(`result.${c.result}`) : c.result}
                            </span>
                        )}
                    </li>
                ))}
            </ul>

            {canSchedule && unscheduled && tenantSlug && <ScheduleAssuranceChecks tenantSlug={tenantSlug} />}
        </div>
    );
}

/** One check's line of the setup's answer, as the panel renders it. */
interface AssuranceSetupStep {
    check: string;
    title: string;
    outcome: 'UNCHANGED' | 'DIFFERS' | 'WOULD_CHANGE' | 'CHANGED';
    control: { id: string; code: string | null; name: string } | null;
}

/** The facts a refusal's sentence is written from (`AssuranceRefusalMessage`). */
type AssuranceRefusalMessage = { key: string } & Record<string, string | number>;

type AssuranceSetupAnswer =
    | { ok: false; refusal: string; detail: string; check?: string; message?: AssuranceRefusalMessage }
    | { ok: true; applied: boolean; steps: AssuranceSetupStep[] };

/**
 * SCHEDULE THE FOUR CHECKS (#5014). A dry run first, which names the control
 * each new plan would sit on, then the write on confirmation. The server
 * decides everything, including the control; this renders its answer.
 */
export function ScheduleAssuranceChecks({ tenantSlug }: { tenantSlug: string }) {
    const t = useTranslations('agents');
    const tChecks = useTranslations('agentChecks');
    const tc = useContentText();
    const router = useRouter();
    const [busy, setBusy] = useState(false);
    const [preview, setPreview] = useState<AssuranceSetupStep[] | null>(null);
    const [error, setError] = useState<string | null>(null);

    async function post(apply: boolean): Promise<AssuranceSetupAnswer | null> {
        const res = await fetch(`/api/t/${tenantSlug}/admin/agents/assurance-checks`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ apply }),
        });
        const body: unknown = await res.json().catch(() => null);
        if (!res.ok) {
            setError(apiRefusalMessage(body, t('register.assurance.schedule.failed')));
            return null;
        }
        return body as AssuranceSetupAnswer;
    }

    async function run(apply: boolean) {
        setBusy(true);
        setError(null);
        try {
            const answer = await post(apply);
            if (!answer) return;
            if (!answer.ok) {
                setPreview(null);
                // The refusal in the reader's language where the server named
                // its sentence; the English `detail` otherwise.
                const m = answer.message;
                const refusalKey = m ? `refusal.${m.key}` : null;
                setError(
                    m && refusalKey && typeof tChecks.has === 'function' && tChecks.has(refusalKey)
                        ? tChecks(refusalKey, {
                              ...m,
                              title: answer.check ? localizedCheckTitle(answer.check, answer.check, tChecks) : '',
                          })
                        : answer.detail,
                );
                return;
            }
            if (!apply) {
                setPreview(answer.steps.filter((s) => s.outcome === 'WOULD_CHANGE'));
                return;
            }
            setPreview(null);
            router.refresh();
        } catch {
            setError(t('register.assurance.schedule.failed'));
        } finally {
            setBusy(false);
        }
    }

    return (
        <div className="space-y-tight" data-testid="agents-assurance-schedule">
            {preview === null ? (
                <Button variant="secondary" size="sm" loading={busy} onClick={() => run(false)} id="agents-assurance-schedule-preview">
                    {t('register.assurance.schedule.button')}
                </Button>
            ) : (
                <>
                    <p>{t('register.assurance.schedule.previewIntro')}</p>
                    <ul className="list-disc pl-6" data-testid="agents-assurance-schedule-preview-list">
                        {preview.map((s) => (
                            <li key={s.check}>
                                {t('register.assurance.schedule.previewLine', {
                                    title: localizedCheckTitle(s.check, s.title, tChecks),
                                    control: s.control ? `${s.control.code ?? ''} ${tc(s.control.name)}`.trim() : '',
                                })}
                            </li>
                        ))}
                    </ul>
                    <div className="flex gap-compact">
                        <Button variant="secondary" size="sm" loading={busy} onClick={() => run(true)} id="agents-assurance-schedule-apply">
                            {t('register.assurance.schedule.confirm')}
                        </Button>
                        <Button variant="secondary" size="sm" disabled={busy} onClick={() => setPreview(null)}>
                            {t('register.assurance.schedule.cancel')}
                        </Button>
                    </div>
                </>
            )}
            {error && (
                <InlineNotice variant="error" data-testid="agents-assurance-schedule-error">
                    {error}
                </InlineNotice>
            )}
        </div>
    );
}

/**
 * WHAT THE BANNER NEEDS, AND WHY THE NAMES ARE NOT OPTIONAL (#2565).
 *
 * `unboundCredentialSamples` is REQUIRED, not `?`. A dropped field is the
 * entire defect this shape exists to close — the banner used to be handed a
 * count and nothing else — and a required member makes `tsc` name every call
 * site that would silently fall back to the count again.
 */
export interface GovernanceBannerInput {
    enforcing: boolean;
    /** The TOTAL. The list below is a bounded head of it, never a substitute. */
    unboundCredentials: number;
    /** Named credentials, so the operator knows which integration stopped. */
    unboundCredentialSamples: { id: string; name: string; keyPrefix: string }[];
    /**
     * #3484 — the concurrent-run cap and how much of it is in use.
     *
     * `cap: null` is NO CAP and `cap: 0` means no agentic run may start. Two
     * different states, kept apart all the way to the input below, because
     * collapsing them would turn "stop" into "unlimited" on a form.
     *
     * `inFlight` is only COUNTED when a cap is set — the read short-circuits
     * otherwise, so an uncapped tenant does not pay a query for a figure it
     * has no denominator for. The panel's uncapped sentence therefore does not
     * quote it.
     */
    concurrency: { cap: number | null; inFlight: number };
    /**
     * #3777 — the monthly token budget and this UTC month's spend, summed only
     * when a budget is set. OPTIONAL here so a caller that predates it reads
     * as "no budget", which is what an absent budget is.
     */
    budget?: { tokens: number | null; spentThisMonth: number };
}

/**
 * THE CONCURRENT-RUN CAP, editable where the agent controls already live
 * (#3484).
 *
 * Here and not on a new admin page, and not folded into the governance notice
 * above: that notice is a three-state read-only statement about whether the
 * boundary is switched on, and an editable number inside an `InlineNotice`
 * reads as an alert about itself. This sits beside `AssurancePanel`, which is
 * the same region and the same compact-text idiom.
 *
 * The SECOND axis beside the monthly token budget, and the panel says so,
 * because an operator looking for "why did my run get refused" needs to know
 * which of the two refused it.
 */
export function ConcurrencyPanel({
    cap,
    inFlight,
    tenantSlug,
    canEdit = true,
}: {
    cap: number | null;
    inFlight: number;
    tenantSlug: string;
    /**
     * Whether this reader may SET the cap (`admin.agent_registry`, the route's
     * key). FALSE renders the state sentence alone: a reader holding only the
     * inventory view key (#3710) sees the cap and is offered no control whose
     * every press would be refused.
     */
    canEdit?: boolean;
}) {
    const t = useTranslations('agents');
    const router = useRouter();
    // `''` is the EMPTY input, which submits as "no cap". `'0'` is a cap of
    // zero. The two are different strings here for the same reason they are
    // different values in the column.
    const [draft, setDraft] = useState(cap === null ? '' : String(cap));
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);

    async function save() {
        setSaving(true);
        setError(null);
        try {
            const trimmed = draft.trim();
            const next = trimmed === '' ? null : Number(trimmed);
            // The server's own rule, from the module the setter reads it from,
            // so the limit refused here is the limit refused there (#4471).
            if (!isSettableConcurrencyCap(next)) {
                setError(t('register.concurrency.invalid', { max: MAX_CONCURRENCY_CAP }));
                return;
            }
            const res = await fetch(
                `/api/t/${tenantSlug}/admin/agents/concurrency`,
                {
                    method: 'PATCH',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ cap: next }),
                },
            );
            if (!res.ok) {
                // The server's own reason, not a generic one. `apiRefusalMessage`
                // reads every shape a refusal arrives in: the envelope's message,
                // a validation error's per-field reasons, and the edge's flat
                // `{ error: '…' }` (#4471).
                const body: unknown = await res.json().catch(() => null);
                setError(apiRefusalMessage(body, t('register.concurrency.saveFailed')));
                return;
            }
            // Re-read from the server rather than patching local state: the
            // IN-FLIGHT count comes from the same read and is not something
            // this form knows.
            router.refresh();
        } catch {
            setError(t('register.concurrency.saveFailed'));
        } finally {
            setSaving(false);
        }
    }

    return (
        <div className="space-y-tight text-sm" data-testid="agents-concurrency">
            <p className="text-xs uppercase tracking-wide text-content-subtle">
                {t('register.concurrency.heading')}
            </p>
            <p data-testid="agents-concurrency-state">
                {cap === null
                    // `uncapped`, NOT `noCap`: `empty-state-tone` classifies any
                    // `noX` key as an empty-state title and holds it to the
                    // locked "No X yet" voice — no period, no trailing clause.
                    // This is a status sentence, not an empty state, so the KEY
                    // was wrong rather than the copy.
                    //
                    // And it quotes NO COUNT. The server only counts when a cap
                    // is set, so the figure here would be a false zero — the
                    // same distinction `spentThisMonth` draws about its own
                    // short circuit.
                    ? t('register.concurrency.uncapped')
                    : t('register.concurrency.capped', { cap, inFlight })}
            </p>
            {canEdit && (
                <div className="flex items-center gap-tight">
                    <label className="sr-only" htmlFor="agent-concurrency-cap">
                        {t('register.concurrency.inputLabel')}
                    </label>
                    <input
                        id="agent-concurrency-cap"
                        type="number"
                        min={0}
                        max={MAX_CONCURRENCY_CAP}
                        inputMode="numeric"
                        value={draft}
                        onChange={(e) => setDraft(e.target.value)}
                        placeholder={t('register.concurrency.placeholder')}
                        className="w-24 rounded border border-border bg-surface px-2 py-1"
                        data-testid="agents-concurrency-input"
                    />
                    <Button
                        size="sm"
                        variant="secondary"
                        onClick={save}
                        disabled={saving}
                        data-testid="agents-concurrency-save"
                    >
                        {t('register.concurrency.save')}
                    </Button>
                </div>
            )}
            {/* The hint tells an editor what to type, so it goes with the input. */}
            {canEdit && (
                <p className="text-xs text-content-muted" data-testid="agents-concurrency-hint">
                    {t('register.concurrency.hint', { max: MAX_CONCURRENCY_CAP })}
                </p>
            )}
            {error && (
                <InlineNotice variant="warning" data-testid="agents-concurrency-error">
                    {error}
                </InlineNotice>
            )}
        </div>
    );
}

/**
 * THE MONTHLY TOKEN BUDGET, beside the cap (#3777, owner decision): the two
 * capacity axes in one place, under one key, in one idiom.
 *
 * `budget: null` is NO BUDGET and `0` refuses every run, kept apart as the cap
 * keeps its two. A budget above 0 and below one run's ceiling would refuse
 * every run while reading as a budget; the server refuses it, and this panel
 * refuses it first with the same reason, so nobody saves a budget that can
 * never admit a run.
 */
export function BudgetPanel({
    budget,
    spentThisMonth,
    tenantSlug,
    canEdit = true,
}: {
    budget: number | null;
    spentThisMonth: number;
    tenantSlug: string;
    /** Whether this reader may SET it (`admin.agent_registry`); FALSE shows the state alone. */
    canEdit?: boolean;
}) {
    const t = useTranslations('agents');
    const router = useRouter();
    // A CHOICE BETWEEN TWO STATES, as on the security page's rotation card:
    // "no budget" is a named choice, never an empty box, and the stepper
    // starts at a value that admits runs.
    const [mode, setMode] = useState<'none' | 'set'>(budget === null ? 'none' : 'set');
    const [value, setValue] = useState<number>(budget ?? BUDGET_RUN_TOKEN_CEILING * 50);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const next = mode === 'none' ? null : value;
    const refusal = monthlyBudgetSettingRefusal(next);

    async function save() {
        setSaving(true);
        setError(null);
        try {
            const res = await fetch(`/api/t/${tenantSlug}/admin/agents/budget`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ budget: next }),
            });
            if (!res.ok) {
                const body: unknown = await res.json().catch(() => null);
                setError(apiRefusalMessage(body, t('register.budget.saveFailed')));
                return;
            }
            // Re-read from the server: the month's spend comes from the same read.
            router.refresh();
        } catch {
            setError(t('register.budget.saveFailed'));
        } finally {
            setSaving(false);
        }
    }

    return (
        <div className="space-y-tight text-sm" data-testid="agents-budget">
            <p className="text-xs uppercase tracking-wide text-content-subtle">
                {t('register.budget.heading')}
            </p>
            <p data-testid="agents-budget-state">
                {budget === null
                    // No spend is quoted with no budget: it is summed only
                    // against a budget, so the figure would be a false zero.
                    ? t('register.budget.unbudgeted')
                    : t('register.budget.budgeted', { budget, spent: spentThisMonth })}
            </p>
            {canEdit && (
                <div className="flex flex-wrap items-center gap-tight">
                    <RadioGroup
                        value={mode}
                        onValueChange={(v) => setMode(v as 'none' | 'set')}
                        aria-label={t('register.budget.modeAria')}
                        className="flex flex-wrap items-center gap-compact"
                    >
                        {(['none', 'set'] as const).map((m) => (
                            <label key={m} htmlFor={`agents-budget-mode-${m}`} className="flex items-center gap-tight cursor-pointer">
                                <RadioGroupItem id={`agents-budget-mode-${m}`} value={m} size="sm" data-testid={`agents-budget-mode-${m}`} />
                                {m === 'none' ? t('register.budget.useNone') : t('register.budget.useSet')}
                            </label>
                        ))}
                    </RadioGroup>
                    {mode === 'set' && (
                        <NumberStepper
                            id="agent-monthly-budget"
                            value={value}
                            onChange={setValue}
                            min={0}
                            max={MAX_MONTHLY_TOKEN_BUDGET}
                            step={BUDGET_RUN_TOKEN_CEILING}
                            ariaLabel={t('register.budget.inputLabel')}
                            decrementAriaLabel={t('register.budget.decrease')}
                            incrementAriaLabel={t('register.budget.increase')}
                            className="max-w-xs"
                            data-testid="agents-budget-input"
                        />
                    )}
                    <Button
                        size="sm"
                        variant="secondary"
                        onClick={save}
                        disabled={saving || refusal !== null || next === budget}
                        data-testid="agents-budget-save"
                    >
                        {t('register.budget.save')}
                    </Button>
                </div>
            )}
            {canEdit && (
                <p className="text-xs text-content-muted">
                    {t('register.budget.hint', { ceiling: BUDGET_RUN_TOKEN_CEILING })}
                </p>
            )}
            {canEdit && refusal === 'BELOW_ONE_RUN' && (
                <InlineNotice variant="warning" data-testid="agents-budget-below-one-run">
                    {t('register.budget.belowOneRun', { ceiling: BUDGET_RUN_TOKEN_CEILING })}
                </InlineNotice>
            )}
            {canEdit && mode === 'set' && value === 0 && (
                <p className="text-xs text-content-muted" data-testid="agents-budget-zero">
                    {t('register.budget.zero')}
                </p>
            )}
            {error && (
                <InlineNotice variant="warning" data-testid="agents-budget-error">
                    {error}
                </InlineNotice>
            )}
        </div>
    );
}

export function GovernanceBanner({ governance }: { governance: GovernanceBannerInput }) {
    const t = useTranslations('agents');
    if (!governance.enforcing) {
        return (
            <InlineNotice variant="warning" data-testid="agents-governance-banner">
                {t('register.governance.notEnforcing')}
            </InlineNotice>
        );
    }
    if (governance.unboundCredentials > 0) {
        const named = governance.unboundCredentialSamples;
        // What the list could not fit. Never negative: the samples are a head
        // of the counted population, so the count is the larger of the two.
        const unnamed = governance.unboundCredentials - named.length;
        return (
            <InlineNotice variant="warning" data-testid="agents-governance-banner">
                <div className="space-y-1">
                    <p>
                        {t('register.governance.enforcingUnbound', {
                            count: governance.unboundCredentials,
                        })}
                    </p>
                    {/* The NAMES, as JSX rather than as an ICU parameter: a key
                        name is operator-supplied text and does not belong
                        inside a translated sentence. Same markup as the
                        security card's pre-flight list, so the two surfaces
                        that talk about the same credentials look alike. */}
                    {named.length > 0 && (
                        <ul className="list-disc pl-5" data-testid="agents-governance-unbound">
                            {named.map((c) => (
                                <li key={c.id}>
                                    <span className="font-medium">{c.name}</span>{' '}
                                    <code className="text-content-muted">{c.keyPrefix}…</code>
                                </li>
                            ))}
                            {unnamed > 0 && (
                                <li data-testid="agents-governance-unbound-more">
                                    {t('register.governance.unboundMore', { count: unnamed })}
                                </li>
                            )}
                        </ul>
                    )}
                </div>
            </InlineNotice>
        );
    }
    return (
        <InlineNotice variant="info" data-testid="agents-governance-banner">
            {t('register.governance.enforcing')}
        </InlineNotice>
    );
}
