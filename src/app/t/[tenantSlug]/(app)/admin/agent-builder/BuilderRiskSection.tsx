'use client';

/**
 * A builder agent's risk assessment (Inflect Business P11.3c2b): the
 * register's own questionnaire, answered one question at a time, then scored.
 * The score sets the agent's risk tier, which an agent needs before it is
 * switched on. Each answer is saved as it is chosen; scoring counts an
 * unanswered question as "No", as the register does.
 *
 * Reads and writes through the builder's routes, which ask the register's own
 * usecases; the questions are the register's catalogue, shown in the reader's
 * language where the catalogue translates them.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { InlineNotice } from '@/components/ui/inline-notice';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { ShadedRow } from '@/components/ui/shaded-row';
import { StatusBadge } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import { useContentText } from '@/lib/content-i18n/use-content-text';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { RISK_ANSWERS, riskCompletePath, riskPath, sendBuilder, type RiskAnswer, type RiskStateWire } from './agent-builder-ui';

export function BuilderRiskSection({ agentId, onScored }: { agentId: string; onScored: () => void }) {
    const t = useTranslations('admin');
    const tc = useContentText();
    const apiUrl = useTenantApiUrl();
    const { data, error, mutate } = useTenantSWR<RiskStateWire>(riskPath(agentId));
    const [saving, setSaving] = useState<string | null>(null);
    const [scoring, setScoring] = useState(false);
    const [failure, setFailure] = useState<string | null>(null);

    async function answer(questionId: string, value: RiskAnswer) {
        setSaving(questionId);
        setFailure(null);
        const result = await sendBuilder(apiUrl(riskPath(agentId)), 'PUT', { questionId, answer: value, note: null }, t('agentDetail.risk.saveError'));
        setSaving(null);
        if (result.ok) await mutate();
        else setFailure(result.message);
    }

    async function score() {
        setScoring(true);
        setFailure(null);
        const result = await sendBuilder(apiUrl(riskCompletePath(agentId)), 'POST', undefined, t('agentDetail.risk.completeError'));
        setScoring(false);
        if (result.ok) {
            await mutate();
            onScored();
        } else {
            setFailure(result.message);
        }
    }

    if (error && !data) {
        return (
            <InlineNotice variant="error" id="agent-builder-risk-error">
                {t('agentBuilder.loadFailed')}
            </InlineNotice>
        );
    }
    if (!data) return <p className="text-sm text-content-muted">{t('agentBuilder.loading')}</p>;

    const answered = data.questions.filter((q) => q.answer !== null).length;
    const groups = data.domains
        .map((domain) => ({ domain, questions: data.questions.filter((q) => q.domainId === domain.id) }))
        .filter((g) => g.questions.length > 0);

    return (
        <section className="space-y-default" aria-labelledby="agent-builder-risk-heading" id="agent-builder-risk">
            <div className="space-y-tight">
                <Heading level={3} id="agent-builder-risk-heading">
                    {t('agentBuilder.risk.heading')}
                </Heading>
                <p className="text-sm text-content-muted">{t('agentBuilder.risk.body')}</p>
            </div>
            <div className="flex flex-wrap items-center gap-tight text-sm">
                <span className="text-content-muted">{t('agentBuilder.risk.tierLabel')}</span>
                <StatusBadge variant={data.agent.riskTier ? 'info' : 'warning'} size="sm">
                    {data.agent.riskTier ?? t('agentDetail.unscored')}
                </StatusBadge>
                <span className="text-content-muted">
                    {t('agentBuilder.risk.progress', { answered, total: data.questions.length })}
                </span>
            </div>
            {failure && (
                <InlineNotice variant="error" id="agent-builder-risk-failure">
                    {failure}
                </InlineNotice>
            )}
            {groups.map(({ domain, questions }) => (
                <div key={domain.id} className="space-y-compact">
                    <p className="text-sm font-semibold text-content-default">{tc(domain.name)}</p>
                    <ul className="space-y-compact">
                        {questions.map((question) => {
                            const textId = `agent-builder-risk-q-${question.id}`;
                            return (
                                <ShadedRow as="li" key={question.id} className="space-y-tight">
                                    <span id={textId} className="block text-sm text-content-emphasis">
                                        {tc(question.text)}
                                    </span>
                                    {question.guidance && <p className="text-xs text-content-muted">{tc(question.guidance)}</p>}
                                    <RadioGroup
                                        className="flex flex-wrap gap-default"
                                        aria-labelledby={textId}
                                        value={question.answer ?? ''}
                                        disabled={saving === question.id || scoring}
                                        onValueChange={(value) => void answer(question.id, value as RiskAnswer)}
                                    >
                                        {RISK_ANSWERS.map((value) => (
                                            <label key={value} className="flex cursor-pointer items-center gap-tight text-sm text-content-default">
                                                <RadioGroupItem value={value} size="sm" />
                                                {t(`agentDetail.risk.answer.${value}` as Parameters<typeof t>[0])}
                                            </label>
                                        ))}
                                    </RadioGroup>
                                </ShadedRow>
                            );
                        })}
                    </ul>
                </div>
            ))}
            <div className="flex flex-wrap items-center gap-default">
                <Button variant="secondary" onClick={() => void score()} loading={scoring} disabled={scoring || saving !== null} id="agent-builder-risk-score">
                    {t('agentBuilder.risk.score')}
                </Button>
                <p className="text-xs text-content-muted">{t('agentBuilder.risk.scoreHint')}</p>
            </div>
        </section>
    );
}
