'use client';

/**
 * What the dated rules say about the facts typed (Inflect Business P19): how
 * sure the answer is, what is still missing, and what an accountant looks at
 * before anybody approves it. It is a proposal; a person states the position.
 */
import { useTranslations } from 'next-intl';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge } from '@/components/ui/status-badge';
import { missingFact } from '@/lib/erp/filing/scope-form';
import type { ScopeProposal } from '@/lib/erp/filing/scope-rules';
import { useFilingPeriod } from './use-filing-words';

export function ScopeAnswer({ proposal }: { proposal: ScopeProposal }) {
    const t = useTranslations('modules');
    const period = useFilingPeriod();
    return (
        <div className="space-y-compact" id="erp-scope-answer" role="status">
            <div className="flex flex-wrap items-center gap-compact">
                <span className="text-sm font-medium text-content-emphasis">
                    {proposal.cohort ? t('erp.filings.scope.group', { cohort: proposal.cohort, month: proposal.firstPeriod ? period(proposal.firstPeriod, true) : '' }) : t('erp.filings.scope.rulesSay')}
                </span>
                <StatusBadge variant={proposal.confidence === 'CONFIRMED' ? 'success' : 'warning'}>{t(`erp.filings.scope.confidence.${proposal.confidence}`)}</StatusBadge>
            </div>
            <p className="text-sm text-content-muted">{t(`erp.filings.scope.basis.${proposal.service}`)}</p>
            {proposal.missing.length > 0 && (
                <InlineNotice variant="warning">
                    <span>{t('erp.filings.scope.missing')}</span>
                    <ul className="list-disc pl-4">
                        {proposal.missing.map((code) => {
                            const { fact, year } = missingFact(code);
                            return <li key={code}>{t(`erp.filings.scope.missingFact.${fact}`, { year })}</li>;
                        })}
                    </ul>
                </InlineNotice>
            )}
            {proposal.questions.map((q) => (
                <InlineNotice key={q} variant="info">
                    {t(`erp.filings.scope.question.${q}`)}
                </InlineNotice>
            ))}
        </div>
    );
}
