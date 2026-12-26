'use client';

/**
 * What the agent's runs used this month, against its own budget, and the
 * setting of that budget (Islestone module 6.3f). The two figures the start of
 * a run is held to (`src/lib/agentic/run-budgets.ts`): spent, and what the runs
 * still open may spend on top, which is why a budget can refuse a run before
 * it is spent.
 */
import { useTranslations } from 'next-intl';
import { useState } from 'react';

import { MonthlyBudgetFields, useMonthlyBudgetDraft } from '@/components/agentic/MonthlyBudgetFields';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Heading } from '@/components/ui/typography';
import { apiRefusalMessage } from '@/lib/api-error';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

/** `monthlyTokens` of `GET /admin/agents/:id`. */
export interface AgentMonthlyTokens {
    /** Its own monthly budget; `null` is none, 0 is no runs. */
    budget: number | null;
    used: number;
    held: number;
}

export function AgentTokensCard({
    agentId,
    tokens: { budget, used, held },
    canSetBudget,
    onSaved,
}: {
    agentId: string;
    tokens: AgentMonthlyTokens;
    /** Every gate the write passes, asked on the server, and an agent that is not retired. */
    canSetBudget: boolean;
    /** After a stored change: the figures above the form come from the agent's read. */
    onSaved: () => void;
}) {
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
            {canSetBudget && <AgentBudgetForm agentId={agentId} budget={budget} onSaved={onSaved} />}
            <p className="text-xs text-content-muted">{t('elsewhere')}</p>
        </Card>
    );
}

function AgentBudgetForm({ agentId, budget, onSaved }: { agentId: string; budget: number | null; onSaved: () => void }) {
    const t = useTranslations('admin.agentDetail.overview.tokens');
    const apiUrl = useTenantApiUrl();
    const draft = useMonthlyBudgetDraft(budget);
    const [saving, setSaving] = useState(false);
    const [failure, setFailure] = useState<string | null>(null);

    const save = async () => {
        setSaving(true);
        setFailure(null);
        try {
            const res = await fetch(apiUrl(`/admin/agents/${agentId}/budget`), {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ budget: draft.next }),
            });
            if (res.ok) onSaved();
            else setFailure(apiRefusalMessage(await res.json().catch(() => null), t('saveFailed')));
        } catch {
            setFailure(t('saveFailed'));
        } finally {
            setSaving(false);
        }
    };

    return (
        <div className="space-y-tight text-sm">
            <MonthlyBudgetFields
                draft={draft}
                idPrefix="agent-token-budget"
                modeLabel={t('modeLabel')}
                hint={t('hint', { ceiling: draft.ceiling })}
                zero={t('zero')}
            >
                <Button size="sm" variant="secondary" onClick={() => void save()} loading={saving} disabled={!draft.savable} data-testid="agent-token-budget-save">
                    {t('save')}
                </Button>
            </MonthlyBudgetFields>
            {failure && (
                <InlineNotice variant="warning" data-testid="agent-token-budget-error">
                    {failure}
                </InlineNotice>
            )}
        </div>
    );
}
