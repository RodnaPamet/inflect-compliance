import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';

import { getAgentBuilder } from '@/app-layer/usecases/agent-builder';
import { agentProfilesOn } from '@/app-layer/usecases/agent-profiles';
import { PageBreadcrumbs } from '@/components/layout/PageBreadcrumbs';
import { BackAffordance } from '@/components/nav/BackAffordance';
import { buttonVariants } from '@/components/ui/button-variants';
import { Heading } from '@/components/ui/typography';
import { gateAdminPage } from '../_lib/admin-page-gate';
import { AgentBuilderClient } from './AgentBuilderClient';

export const dynamic = 'force-dynamic';

/**
 * The agent builder (Inflect Business P11.3c2b; U25), a page of the admin
 * console's AI section, reached from AI features. A person who manages the
 * workspace's agents starts from a module's template or describes the job,
 * picks the tools of the modules the workspace holds, sets the triggers and
 * saves: the agent is registered and its first version goes to a second
 * person for approval. Each agent then shows what it needs next (approval,
 * a risk assessment, switching on) and a Test run.
 *
 * Gated here before the read (`admin.view` and `admin.agent_registry`, the
 * key every builder route takes). The deployment's agent profile switch
 * decides whether the page exists at all, as it decides for every builder
 * route.
 */
export default async function AgentBuilderPage({ params }: { params: Promise<{ tenantSlug: string }> }) {
    const gate = await gateAdminPage('/admin/agent-builder', params);
    if (!gate.allowed) return gate.forbidden;
    const { ctx, tenantSlug } = gate;
    if (!(await agentProfilesOn(ctx.tenantSlug))) notFound();
    const builder = await getAgentBuilder(ctx);
    const t = await getTranslations('admin');
    const tAgents = await getTranslations('agents');

    return (
        <div className="space-y-section animate-fadeIn" id="admin-agent-builder-page">
            <div className="space-y-default">
                <PageBreadcrumbs
                    items={[
                        { label: t('crumb.dashboard'), href: `/t/${tenantSlug}/dashboard` },
                        { label: t('crumb.admin'), href: `/t/${tenantSlug}/admin` },
                        { label: t('aiFeatures.breadcrumb'), href: `/t/${tenantSlug}/admin/ai-features` },
                        { label: t('agentBuilder.breadcrumb') },
                    ]}
                />
                <BackAffordance />
                <Heading level={1}>{t('agentBuilder.heading')}</Heading>
                <p className="text-sm text-content-muted max-w-2xl">{t('agentBuilder.intro')}</p>
                {/* The way to what the agents did and what waits for a person:
                    a workspace without compliance has no agent register to
                    lead there. Both pages take `admin.view`, asked above. */}
                <div className="flex flex-wrap gap-tight">
                    <Link href={`/t/${tenantSlug}/agents/proposals`} className={buttonVariants({ variant: 'secondary', size: 'sm' })}>
                        {tAgents('proposals.title')}
                    </Link>
                    <Link href={`/t/${tenantSlug}/agents/runs`} className={buttonVariants({ variant: 'secondary', size: 'sm' })}>
                        {tAgents('runs.title')}
                    </Link>
                </div>
            </div>
            <AgentBuilderClient
                initial={{
                    tools: builder.tools,
                    templates: builder.templates,
                    agents: builder.agents,
                    truncated: builder.truncated,
                }}
            />
        </div>
    );
}
