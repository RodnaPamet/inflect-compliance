'use client';

import { useCallback, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { EntityDetailLayout } from '@/components/layout/EntityDetailLayout';
import { OverflowAction, PrimaryAction } from '@/components/layout/PageActions';
import { MetaStrip, type MetaItem } from '@/components/ui/meta-strip';
import { StatusBadge, type StatusBadgeVariant } from '@/components/ui/status-badge';
import { Agent365IdentityCard } from './tabs/Agent365IdentityCard';
import { ServicePrincipalLinkCard } from './tabs/ServicePrincipalLinkCard';
import { OwnershipTransferCard } from './tabs/OwnershipTransferCard';
import { SpendingAuthorityCard } from './tabs/SpendingAuthorityCard';
import { OverviewTab } from './tabs/OverviewTab';
import { RiskAssessmentTab } from './tabs/RiskAssessmentTab';
import { PolicyCardTab } from './tabs/PolicyCardTab';
import { ToolsTab } from './tabs/ToolsTab';
import { CoverageTab } from './tabs/CoverageTab';
import { SkillsTab } from './tabs/SkillsTab';
import { BehaviourTab } from './tabs/BehaviourTab';
import { RunsTab } from './tabs/RunsTab';
import { CircuitBreakerTab } from './tabs/CircuitBreakerTab';
import { BehaviourFingerprintCard } from './tabs/BehaviourFingerprintCard';
import { AgentKillSwitchAction, AgentKillSwitchBanner } from './AgentKillSwitchAction';
import { AgentAmendModal } from './AgentAmendModal';
import { ConnectAgentSheet } from './ConnectAgentSheet';
import { InteractiveAgentAction } from './InteractiveAgentAction';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Button, buttonVariants } from '@/components/ui/button';
import { InlineNotice } from '@/components/ui/inline-notice';
import {
    AGENT_DETAIL_GROUPS,
    AGENT_DETAIL_GROUP_KEYS,
    agentDetailGroupOf,
    resolveAgentDetailTab,
    type AgentDetailGroupKey,
    type AgentDetailTabKey,
} from './agent-detail-tabs';
import { AgentSectionStrip } from './AgentSectionStrip';

export interface AgentSummary {
    id: string;
    name: string;
    status: string;
    autonomyLevel: number;
    dataAccessScope: string;
    reversibility: string;
    provenance: string;
    riskTier: string | null;
    aiActRiskTier: string | null;
    /**
     * The amendable fields the header strip does not render (#2447). Present so
     * the amend form opens on the agent's REAL values: a form that starts blank
     * silently proposes clearing every field it does not show.
     */
    description: string | null;
    modelRef: string | null;
    ownerUserId: string;
    vendorId: string | null;
    /** Whether the tenant enforces registration — the stop comparison needs it. */
    registrationEnforced: boolean;
    /** Is this the agent that answers questions on Ask (#4629)? */
    isInteractiveAgent?: boolean;
}

/** A member who may own an agent — ACTIVE-only, as the usecase requires. */
export interface OwnerChoice {
    id: string;
    label: string;
}

/** A supplier this agent may be attributed to. */
export interface VendorChoice {
    id: string;
    name: string;
}

/**
 * Resolved on the server, because the shell decides which tabs are reachable
 * before any tab mounts. `canManageRegistry` and `canCloseBreaker` are asked of
 * every gate their writes pass (`agentRegisterAffordances`).
 */
export interface AgentDetailPermissions {
    /**
     * `admin.agent_registry` — the key the risk, skills, coverage and breaker
     * tabs and the tool-manifest pins READ under (#3710). The page itself needs
     * only the inventory read, so a reader holding the view key alone opens the
     * page and finds those tabs disabled.
     */
    canReadRegistry: boolean;
    /**
     * Status moves, amendment and the risk assessment's writes: the edge,
     * `admin.agent_registry` and `assertAgentGovernanceWrite`, asked by
     * `agentRegisterAffordances` (#4471).
     */
    canManageRegistry: boolean;
    /** `admin.agent_policy_card` — gates the policy-card GET, not only its writes. */
    canEditPolicyCard: boolean;
    /** `admin.agent_tool_exposure` — gates the tools GET, not only its writes. */
    canGrantTools: boolean;
    /** The workspace's Owner, who alone may let the agent use a tool without an approval. */
    canWaiveApproval?: boolean;
    /** `admin.agent_kill_switch` — engage and lift, independently grantable. */
    canKill: boolean;
    /**
     * Closing a breaker: the edge, `admin.agent_registry` and
     * `assertAgentGovernanceAdmin`, asked by `agentRegisterAffordances`.
     */
    canCloseBreaker: boolean;
    /** Setting the agent's own monthly token budget: the gates closing a breaker passes. Absent reads as no. */
    canSetBudget?: boolean;
    /**
     * `admin.agent_kill_switch` behind the edge — the kill-switch list route
     * the breaker tab's history reads. Optional; absent reads as
     * `canCloseBreaker`, the gate it used to borrow.
     */
    canReadKillHistory?: boolean;
    /**
     * `admin.agent_skill_review` (#3680) — authoring and review of the
     * WORKSPACE's own skills on the Skills tab. The repository corpus is
     * read-only regardless. Optional so a caller that predates it renders the
     * tab read-only.
     */
    canReviewSkills?: boolean;
    /** `admin.agent_skill_author` (#3778) — authoring the workspace's own skills. */
    canAuthorSkills?: boolean;
    /**
     * `admin.agent_ownership` AND the role-tier read — the routes' key and
     * the floor `assertCanTransferAgentOwnership` asserts (#3807). Optional so
     * a caller that predates it renders no transfer card.
     */
    canTransferOwnership?: boolean;
    /**
     * `admin.view` OR `admin.agent_registry_view` (`mayReadAgentActivity`) —
     * the gate `GET /agent-runs` takes, which the Runs tab reads. Narrower than
     * the page's own inventory read for exactly one principal: a custom role
     * holding the register key with neither of these. That reader finds the tab
     * disabled rather than opened and refused. Optional, and only `false`
     * disables it, so a caller that predates it renders the tab as before.
     */
    canReadRuns?: boolean;
    /**
     * `admin.manage` AND the role-tier admin check `createApiKey` asserts — the
     * api-keys page's own gate, which the connect wizard's mint goes through
     * (#4155). Optional so a caller that predates it offers no wizard.
     */
    canMintKeys?: boolean;
}

// `skills` is the SEVENTH key and `runs` the EIGHTH. The integration plan said
// eight before either existed, because it counted the tool-manifest pins as
// their own tab; they render inside Tools (#3470, finding F11). So the count
// matching is a coincidence and this comment is here to stop the next reader
// concluding the plan's list was satisfied.
//
// `runs` is LAST-BUT-ONE deliberately: it sits after the tabs that describe
// what the agent MAY do and before the breaker, because it is the record of
// what it DID — the order a reviewer reads the page in (#3472).
//
// `behaviour` (Step 1b, #4144) sits after `skills`: what the agent should DO,
// written in terms of the tools and skills the two tabs before it govern. It is
// in the list only while AGENT_PROFILES is on (`profilesEnabled`).
//
// The list lives in `agent-detail-tabs.ts`, which the loading skeleton reads
// too (#5313).
//
// Since #5898 these nine are SECTIONS, grouped into four tabs (Overview,
// Assessment, Authority, Activity — `AGENT_DETAIL_GROUPS`); the order above
// is kept inside each group. A section key is still the page's address for
// it: `?tab=runs` opens Activity on Runs.
type TabKey = AgentDetailTabKey;

/** A section as the page offers it: present, named, and open or not. */
interface SectionDef {
    key: TabKey;
    label: string;
    disabled?: boolean;
}

/**
 * The stored codes the header shows, each with its label (#4937). An unknown
 * value is shown as stored rather than dropped.
 */
const AGENT_STATUSES = ['DRAFT', 'ACTIVE', 'SUSPENDED', 'RETIRED'] as const;
const ACCESS_SCOPES = ['NONE', 'READ_METADATA', 'READ_TENANT_DATA', 'WRITE_TENANT_DATA', 'EXTERNAL_EGRESS'] as const;
const REVERSIBILITIES = ['REVERSIBLE', 'COMPENSABLE', 'TERMINAL'] as const;
const PROVENANCES = ['FIRST_PARTY', 'THIRD_PARTY'] as const;
const AGENT_RISK_TIERS = ['LOW', 'MODERATE', 'HIGH', 'CRITICAL'] as const;
const AI_ACT_TIERS = ['PROHIBITED', 'HIGH', 'LIMITED', 'MINIMAL'] as const;

function labelled<T extends string>(
    known: readonly T[],
    value: string,
    label: (v: T) => string,
): string {
    return (known as readonly string[]).includes(value) ? label(value as T) : value;
}

/** SUSPENDED and RETIRED are the states an operator is looking FOR. */
function statusVariant(status: string): StatusBadgeVariant {
    if (status === 'ACTIVE') return 'success';
    if (status === 'SUSPENDED') return 'error';
    if (status === 'RETIRED') return 'neutral';
    return 'warning';
}

export function AgentDetailClient({
    tenantSlug,
    agent,
    perms,
    owners,
    vendors,
    viewerUserId,
    profilesEnabled = false,
    canvasHref = null,
    initialTab,
}: {
    tenantSlug: string;
    agent: AgentSummary;
    perms: AgentDetailPermissions;
    owners: OwnerChoice[];
    /**
     * The supplier picker's options, or `null` when the vendors could not be
     * read (or the agent's own supplier could not be named): the field is then
     * disabled rather than offering "None" over a value nobody can see (#5313).
     */
    vendors: VendorChoice[] | null;
    /** The signed-in person; the transfer card says which side of an open transfer they are on. */
    viewerUserId?: string;
    /**
     * `AGENT_PROFILES`, read on the server (Step 1b, #4144). With it off there
     * is no Behaviour tab at all, as the profile routes answer 404.
     */
    profilesEnabled?: boolean;
    /**
     * Where this agent opens on the process canvas, or null where the tenant
     * does not have the process-canvas module (Phase 2.3 of
     * `docs/ai-architecture/langflow.md`). A plain link into the processes
     * segment: this page imports nothing from the canvas, so the licensed
     * editor stays out of its bundle.
     */
    canvasHref?: string | null;
    /**
     * The `?tab=` the page was opened with: a section (`runs`) or a group
     * (`activity`). Resolved against what this reader may open (#5898).
     */
    initialTab?: string;
}) {
    const t = useTranslations('admin');
    const tCanvas = useTranslations('agentCanvas');
    // The register's copy lives in the top-level `agents` namespace now that
    // the subtree is no longer under `/admin` (#2426); `admin.agentDetail.*`
    // — this page's own ~90 keys — deliberately stayed put, so the page reads
    // both. See the note on the breadcrumb trail below.
    const tAgents = useTranslations('agents');
    const tRisks = useTranslations('risks');

    // Every section the page shows, and whether this reader may open it. The
    // grouping below reads this list; it decides nothing about access.
    // Overview is a section and the group that holds it, under one name.
    const overviewLabel = t('agentDetail.tabOverview');
    const sections: SectionDef[] = [
        { key: 'overview', label: overviewLabel },
        // Disabled without the register key (#3710), like the policy
        // card without its own: the tab's GET is gated on that key, so a
        // view-key reader would open it and be refused on the read.
        { key: 'risk', label: t('agentDetail.tabRisk'), disabled: !perms.canReadRegistry },
        // Disabled, not hidden. The two narrow keys gate the GET as
        // well as the write, so a holder of the register key alone
        // opens either tab and is refused on the read. A greyed tab
        // says the surface exists and is not yours; a missing one says
        // the product does not have it.
        {
            key: 'policy',
            label: t('agentDetail.tabPolicy'),
            disabled: !perms.canEditPolicyCard,
        },
        // NOT disabled on `canGrantTools`, unlike the policy card.
        // This tab hosts TWO independently-gated resources: the
        // per-agent grants (admin.agent_tool_exposure) and the
        // tenant-wide manifest pins, which have no rule of their own
        // and fall to the admin.agent_registry catch-all the page has
        // already required. Disabling the tab on the narrower key hid
        // the supply-chain pins — the ASI04 tool-poisoning surface —
        // from an operator entitled to read them. The tab gates the
        // grants section internally instead. Disabled only when the
        // reader holds NEITHER key (#3710): a view-key reader can read
        // neither the pins nor the grants.
        {
            key: 'tools',
            label: t('agentDetail.tabTools'),
            disabled: !perms.canReadRegistry && !perms.canGrantTools,
        },
        { key: 'skills', label: t('agentDetail.tabSkills'), disabled: !perms.canReadRegistry },
        // The profile read and every act take the register key, so a
        // view-key reader finds the tab disabled, like Skills.
        ...(profilesEnabled
            ? [{ key: 'behaviour' as const, label: t('agentDetail.tabBehaviour'), disabled: !perms.canReadRegistry }]
            : []),
        { key: 'coverage', label: t('agentDetail.tabCoverage'), disabled: !perms.canReadRegistry },
        // The runs read is `/agent-runs`, which the view key reads
        // (#3710) — this agent's runs are part of what an auditor reads
        // about it. Disabled only for a reader the route refuses: one
        // holding the register key and neither `admin.view` nor the
        // view key (`canReadRuns`).
        { key: 'runs', label: t('agentDetail.tabRuns'), disabled: perms.canReadRuns === false },
        { key: 'breaker', label: t('agentDetail.tabBreaker'), disabled: !perms.canReadRegistry },
    ];
    const sectionByKey = new Map(sections.map((d) => [d.key, d]));
    const isOpen = (k: TabKey) => {
        const d = sectionByKey.get(k);
        return !!d && !d.disabled;
    };

    const [tab, setTabState] = useState<TabKey>(() => resolveAgentDetailTab(initialTab, isOpen));
    // The section last open in each group, so returning to a group returns to it.
    const lastInGroup = useRef<Partial<Record<AgentDetailGroupKey, TabKey>>>({});

    /**
     * Open a section, and write it to the address bar (`?tab=`) so the page can
     * be linked to and reloaded where it was. `replaceState`, not a navigation:
     * the server has nothing new to render.
     */
    const setTab = useCallback((next: TabKey) => {
        setTabState(next);
        lastInGroup.current[agentDetailGroupOf(next)] = next;
        if (typeof window === 'undefined') return;
        const url = new URL(window.location.href);
        if (next === 'overview') url.searchParams.delete('tab');
        else url.searchParams.set('tab', next);
        window.history.replaceState(null, '', url.toString());
    }, []);

    const activeGroup = agentDetailGroupOf(tab);
    const groupSections = (g: AgentDetailGroupKey): SectionDef[] =>
        (AGENT_DETAIL_GROUPS[g] as readonly TabKey[])
            .map((k) => sectionByKey.get(k))
            .filter((d): d is SectionDef => !!d);
    const GROUP_LABEL: Record<AgentDetailGroupKey, string> = {
        overview: overviewLabel,
        assessment: t('agentDetail.tabGroupAssessment'),
        authority: t('agentDetail.tabGroupAuthority'),
        activity: t('agentDetail.tabGroupActivity'),
    };
    // A group is a tab while it holds a section, and is closed only when every
    // section in it is closed to this reader.
    const groupTabs = AGENT_DETAIL_GROUP_KEYS.filter((g) => groupSections(g).length > 0).map((g) => ({
        key: g,
        label: GROUP_LABEL[g],
        disabled: groupSections(g).every((d) => d.disabled),
    }));
    const selectGroup = (g: AgentDetailGroupKey) => {
        const remembered = lastInGroup.current[g];
        const next =
            remembered && isOpen(remembered) ? remembered : groupSections(g).find((d) => !d.disabled)?.key;
        if (next) setTab(next);
    };
    const activeGroupSections = groupSections(activeGroup);
    const [refreshToken, setRefreshToken] = useState(0);
    const [amending, setAmending] = useState(false);
    const [connecting, setConnecting] = useState(false);

    // Handed to tabs so a mutation in one (suspending the agent, pulling the
    // breaker) can make the others re-read without the shell knowing what
    // any of them holds.
    const refresh = useCallback(() => setRefreshToken((n) => n + 1), []);
    // An amend changes what the SERVER rendered — the header, the meta strip
    // and the `agent` this modal is seeded from — so the tabs re-reading is
    // not enough; the route has to render again (#5152).
    const router = useRouter();
    const afterAmend = useCallback(() => {
        refresh();
        router.refresh();
    }, [refresh, router]);

    const meta: MetaItem[] = [
        {
            label: t('agentDetail.metaAutonomy'),
            value: t('agentDetail.autonomyLevel', { level: agent.autonomyLevel }),
        },
        {
            label: t('agentDetail.metaAccess'),
            value: labelled(ACCESS_SCOPES, agent.dataAccessScope, (v) =>
                tAgents(`register.filterEnums.accessScope.${v}`),
            ),
        },
        {
            label: t('agentDetail.metaReversibility'),
            value: labelled(REVERSIBILITIES, agent.reversibility, (v) => tAgents(`register.reversibility.${v}`)),
        },
        {
            label: t('agentDetail.metaProvenance'),
            value: labelled(PROVENANCES, agent.provenance, (v) => t(`agentDetail.overview.provenanceValue.${v}`)),
        },
        {
            label: t('agentDetail.metaTier'),
            // An unscored agent says so. A dash would read as "no risk".
            value: agent.riskTier
                ? labelled(AGENT_RISK_TIERS, agent.riskTier, (v) => tAgents(`register.filterEnums.riskTier.${v}`))
                : t('agentDetail.unscored'),
        },
        {
            label: t('agentDetail.metaAiAct'),
            // A provisional UNCLASSIFIED entry reads as no classification.
            value:
                agent.aiActRiskTier && agent.aiActRiskTier !== 'UNCLASSIFIED'
                    ? labelled(AI_ACT_TIERS, agent.aiActRiskTier, (v) =>
                          tRisks(`aiSystems.filterEnums.riskTier.${v}`),
                      )
                    : t('agentDetail.unclassified'),
        },
    ];

    const props = { tenantSlug, agentId: agent.id, refreshToken };

    return (
        <EntityDetailLayout<AgentDetailGroupKey>
            // `smart` rather than a static href: it resolves from the in-tab
            // referrer, so arriving from the proposals queue goes BACK there
            // instead of to the register nobody came from. A cold load or deep
            // link falls back to the canonical parent, which is registered as
            // `/agents` — the static link this replaced.
            back={{ smart: true }}
            // AGENTIC UI 1/4 (#2422): the register is a top-level sidebar
            // destination now, so the ADMIN rung is gone from this trail. It
            // was never a structural parent of an agent — it was where the
            // page happened to live.
            breadcrumbs={[
                { label: t('crumb.dashboard'), href: `/t/${tenantSlug}/dashboard` },
                { label: tAgents('register.breadcrumb'), href: `/t/${tenantSlug}/agents` },
                { label: agent.name },
            ]}
            title={
                <span className="flex items-center gap-default">
                    {agent.name}
                    <StatusBadge variant={statusVariant(agent.status)} data-testid="agent-status-badge">
                        {labelled(AGENT_STATUSES, agent.status, (v) => tAgents(`register.filterEnums.status.${v}`))}
                    </StatusBadge>
                    {/* Shown to every reader of the page: which agent answers
                        the workspace's questions is not a register secret. */}
                    {agent.isInteractiveAgent && (
                        <StatusBadge variant="info" data-testid="agent-interactive-badge">
                            {t('agentDetail.interactive.badge')}
                        </StatusBadge>
                    )}
                </span>
            }
            meta={<MetaStrip items={meta} />}
            actions={
                <>
                    {/* AMEND (#2447). Beside the kill switch because they are
                        the two things an operator reaches for about an agent
                        rather than about one of its tabs — and because autonomy
                        lives in here, which is the dial somebody turns DOWN in
                        the same minute they consider stopping it. */}
                    {/* On a phone (#5815) the row is Amend, then Stop agent,
                        then a "⋯" menu holding the three <OverflowAction>s —
                        the stop is never in the menu: it is the control an
                        operator must find in a hurry. Desktop is unchanged. */}
                    {perms.canManageRegistry && (
                        <PrimaryAction>
                            <Button
                                variant="secondary"
                                size="sm"
                                onClick={() => setAmending(true)}
                                data-testid="agent-amend-action"
                                text={t('agentDetail.amend.action')}
                            />
                        </PrimaryAction>
                    )}
                    {/* USE FOR ASK (#4629). Register authority, so behind the
                        same flag as Amend. A retired agent cannot answer, so it
                        is offered only the way out, never the way in. */}
                    {perms.canManageRegistry &&
                        (agent.status !== 'RETIRED' || agent.isInteractiveAgent) && (
                            <InteractiveAgentAction
                                tenantSlug={tenantSlug}
                                agentId={agent.id}
                                designated={agent.isInteractiveAgent === true}
                            />
                        )}
                    {/* CONNECT (#4155). Shown to every reader of the page: the
                        sheet explains why a person without the api-keys
                        permission cannot connect, rather than the product
                        appearing not to have the feature. */}
                    <OverflowAction
                        label={t('agentDetail.connect.action')}
                        onSelect={() => setConnecting(true)}
                        data-testid="agent-connect-menu-item"
                    >
                        <Button
                            variant="secondary"
                            size="sm"
                            onClick={() => setConnecting(true)}
                            data-testid="agent-connect-action"
                            text={t('agentDetail.connect.action')}
                        />
                    </OverflowAction>
                    {canvasHref !== null && (
                        <OverflowAction
                            label={tCanvas('openOnCanvas')}
                            href={canvasHref}
                            data-testid="agent-open-on-canvas-menu-item"
                        >
                            <Link
                                href={canvasHref}
                                id="agent-open-on-canvas"
                                className={buttonVariants({ variant: 'secondary', size: 'sm' })}
                            >
                                {tCanvas('openOnCanvas')}
                            </Link>
                        </OverflowAction>
                    )}
                    <AgentKillSwitchAction
                        agentId={agent.id}
                        canKill={perms.canKill}
                        refreshToken={refreshToken}
                        tenantSlug={tenantSlug}
                        registrationEnforced={agent.registrationEnforced}
                    />
                </>
            }
            tabs={groupTabs}
            activeTab={activeGroup}
            onTabChange={selectGroup}
        >
            {/* Outside the tab switch: a kill in force stops this agent on
                every surface, so it is not the property of whichever tab
                happens to be open. The layout has no slot above the panel, so
                this is the highest place it can go. */}
            <AgentKillSwitchBanner
                agentId={agent.id}
                canKill={perms.canKill}
                refreshToken={refreshToken}
            />
            {/* A reader who holds the inventory view alone finds most tabs
                greyed; say why, once, rather than leave them guessing (#4937). */}
            {!perms.canReadRegistry && (
                <InlineNotice variant="info" data-testid="agent-tabs-view-only-notice">
                    {t('agentDetail.viewOnlyTabs')}
                </InlineNotice>
            )}
            <AgentSectionStrip
                label={GROUP_LABEL[activeGroup]}
                sections={activeGroupSections}
                active={tab}
                onSelect={setTab}
            >
            {tab === 'overview' && (
                <>
                    <OverviewTab
                        {...props}
                        onChanged={refresh}
                        canManageRegistry={perms.canManageRegistry}
                        canSetBudget={perms.canSetBudget}
                    />
                    {/* The register key, which the link route takes for its
                        read and its confirm alike (#3807). */}
                    {perms.canReadRegistry && <ServicePrincipalLinkCard {...props} />}
                    {perms.canReadRegistry && (
                        <Agent365IdentityCard {...props} canManageRegistry={perms.canManageRegistry} />
                    )}
                    {/* The register key, which the spending-authority routes take
                        for every act and the read (Agent Pay Phase 1, #5333).
                        Writes are offered by the server's own answer for this
                        viewer, ANDed with the page's edge-aware register gate. */}
                    {perms.canReadRegistry && (
                        <SpendingAuthorityCard
                            {...props}
                            onChanged={refresh}
                            canManageRegistry={perms.canManageRegistry}
                            people={owners}
                        />
                    )}
                    {/* The breaker's read key, which the fingerprint route
                        takes for its read and its acceptance (Morpheus 1.3). */}
                    {perms.canReadRegistry && (
                        <BehaviourFingerprintCard {...props} onChanged={refresh} />
                    )}
                    {perms.canTransferOwnership && viewerUserId && (
                        <OwnershipTransferCard
                            {...props}
                            onChanged={refresh}
                            viewerUserId={viewerUserId}
                            owners={owners}
                            retired={agent.status === 'RETIRED'}
                        />
                    )}
                </>
            )}
            {tab === 'risk' && (
                <RiskAssessmentTab
                    {...props}
                    onChanged={refresh}
                    canManageRegistry={perms.canManageRegistry}
                />
            )}
            {tab === 'policy' && (
                <PolicyCardTab
                    {...props}
                    onChanged={refresh}
                    canEditPolicyCard={perms.canEditPolicyCard}
                />
            )}
            {tab === 'tools' && (
                <ToolsTab
                    {...props}
                    onChanged={refresh}
                    canGrantTools={perms.canGrantTools}
                    canReadRegistry={perms.canReadRegistry}
                    canWaiveApproval={perms.canWaiveApproval === true}
                />
            )}
            {tab === 'skills' && <SkillsTab
                    {...props}
                    canReviewSkills={perms.canReviewSkills === true}
                    canAuthorSkills={perms.canAuthorSkills === true}
                />}
            {tab === 'behaviour' && profilesEnabled && (
                <BehaviourTab
                    {...props}
                    retired={agent.status === 'RETIRED'}
                    // The same link the header carries, or null without the
                    // process-canvas module: the tab asks for a version on it
                    // (Phase 2.3) and imports nothing from the canvas.
                    canvasHref={canvasHref}
                    // A started Test run is shown where the agent's runs are,
                    // re-read so it is listed (Step 2c).
                    onOpenRuns={() => {
                        refresh();
                        setTab('runs');
                    }}
                    onOpenTools={() => setTab('tools')}
                />
            )}
            {tab === 'coverage' && <CoverageTab {...props} />}
            {/* Read-only, and no `onChanged`: resuming or aborting a run
                happens on the run itself, where the steps are. */}
            {tab === 'runs' && <RunsTab {...props} canvasHref={canvasHref} />}
            {tab === 'breaker' && (
                <CircuitBreakerTab
                    {...props}
                    onChanged={refresh}
                    canCloseBreaker={perms.canCloseBreaker}
                    canReadKillHistory={perms.canReadKillHistory ?? perms.canCloseBreaker}
                />
            )}
            </AgentSectionStrip>
            {connecting && (
                <ConnectAgentSheet
                    agent={agent}
                    canMintKeys={perms.canMintKeys === true}
                    canReadGrants={perms.canGrantTools}
                    // Unmounting is what discards the key: it lives in the
                    // sheet's own state and nowhere else.
                    onClose={() => setConnecting(false)}
                />
            )}
            {amending && (
                <AgentAmendModal
                    agent={agent}
                    owners={owners}
                    vendors={vendors}
                    onClose={() => setAmending(false)}
                    // The whole shell re-reads rather than this header alone:
                    // an amend can change autonomy and provenance, which the
                    // risk and coverage tabs both derive from.
                    onAmended={afterAmend}
                />
            )}
        </EntityDetailLayout>
    );
}
