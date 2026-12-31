'use client';

import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useTranslations } from 'next-intl';

import { Card } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { SkeletonCard } from '@/components/ui/skeleton';
import { InlineNotice } from '@/components/ui/inline-notice';
import { TruncationBanner } from '@/components/ui/TruncationBanner';
import { Heading } from '@/components/ui/typography';
import { ToggleGroup } from '@/components/ui/toggle-group';
import { DashboardLayout } from '@/components/layout/DashboardLayout';
import { formatDateTime } from '@inflect/ui/lib/format-date';
import { useTenantHref } from '@/lib/tenant-context-provider';
import { MAPPING_EDGE_CAP } from '@/lib/mapping-edge-cap';
import type { HarnessMatrixView, HarnessScannerKeysView } from '@/lib/agentic/harness-read-model';
import type { HarnessEstateHealthView } from '@/lib/agentic/harness-estate-health';
import type { PaymentDiscoveryState } from '@/lib/agentic/payment-discovery-basis';
import type { ThirdPartyAppInventoryView } from '@/lib/agentic/third-party-app-read-model';
import type { AgentRuleInventoryView } from '@/lib/agentic/agent-rule-read-model';
import type { ApproverKeysView, ProberKeysView, ProbeRunDetailView, ProbeRunInventoryView } from '@/lib/agentic/probe-run-read-model';
import type { RagHistoryView } from '@/lib/ai/evals/rag-history-view';
import type { BehaviourReportView } from './behaviour/BehaviourTab';

import { AgentsViewsMenu } from '../AgentsViewsMenu';
import { ExportPackButton } from './ExportPackButton';
import { Metric, type DefinitionView, type MeasureView } from './Metric';
import { SpendingAuthorityRows, type SpendingEnvelopeRow, type SpendingFindingRow } from './SpendingAuthorityRows';

/**
 * The harness tab loads on demand. It is not the default tab, and its matrix,
 * modals and key management are client code the governance pack never runs;
 * imported statically, they put the route past its First Load JS budget
 * (`tests/guardrails/bundle-size-budget.test.ts`). A budget raise would have
 * loosened the catch-all for every tenant page to make room for one tab.
 */
const HarnessTab = dynamic(() => import('./harness/HarnessTab').then((m) => m.HarnessTab), {
    loading: () => <SkeletonCard lines={4} />,
});

/** Loaded on demand for the same reason: the integrations view is not the default tab either. */
const IntegrationsTab = dynamic(() => import('./integrations/IntegrationsTab').then((m) => m.IntegrationsTab), {
    loading: () => <SkeletonCard lines={4} />,
});

/** Loaded on demand for the same reason: the agent surface view is not the default tab either. */
const AgentSurfaceTab = dynamic(() => import('./agent-surface/AgentSurfaceTab').then((m) => m.AgentSurfaceTab), {
    loading: () => <SkeletonCard lines={4} />,
});

/** Loaded on demand for the same reason: the probes view is not the default tab either. */
const ProbesTab = dynamic(() => import('./probes/ProbesTab').then((m) => m.ProbesTab), {
    loading: () => <SkeletonCard lines={4} />,
});

/** Loaded on demand for the same reason: the behaviour view is not the default tab either. */
const BehaviourTab = dynamic(() => import('./behaviour/BehaviourTab').then((m) => m.BehaviourTab), {
    loading: () => <SkeletonCard lines={4} />,
});

/** Loaded on demand for the same reason, and for its chart: the evaluations view is not the default tab either. */
const EvaluationsTab = dynamic(() => import('./evaluations/EvaluationsTab').then((m) => m.EvaluationsTab), {
    loading: () => <SkeletonCard lines={4} />,
});

/** One report's envelope, as it crosses the server/client boundary. */
interface EnvelopeView<TBody> {
    reportId: string;
    generatedAt: string;
    window: { days: number; since: string } | null;
    truncated: boolean;
    metrics: Record<string, MeasureView>;
    definitions: DefinitionView[];
    body: TBody;
}

interface InventoryRow {
    agentId: string;
    name: string;
    status: string;
    autonomyLevel: number;
    provenance: string;
    ownerName: string | null;
    riskTier: string | null;
}

interface AsiAgentRow {
    agentId: string;
    name: string;
    status: string;
    covered: string[];
    partiallyCovered: string[];
    reviewNeeded: string[];
    uncovered: string[];
    notApplicable: string[];
}

interface KillHistoryRow {
    id: string;
    scope: 'AGENT' | 'TENANT';
    agentName: string | null;
    reason: string;
    engagedAt: string;
    liftedAt: string | null;
    durationMinutes: number;
    stillInForce: boolean;
}

interface ThirdPartyAgentRow {
    agentId: string;
    name: string;
    vendorId: string | null;
    vendorName: string | null;
    vendorUnresolved: boolean;
    latestCompletedAssessment: { id: string; decidedAt: string; riskRating: string | null } | null;
    openAssessments: number;
}

export interface PackView {
    generatedAt: string;
    tenantId: string;
    inventory: EnvelopeView<{ agents: InventoryRow[]; legacyPlaceholderPresent: boolean }>;
    asiCoverage: EnvelopeView<{
        frameworkInstalled: boolean;
        framework: { key: string; name: string } | null;
        agents: AsiAgentRow[];
        /** The agent row cap fired. Absent: the envelope's `truncated` decides, as before. */
        agentsTruncated?: boolean;
        /** The mapping-edge read behind the inherited routes was cut (`MAPPING_EDGE_CAP`). */
        mappingEdgesTruncated?: boolean;
    }>;
    approvals: EnvelopeView<{ unobservable: readonly string[] }>;
    incidents: EnvelopeView<{ kills: KillHistoryRow[]; drills: unknown[] }>;
    thirdParty: EnvelopeView<{ agents: ThirdPartyAgentRow[] }>;
    workpaperReview: EnvelopeView<{ samplePercent: number }>;
    spendingAuthority: EnvelopeView<{
        envelopes: SpendingEnvelopeRow[];
        findings: SpendingFindingRow[];
        discovery: { state: PaymentDiscoveryState };
    }>;
}

/**
 * A report's figures, each with its definition. One helper rather than five
 * copies: the definitions arrive keyed by id and the metrics by the same id, so
 * the pairing is mechanical — and doing it per report by hand is five chances to
 * pair them differently.
 */
function Metrics({ envelope }: { envelope: EnvelopeView<unknown> }) {
    const byId = new Map(envelope.definitions.map((d) => [d.id, d]));
    return (
        <div className="grid grid-cols-1 gap-default sm:grid-cols-2 lg:grid-cols-3">
            {Object.entries(envelope.metrics).map(([id, measure]) => (
                <Metric key={id} id={id} measure={measure} definition={byId.get(id)} />
            ))}
        </div>
    );
}

/**
 * A report whose read hit its row cap says so, beside the figures it bounded.
 * `cut` overrides the envelope's flag for a report whose body says WHICH bound
 * fired (the ASI report), so a cut this sentence does not describe does not
 * borrow it.
 */
function Truncated({ envelope, cut }: { envelope: EnvelopeView<unknown>; cut?: boolean }) {
    const t = useTranslations('agents');
    if (!(cut ?? envelope.truncated)) return null;
    return (
        <InlineNotice variant="warning" icon={null} data-testid={`truncated-${envelope.reportId}`}>
            {/* "A report over 'the most recent 500' that presents itself as a
                report over everything is a denominator quietly replaced by a
                smaller one." */}
            {t('reports.truncated')}
        </InlineNotice>
    );
}

interface ReportsCommonProps {
    tenantSlug: string;
    /** `mayReadAgentActivity` — the proposals and runs entries' own gate. */
    canReviewProposals: boolean;
    /** `admin.view` — the compose entry's gate; defaults to `canReviewProposals`. */
    canCompose?: boolean;
    /**
     * `admin.agent_registry` — the receipts / quarantine / review-quality
     * entries' gate. NOT true by construction since #3710: this page needs only
     * the inventory read, which a view-key reader holds without this key.
     */
    canInvestigate: boolean;
    /** `admin.tenant_lifecycle` — the views menu offers Owner departures (#4903). */
    canSetOrphanPass?: boolean;
    /** `agentMemoryAffordances`: whether the Memory page opens for this viewer. */
    canReadMemories: boolean;
    /**
     * `evidence.edit`. NOT true by construction: the register key and the
     * evidence key are separate grants, so an assessor-facing reader can hold
     * this page and still be unable to file what it renders. The button is
     * hidden rather than shown-and-refused — an action that always 403s is a
     * defect report waiting to be filed against a working permission model.
     */
    canExport: boolean;
    /**
     * `mayReadRagEvaluationHistory`: the platform evaluation's figures are the
     * operator's workspaces' to read (Ragas 3.3). Absent is false.
     */
    canReadEvaluations?: boolean;
}

/** The assessor pack — the default tab, and the shape every caller before #3687 passes. */
export type PackTabProps = ReportsCommonProps & { tab?: 'pack'; pack: PackView; enforcing: boolean };
/** The harness matrix (#3687), read server-side by `getHarnessMatrix` and `getHarnessScannerKeysView`. */
export type HarnessTabProps = ReportsCommonProps & {
    tab: 'harness';
    harness: HarnessMatrixView;
    /** `null` for a reader without `admin.agent_registry` (#3710): no key card. */
    scannerKeys: HarnessScannerKeysView | null;
    /**
     * `canRunRegistrationIntake` — the intake usecase's own rule (#3712). Absent
     * is false: the Register action is hidden unless the server said yes.
     */
    canRegisterShadow?: boolean;
    /** Per-estate schedule health (#3678), read server-side by `getHarnessEstateHealth`. */
    estateHealth: HarnessEstateHealthView;
};

/** The third-party application inventory, read server-side by `getThirdPartyAppInventory`. */
export type IntegrationsTabProps = ReportsCommonProps & { tab: 'integrations'; integrations: ThirdPartyAppInventoryView };

/** The agent-surface rules findings, read server-side by `getAgentRuleInventory`. */
export type AgentSurfaceTabProps = ReportsCommonProps & { tab: 'agent-surface'; agentSurface: AgentRuleInventoryView };

/**
 * The probe runs (active flavour, step 8b), read server-side by
 * `getProbeRunInventory`; the two key cards are `null` for a reader who may not
 * manage that register, and `detail` is the run named by `?run=`.
 */
export type ProbesTabProps = ReportsCommonProps & {
    tab: 'probes';
    probes: ProbeRunInventoryView;
    proberKeys: ProberKeysView | null;
    approverKeys: ApproverKeysView | null;
    detail: ProbeRunDetailView | null;
};

/** The behaviour-fingerprint anomalies (Morpheus 1.3), read by `listAgentBehaviourAnomalies` under the register key. */
export type BehaviourTabProps = ReportsCommonProps & { tab: 'behaviour'; behaviour: BehaviourReportView };

/** The committed Ragas records' figures (Ragas 3.3), read by `getRagEvaluationHistory` for an operator's workspace. */
export type EvaluationsTabProps = ReportsCommonProps & { tab: 'evaluations'; evaluations: RagHistoryView };

export function ReportsClient(
    props:
        | PackTabProps
        | HarnessTabProps
        | IntegrationsTabProps
        | AgentSurfaceTabProps
        | ProbesTabProps
        | BehaviourTabProps
        | EvaluationsTabProps,
) {
    const {
        tenantSlug,
        canReviewProposals,
        canCompose,
        canInvestigate,
        canExport,
        canSetOrphanPass = false,
        canReadMemories,
        canReadEvaluations = false,
    } = props;
    const t = useTranslations('agents');
    const tenantHref = useTenantHref();
    const tab =
        props.tab === 'harness' ||
        props.tab === 'integrations' ||
        props.tab === 'agent-surface' ||
        props.tab === 'probes' ||
        props.tab === 'behaviour' ||
        props.tab === 'evaluations'
            ? props.tab
            : 'pack';

    return (
        <DashboardLayout
            data-testid="agent-reports"
            // `header` is the PageHeader's PROPS, not an element — the shell
            // renders it, so passing JSX here type-errors rather than
            // double-wrapping silently.
            header={{
                back: { smart: true },
                breadcrumbs: [
                    { label: t('crumbDashboard'), href: tenantHref('/dashboard') },
                    { label: t('register.breadcrumb'), href: tenantHref('/agents') },
                    { label: t('reports.crumb') },
                ],
                title: t('reports.title'),
                description: t('reports.description'),
                actions: (
                    <div className="flex items-center gap-compact">
                        {canExport && <ExportPackButton />}
                        <AgentsViewsMenu
                            tenantSlug={tenantSlug}
                            current="reports"
                            canReviewProposals={canReviewProposals}
                            canCompose={canCompose}
                            canInvestigate={canInvestigate}
                            canSetOrphanPass={canSetOrphanPass}
                            canReadMemories={canReadMemories}
                            // This page's own gate, so true by construction.
                            canReadReports
                        />
                    </div>
                ),
            }}
        >
            {/* Fixed artefacts behind one gate. Link mode: the SERVER
                chooses which one to read, so a tab is a navigation and neither
                tab's data is fetched for the other. */}
            <div data-testid="reports-tabs">
                <ToggleGroup
                    ariaLabel={t('reports.tabsAria')}
                    size="sm"
                    selected={tab}
                    options={[
                        {
                            value: 'pack',
                            label: t('reports.tabPack'),
                            href: tenantHref('/agents/reports'),
                            id: 'reports-tab-pack',
                        },
                        {
                            value: 'harness',
                            label: t('reports.tabHarness'),
                            href: tenantHref('/agents/reports?tab=harness'),
                            id: 'reports-tab-harness',
                        },
                        {
                            value: 'integrations',
                            label: t('reports.tabIntegrations'),
                            href: tenantHref('/agents/reports?tab=integrations'),
                            id: 'reports-tab-integrations',
                        },
                        {
                            value: 'agent-surface',
                            label: t('reports.tabAgentSurface'),
                            href: tenantHref('/agents/reports?tab=agent-surface'),
                            id: 'reports-tab-agent-surface',
                        },
                        {
                            value: 'probes',
                            label: t('reports.tabProbes'),
                            href: tenantHref('/agents/reports?tab=probes'),
                            id: 'reports-tab-probes',
                        },
                        // The register key's view (the fingerprint route's
                        // key): not offered to a view-key reader, whom the
                        // page would answer with the pack.
                        ...(canInvestigate
                            ? [
                                  {
                                      value: 'behaviour',
                                      label: t('reports.tabBehaviour'),
                                      href: tenantHref('/agents/reports?tab=behaviour'),
                                      id: 'reports-tab-behaviour',
                                  },
                              ]
                            : []),
                        // The operator's workspaces only (Ragas 3.3): anybody
                        // else would be answered with the pack.
                        ...(canReadEvaluations
                            ? [
                                  {
                                      value: 'evaluations',
                                      label: t('reports.tabEvaluations'),
                                      href: tenantHref('/agents/reports?tab=evaluations'),
                                      id: 'reports-tab-evaluations',
                                  },
                              ]
                            : []),
                    ]}
                />
            </div>
            {props.tab === 'behaviour' ? (
                <BehaviourTab view={props.behaviour} />
            ) : props.tab === 'evaluations' ? (
                <EvaluationsTab view={props.evaluations} />
            ) : props.tab === 'integrations' ? (
                <IntegrationsTab view={props.integrations} />
            ) : props.tab === 'agent-surface' ? (
                <AgentSurfaceTab view={props.agentSurface} />
            ) : props.tab === 'probes' ? (
                <ProbesTab
                    view={props.probes}
                    proberKeys={props.proberKeys}
                    approverKeys={props.approverKeys}
                    detail={props.detail}
                />
            ) : props.tab === 'harness' ? (
                <HarnessTab
                    view={props.harness}
                    scannerKeys={props.scannerKeys}
                    estateHealth={props.estateHealth}
                    canRegisterShadow={props.canRegisterShadow === true}
                />
            ) : (
                <PackReports
                    tenantSlug={tenantSlug}
                    pack={props.pack}
                    enforcing={props.enforcing}
                    // `/agents/review-quality` refuses anybody without
                    // `admin.agent_registry` — the key `canInvestigate` is — so
                    // the link is offered on that key, as the Views menu's
                    // entry for the same page already is (#4474).
                    canOpenReviewQuality={canInvestigate}
                />
            )}
        </DashboardLayout>
    );
}

/** The seven reports of the assessor pack, unchanged by the tab that now sits above them. */
function PackReports({
    tenantSlug,
    pack,
    enforcing,
    canOpenReviewQuality,
}: {
    tenantSlug: string;
    pack: PackView;
    enforcing: boolean;
    /** `admin.agent_registry`, the review-quality page's own gate. */
    canOpenReviewQuality: boolean;
}) {
    const t = useTranslations('agents');
    const tenantHref = useTenantHref();
    const agents = pack.inventory.body.agents;
    const spending = pack.spendingAuthority.body;

    return (
        <>
            {/* THE MOST IMPORTANT LINE OF THE PACK, and it is first in it.
                Every figure below describes a register that refuses nothing
                unless registration is enforced. An assessor reading the pack
                without that caveat would be misled about what it means, and no
                individual number carries the warning. */}
            {!enforcing && (
                <InlineNotice
                    variant="error"
                    title={t('reports.notEnforcingTitle')}
                    data-testid="reports-not-enforcing"
                >
                    {t('reports.notEnforcingBody')}
                </InlineNotice>
            )}

            {/* THE STAMP. An assessor screenshots this, so it must carry its own
                provenance without a surrounding conversation: which tenant, at
                what moment, over what population. */}
            <Card data-testid="reports-stamp">
                <dl className="grid grid-cols-1 gap-default sm:grid-cols-3 text-sm">
                    <div>
                        <dt className="text-xs uppercase tracking-wide text-content-subtle">
                            {t('reports.stampTenant')}
                        </dt>
                        <dd className="text-content-emphasis">{tenantSlug}</dd>
                    </div>
                    <div>
                        <dt className="text-xs uppercase tracking-wide text-content-subtle">
                            {t('reports.stampGenerated')}
                        </dt>
                        <dd className="text-content-emphasis">{formatDateTime(pack.generatedAt)}</dd>
                    </div>
                    <div>
                        <dt className="text-xs uppercase tracking-wide text-content-subtle">
                            {t('reports.stampPopulation')}
                        </dt>
                        <dd className="text-content-emphasis">
                            {t('reports.stampPopulationValue', { count: agents.length })}
                        </dd>
                    </div>
                </dl>
            </Card>

            <Card>
                <Heading level={2}>{t('reports.inventoryHeading')}</Heading>
                {agents.length === 0 ? (
                    // A TRUE AND USEFUL ANSWER, not an error. "No agents are
                    // registered" is exactly what an assessor asked, answered.
                    <EmptyState
                        title={t('reports.emptyTitle')}
                        description={t('reports.emptyDesc')}
                    />
                ) : (
                    <>
                        <Metrics envelope={pack.inventory} />
                        <Truncated envelope={pack.inventory} />
                        {pack.inventory.body.legacyPlaceholderPresent && (
                            // Reported OUT of every count and named rather than
                            // dropped: an assessor who sees it knows there are
                            // pre-register proposals nobody has attributed yet.
                            <InlineNotice variant="warning" icon={null} data-testid="reports-legacy-placeholder">
                                {t('reports.legacyPlaceholder')}
                            </InlineNotice>
                        )}
                    </>
                )}
            </Card>
            {/* ── REPORT 2 — ASI COVERAGE ─────────────────────────────── */}
            <Card>
                <Heading level={2}>{t('reports.asiHeading')}</Heading>

                {/* TWO UNRELATED NUMBERS IN THIS PRODUCT SHARE THIS NAME, and an
                    auditor handed the wrong one is the failure this warning
                    exists to prevent. A CI ratchet measures the PRODUCT's own
                    code controls; this measures THIS TENANT's control library
                    against its registered agents. Labelled, not left to
                    context. */}
                <InlineNotice variant="info" icon={null} data-testid="reports-asi-which-number">
                    {t('reports.asiWhichNumber')}
                </InlineNotice>

                {!pack.asiCoverage.body.frameworkInstalled ? (
                    <InlineNotice variant="warning" data-testid="reports-asi-no-framework">
                        {t('reports.asiNoFramework')}
                    </InlineNotice>
                ) : (
                    <>
                        <Metrics envelope={pack.asiCoverage} />
                        <Truncated
                            envelope={pack.asiCoverage}
                            cut={pack.asiCoverage.body.agentsTruncated}
                        />
                        {/* The other bound the envelope folds in: the mapping
                            edges behind the inherited routes. Its own sentence,
                            because "the most recent rows" is not what it cut. */}
                        <TruncationBanner
                            truncated={pack.asiCoverage.body.mappingEdgesTruncated === true}
                            cap={MAPPING_EDGE_CAP}
                            lead="limit"
                            hint={t('reports.asiInheritedTruncated')}
                        />
                        <ul className="space-y-compact" data-testid="reports-asi-agents">
                            {pack.asiCoverage.body.agents.map((a) => (
                                <li key={a.agentId} data-testid={`asi-agent-${a.agentId}`}>
                                    <span className="text-content-emphasis">{a.name}</span>
                                    {/* THE UNCOVERED LIST, EXPLICITLY. A
                                        percentage hides WHICH risk is open, and
                                        which risk is open is the only thing
                                        being asked. */}
                                    <p className="text-sm">
                                        {a.uncovered.length === 0 ? (
                                            <span className="text-content-success">
                                                {t('reports.asiAllCovered')}
                                            </span>
                                        ) : (
                                            <span className="text-content-error" data-testid={`asi-uncovered-${a.agentId}`}>
                                                {t('reports.asiUncovered', {
                                                    codes: a.uncovered.join(', '),
                                                })}
                                            </span>
                                        )}
                                    </p>
                                    {a.reviewNeeded.length > 0 && (
                                        // A third state, kept distinct from both:
                                        // claimed but unverified is not covered
                                        // and is not open.
                                        <p
                                            className="text-sm text-content-warning"
                                            data-testid={`asi-review-needed-${a.agentId}`}
                                        >
                                            {t('reports.asiReviewNeeded', {
                                                codes: a.reviewNeeded.join(', '),
                                            })}
                                        </p>
                                    )}
                                </li>
                            ))}
                        </ul>
                    </>
                )}
            </Card>

            {/* ── REPORT 3 — APPROVAL QUALITY ─────────────────────────── */}
            <Card>
                <Heading level={2}>{t('reports.approvalsHeading')}</Heading>
                {/* "the one most likely to be uncomfortable — render it plainly
                    rather than softening it." So the figures are first and
                    unqualified, and the link to the detail follows them. */}
                <Metrics envelope={pack.approvals} />
                <Truncated envelope={pack.approvals} />
                {pack.approvals.body.unobservable.length > 0 && (
                    // WHAT THIS REPORT CANNOT ANSWER, stated. A pack that
                    // rendered only its positive figures would read as complete.
                    <InlineNotice variant="warning" icon={null} data-testid="reports-approvals-unobservable">
                        {t('reports.approvalsUnobservable', {
                            items: pack.approvals.body.unobservable
                                .map((code) => (code === 'DIFF_EXPANSION' ? t('reports.unobservableQuestion.DIFF_EXPANSION') : code))
                                .join(', '),
                        })}
                    </InlineNotice>
                )}
                {canOpenReviewQuality && (
                    <Link
                        className="text-sm underline"
                        href={tenantHref('/agents/review-quality')}
                        data-testid="reports-approvals-detail-link"
                    >
                        {t('reports.approvalsDetailLink')}
                    </Link>
                )}
            </Card>

            {/* ── REPORT 4 — INCIDENTS AND THE STOP CONTROL ───────────── */}
            <Card>
                <Heading level={2}>{t('reports.incidentsHeading')}</Heading>
                <Metrics envelope={pack.incidents} />
                <Truncated envelope={pack.incidents} />
                <ul className="space-y-tight text-sm" data-testid="reports-kills">
                    {pack.incidents.body.kills.map((k) => (
                        <li key={k.id} data-testid={`kill-${k.id}`}>
                            <span className="text-content-emphasis">
                                {k.scope === 'TENANT'
                                    ? t('reports.killScopeTenant')
                                    : (k.agentName ?? k.scope)}
                            </span>
                            {' — '}
                            {/* ACTOR AND REASON, which is exactly what gets
                                asked and what the pack could not answer before
                                2/4 rendered the history. */}
                            {t('reports.killLine', {
                                at: formatDateTime(k.engagedAt),
                                reason: k.reason,
                            })}
                            {k.stillInForce && (
                                <span className="ml-1 text-content-error">
                                    {t('reports.killStillInForce')}
                                </span>
                            )}
                        </li>
                    ))}
                </ul>
            </Card>

            {/* ── REPORT 5 — THIRD-PARTY ASSURANCE ────────────────────── */}
            <Card>
                <Heading level={2}>{t('reports.thirdPartyHeading')}</Heading>
                <Metrics envelope={pack.thirdParty} />
                <Truncated envelope={pack.thirdParty} />
                <ul className="space-y-tight text-sm" data-testid="reports-third-party">
                    {pack.thirdParty.body.agents.map((a) => (
                        <li key={a.agentId} data-testid={`third-party-${a.agentId}`}>
                            <span className="text-content-emphasis">{a.name}</span>
                            {' — '}
                            {a.vendorUnresolved || !a.vendorId ? (
                                // A third-party agent whose supplier cannot be
                                // resolved is the worst row here: somebody
                                // else's code with no assurance attached to it.
                                <span className="text-content-error">
                                    {t('reports.thirdPartyNoVendor')}
                                </span>
                            ) : (
                                <>
                                    <Link className="underline" href={tenantHref(`/vendors/${a.vendorId}`)}>
                                        {a.vendorName ?? a.vendorId}
                                    </Link>
                                    {' — '}
                                    {a.latestCompletedAssessment ? (
                                        <span>
                                            {t('reports.thirdPartyAssessed', {
                                                at: formatDateTime(a.latestCompletedAssessment.decidedAt),
                                            })}
                                        </span>
                                    ) : (
                                        <span className="text-content-warning">
                                            {t('reports.thirdPartyUnassessed')}
                                        </span>
                                    )}
                                </>
                            )}
                        </li>
                    ))}
                </ul>
            </Card>

            {/* ── REPORT 6 — INTERNAL AUDIT'S RE-PERFORMANCE OF THE AUDITOR ── */}
            <Card>
                <Heading level={2}>{t('reports.workpaperReviewHeading')}</Heading>
                {/* The rates count concluded reviews only; the notice says what is
                    left out, beside the figures rather than only in a tooltip,
                    because "agreement" is the number most likely to be quoted
                    without its denominator. */}
                <InlineNotice variant="info" icon={null} data-testid="reports-workpaper-review-scope">
                    {t('reports.workpaperReviewScope', {
                        percent: pack.workpaperReview.body.samplePercent,
                    })}
                </InlineNotice>
                <Metrics envelope={pack.workpaperReview} />
                <Truncated envelope={pack.workpaperReview} />
            </Card>

            {/* ── REPORT 7 — AGENTS WITH SPENDING AUTHORITY ───────────── */}
            {/* The notice comes before the figures: the register holds only what
                somebody declared, so a zero reads as "no agent can pay" unless
                the reader is told, first, whether anything looked. */}
            <Card>
                <Heading level={2}>{t('reports.spendingHeading')}</Heading>
                <InlineNotice
                    variant={spending.discovery.state === 'COMPLETE' ? 'info' : 'warning'}
                    icon={null}
                    data-testid="reports-spending-discovery"
                >
                    {t(`reports.spendingDiscovery.${spending.discovery.state}`, {
                        days: pack.spendingAuthority.window?.days ?? 0,
                    })}
                </InlineNotice>
                <Metrics envelope={pack.spendingAuthority} />
                <Truncated envelope={pack.spendingAuthority} />
                <SpendingAuthorityRows envelopes={spending.envelopes} findings={spending.findings} />
            </Card>
        </>
    );
}
