'use client';

/**
 * What the agent's runs used this month, against its own budget (Islestone
 * module 6.3f). The two figures the start of a run is held to
 * (`src/lib/agentic/run-budgets.ts`): spent, and what the runs still open may
 * spend on top, which is why a budget can refuse a run before it is spent.
 */
import { useTranslations } from 'next-intl';

import { Card } from '@/components/ui/card';
import { Heading } from '@/components/ui/typography';

/** `monthlyTokens` of `GET /admin/agents/:id`. */
export interface AgentMonthlyTokens {
    /** Its own monthly budget; `null` is none, 0 is no runs. */
    budget: number | null;
    used: number;
    held: number;
}

export function AgentTokensCard({ tokens: { budget, used, held } }: { tokens: AgentMonthlyTokens }) {
    const t = useTranslations('admin.agentDetail.overview.tokens');
    return (
        <Card as="section" className="space-y-default" data-testid="agent-tokens">
            <Heading level={2}>{t('heading')}</Heading>
            <div className="space-y-tight text-sm text-content-default">
                <p>
                    {t('used', { used })} {held > 0 && t('held', { held })}
                </p>
                <p>{budget === null ? t('withoutBudget') : t('budget', { budget })}</p>
            </div>
            <p className="text-xs text-content-muted">{t('elsewhere')}</p>
        </Card>
    );
}
