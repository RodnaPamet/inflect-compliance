'use client';

import Link from 'next/link';
import { useTranslations } from 'next-intl';

import { buttonVariants } from '@/components/ui/button-variants';
import { Heading } from '@/components/ui/typography';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantHref } from '@/lib/tenant-context-provider';

/**
 * The way into the agent builder (Inflect Business P11.3c2b; U25), in the
 * console's AI section, for a holder of `admin.agent_registry`, the key every
 * builder route takes.
 *
 * It asks the builder's own list route, so it renders exactly where the page
 * opens: nothing while agent profiles are off for the workspace (the route
 * answers 404), and nothing where the workspace holds no module whose tools
 * the builder offers and no builder agent exists, because there is nothing
 * the page could build there.
 */
export function AgentBuilderSection() {
    const t = useTranslations('admin');
    const tenantHref = useTenantHref();
    const { data } = useTenantSWR<{ tools: unknown[]; agents: unknown[] }>('/admin/agent-builder');
    if (!data || (data.tools.length === 0 && data.agents.length === 0)) return null;
    return (
        <section className="space-y-default" data-testid="admin-agent-builder-section">
            <div className="space-y-tight">
                <Heading level={2}>{t('agentBuilder.heading')}</Heading>
                <p className="max-w-3xl text-sm text-content-muted">{t('agentBuilder.sectionIntro')}</p>
            </div>
            <Link
                href={tenantHref('/admin/agent-builder')}
                id="ai-features-agent-builder-link"
                className={buttonVariants({ variant: 'secondary', size: 'sm' })}
            >
                {t('agentBuilder.open')}
            </Link>
        </section>
    );
}
