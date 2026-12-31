'use client';

/**
 * AI features: the four AI switches, and which engine runs agents.
 *
 * ═══ THE PAGE IS admin.view; ITS SECTIONS CARRY THEIR OWN KEYS ═══
 *
 * The admin layout gates this subtree on `admin.view`.
 *
 * - The AI switches sit behind `admin.tenant_lifecycle`, because that is what
 *   their endpoint takes. An admin who is not an owner would otherwise reach a
 *   rendered page and be told the settings "couldn't load", which is a
 *   permission refusal wearing the costume of a broken backend. That admin
 *   sees a sentence saying an owner decides, not a control that would 403.
 * - "Where AI runs" sits behind `admin.manage`, the key of the
 *   security-settings endpoint it reads and writes. Somebody without it is
 *   told an administrator decides, not shown a section that would 403.
 * - "Business data and external AI" sits with it, on the same key: its
 *   endpoint accepts a consequence of where AI runs.
 * - "Managed Agents engine" (#5964) renders for every admin, above "Agent
 *   engines": its GET is `admin.view` and its PUT `admin.tenant_lifecycle`,
 *   so it shows an owner the toggle and anyone else the state.
 * - "Agent code execution" (Step 4 of `docs/agent-code-execution-design.md`)
 *   renders for every admin below it, on the same two keys.
 * - The "Agent engines" section renders for every admin (owner decision
 *   2026-10-25, #4139). It reads `GET /admin/agent-driver`, which is
 *   `admin.view`, and it decides for itself whether to offer the control.
 * - "Agents by module" (Inflect Business P12.3c) renders for every admin:
 *   its GET is `admin.view`, and it renders nothing where no module is held.
 * - "Agent builder" (Inflect Business P11.3c2b) sits behind
 *   `admin.agent_registry`, the key of every builder route, and renders
 *   nothing where the builder page would not open.
 * - "Agents hosted by Inflect" (Step 6b) sits behind `admin.tenant_lifecycle`,
 *   the key of its endpoint, and renders nothing while the deployment does
 *   not offer hosting.
 */
import { useTranslations } from 'next-intl';

import { RequirePermission } from '@/components/require-permission';
import { PageBreadcrumbs } from '@/components/layout/PageBreadcrumbs';
import { BackAffordance } from '@/components/nav/BackAffordance';
import { Heading } from '@/components/ui/typography';
import { InlineNotice } from '@/components/ui/inline-notice';
import { useTenantHref } from '@/lib/tenant-context-provider';
import { useOffersPage } from '@/lib/modules/use-offered-pages';

import { AiFeaturesClient } from './AiFeaturesClient';
import { AiResidencySection } from './AiResidencySection';
import { AgentBuilderSection } from './AgentBuilderSection';
import { AgentEnginesSection } from './AgentEnginesSection';
import { AgentOversightSection } from './AgentOversightSection';
import { AssistantSettingsSection } from './AssistantSettingsSection';
import { Agent365TelemetrySection } from './Agent365TelemetrySection';
import { HostedAgentsSection } from './HostedAgentsSection';
import { ManagedAgentsSwitchSection } from './ManagedAgentsSwitchSection';
import { CodeExecutionSwitchSection } from './CodeExecutionSwitchSection';
import { ExternalAiDataSection } from './ExternalAiDataSection';
import { ModuleAgentUsageSection } from './ModuleAgentUsageSection';

export default function AiFeaturesPage() {
    const t = useTranslations('admin');
    const tenantHref = useTenantHref();
    const offersPage = useOffersPage();
    return (
        <div className="space-y-section" data-testid="admin-ai-features-page">
            <BackAffordance />
            <PageBreadcrumbs
                items={[
                    { label: t('crumb.dashboard'), href: tenantHref('/dashboard') },
                    { label: t('crumb.admin'), href: tenantHref('/admin') },
                    { label: t('aiFeatures.breadcrumb') },
                ]}
            />

            <Heading level={1}>{t('aiFeatures.heading')}</Heading>
            <p className="max-w-3xl text-sm text-content-muted">{t('aiFeatures.intro')}</p>

            <RequirePermission
                resource="admin"
                action="tenant_lifecycle"
                fallback={
                    // The existing sentence. For this key an administrator is
                    // exactly who cannot help: it is owner-only.
                    <InlineNotice variant="info">
                        <span data-testid="ai-features-owner-only">{t('aiFeatures.forbidden')}</span>
                    </InlineNotice>
                }
            >
                <AiFeaturesClient />
            </RequirePermission>

            {/* No second sentence for an administrator: the notice above already
                says that these switches are an owner's. */}
            <RequirePermission resource="admin" action="tenant_lifecycle">
                <AssistantSettingsSection />
            </RequirePermission>

            <RequirePermission
                resource="admin"
                action="manage"
                fallback={
                    <InlineNotice variant="info">
                        <span data-testid="ai-residency-admin-only">{t('aiResidency.forbidden')}</span>
                    </InlineNotice>
                }
            >
                <div className="space-y-section">
                    <AiResidencySection />
                    <ExternalAiDataSection />
                </div>
            </RequirePermission>

            <ManagedAgentsSwitchSection />

            <CodeExecutionSwitchSection />

            <AgentEnginesSection />

            {/*
                Agents' use of each module (Inflect Business P12.3c; U25): every
                admin reads it, as they read the engine gate above. No fallback:
                it renders nothing where the workspace holds no module.
            */}
            <ModuleAgentUsageSection />

            {/*
                The agent builder (Inflect Business P11.3c2b; U25): a link to
                its page for a holder of the register key every builder route
                takes. No fallback sentence: the section renders nothing where
                the page would not open.
            */}
            <RequirePermission resource="admin" action="agent_registry">
                <AgentBuilderSection />
            </RequirePermission>

            {/* Who may decide and read in the agent register, which an EXPLICIT
                module workspace does not have. */}
            {offersPage('/agents') && <RequirePermission
                resource="admin"
                action="tenant_lifecycle"
                fallback={
                    <InlineNotice variant="info">
                        <span data-testid="agent-oversight-owner-only">{t('agentOversight.forbidden')}</span>
                    </InlineNotice>
                }
            >
                <AgentOversightSection />
            </RequirePermission>}

            {/*
                Hosted agents (Step 6b): OWNER-only, as its endpoint is. No
                fallback sentence: the section renders nothing while the
                deployment does not offer hosting, which is true for every
                workspace until Step 6c, and an administrator would otherwise
                be told about a setting no owner can see either.
            */}
            <RequirePermission resource="admin" action="tenant_lifecycle">
                <HostedAgentsSection />
            </RequirePermission>

            {/*
                Microsoft Agent 365 telemetry (#6338): OWNER-only, as its
                endpoint is. No fallback sentence: the section renders nothing
                for a workspace with no Agent 365 connection.
            */}
            <RequirePermission resource="admin" action="tenant_lifecycle">
                <Agent365TelemetrySection />
            </RequirePermission>
        </div>
    );
}
