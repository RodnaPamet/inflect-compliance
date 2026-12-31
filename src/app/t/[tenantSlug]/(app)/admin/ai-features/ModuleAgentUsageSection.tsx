'use client';

/**
 * Agents' use of each module (Inflect Business P12.3c; U25). Every module the
 * workspace holds plugs into the one engine it chose, so its agent work is
 * read here, beside that engine, rather than in a register of its own: for
 * each module, its agent tools, the agents granted one, and the tool calls
 * and proposals of the last 30 days, then what people decided about each kind
 * of proposal. Counts only.
 *
 * Renders nothing while it reads and where the workspace holds no module.
 */
import { useTranslations } from 'next-intl';

import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { Heading } from '@/components/ui/typography';
import { StatusBadge, type StatusBadgeVariant } from '@/components/ui/status-badge';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Button } from '@/components/ui/button';
import type { ModuleAgentUsage, ModuleAgentUsageRow } from '@/app-layer/usecases/module-agent-usage';
import { ModuleSkillRates } from './ModuleSkillRates';

const ACCESS_BADGE: Readonly<Record<ModuleAgentUsageRow['access'], StatusBadgeVariant>> = {
    FULL: 'success',
    READ_ONLY: 'warning',
};

export function ModuleAgentUsageSection() {
    const t = useTranslations('admin');
    // Tenant-relative: `useTenantSWR` adds `/api/t/<slug>` itself.
    const { data, error, mutate } = useTenantSWR<ModuleAgentUsage>('/admin/module-agent-usage');

    if (error) {
        return (
            <InlineNotice variant="error" title={t('moduleAgentUsage.loadFailed')}>
                <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                        void mutate();
                    }}
                    data-testid="module-agent-usage-retry"
                >
                    {t('moduleAgentUsage.retry')}
                </Button>
            </InlineNotice>
        );
    }
    if (!data || data.modules.length === 0) return null;

    return (
        <section
            className="space-y-compact rounded-lg border border-border-subtle p-5"
            aria-labelledby="module-agent-usage-heading"
            data-testid="module-agent-usage"
        >
            <Heading level={2} id="module-agent-usage-heading">
                {t('moduleAgentUsage.title')}
            </Heading>
            <p className="max-w-3xl text-sm text-content-muted">
                {t('moduleAgentUsage.description', { days: data.windowDays })}
            </p>
            <ul className="space-y-default">
                {data.modules.map((row) => (
                    <li key={row.module} className="space-y-tight" data-testid={`module-agent-usage-${row.module}`}>
                        <div className="flex flex-wrap items-center gap-tight">
                            <Heading level={3}>
                                {t(`moduleAgentUsage.module.${row.module}` as Parameters<typeof t>[0])}
                            </Heading>
                            <StatusBadge variant={ACCESS_BADGE[row.access]}>
                                {t(`moduleAgentUsage.access.${row.access}` as Parameters<typeof t>[0])}
                            </StatusBadge>
                        </div>
                        {row.toolsOffered === 0 ? (
                            <p className="text-sm text-content-muted" data-testid={`module-agent-usage-no-tools-${row.module}`}>
                                {t('moduleAgentUsage.withoutToolsHint')}
                            </p>
                        ) : (
                            <dl className="grid grid-cols-1 gap-tight text-sm sm:grid-cols-2">
                                <div className="flex justify-between gap-tight">
                                    <dt className="text-content-muted">{t('moduleAgentUsage.toolsOffered')}</dt>
                                    <dd data-testid={`module-agent-usage-tools-${row.module}`}>{row.toolsOffered}</dd>
                                </div>
                                <div className="flex justify-between gap-tight">
                                    <dt className="text-content-muted">{t('moduleAgentUsage.agentsGranted')}</dt>
                                    <dd data-testid={`module-agent-usage-agents-${row.module}`}>
                                        {data.truncated
                                            ? t('moduleAgentUsage.atLeast', { count: row.agentsGranted })
                                            : row.agentsGranted}
                                    </dd>
                                </div>
                                <div className="flex justify-between gap-tight">
                                    <dt className="text-content-muted">{t('moduleAgentUsage.toolCalls')}</dt>
                                    <dd data-testid={`module-agent-usage-calls-${row.module}`}>{row.toolCalls}</dd>
                                </div>
                                <div className="flex justify-between gap-tight">
                                    <dt className="text-content-muted">{t('moduleAgentUsage.proposals')}</dt>
                                    <dd data-testid={`module-agent-usage-proposals-${row.module}`}>
                                        {t('moduleAgentUsage.proposalCounts', {
                                            pending: row.proposals.pending,
                                            accepted: row.proposals.accepted,
                                            rejected: row.proposals.rejected,
                                            expired: row.proposals.expired,
                                        })}
                                    </dd>
                                </div>
                            </dl>
                        )}
                        {row.proposals.automatic > 0 && (
                            <p className="text-sm text-content-muted" data-testid={`module-agent-usage-automatic-${row.module}`}>
                                {t('moduleAgentUsage.automatic', { count: row.proposals.automatic })}
                            </p>
                        )}
                        {row.proposals.quarantined > 0 && (
                            <p className="text-sm text-content-muted" data-testid={`module-agent-usage-quarantined-${row.module}`}>
                                {t('moduleAgentUsage.quarantined', { count: row.proposals.quarantined })}
                            </p>
                        )}
                        <ModuleSkillRates module={row.module} skills={row.skills} rule={data.skillRule} mayLift={data.mayLiftSkills} onChanged={mutate} />
                    </li>
                ))}
            </ul>
        </section>
    );
}
