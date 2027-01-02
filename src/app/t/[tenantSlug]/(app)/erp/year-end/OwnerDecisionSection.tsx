'use client';

/** The owner's decision on the year's result (Inflect Business P35.3). It is a record of a signed paper: nothing is posted or declared from it. */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useToast, useToastWithUndo } from '@/components/ui/hooks';
import { InlineEmptyState } from '@/components/ui/inline-empty-state';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ShadedRow } from '@/components/ui/shaded-row';
import { StatusBadge } from '@/components/ui/status-badge';
import { formatDate } from '@inflect/ui/lib/format-date';
import { statementCodeKey, statementStatusKey, statementStatusVariant } from '@/lib/erp/statements/statements-ui';
import { erpSend } from '@/lib/erp/send-ui';
import { OWNER_DECISION_STATUS_VARIANT, yearEndRoot, YEAR_END_REFUSALS, type OwnerDecisionWire } from '@/lib/erp/year-end/year-end-ui';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { Fact } from '../financial-statements/fields';
import { StepSection } from './StepSection';
import type { YearEndPageProps } from './YearEndClient';

export function OwnerDecisionSection({ data, standings, bookId, money, open, refresh }: YearEndPageProps) {
    const t = useTranslations('modules.erp.yearEnd');
    const apiUrl = useTenantApiUrl();
    const toast = useToast();
    const triggerUndoToast = useToastWithUndo();
    const [removing, setRemoving] = useState<ReadonlySet<string>>(new Set());
    const { items, result, can, truncated } = data.ownerDecision;

    const remove = (row: OwnerDecisionWire) => {
        const show = () =>
            setRemoving((had) => {
                const next = new Set(had);
                next.delete(row.id);
                return next;
            });
        setRemoving((had) => new Set(had).add(row.id));
        triggerUndoToast({
            message: t('decision.removed', { number: row.decisionNo }),
            undoMessage: t('undo'),
            action: async () => {
                const answer = await erpSend(apiUrl(`${yearEndRoot(bookId)}/owner-decisions/${row.id}/remove`), { expectedVersion: row.version }, '', 'POST');
                refresh();
                show();
                if (!answer.ok) throw new Error(t(`refusal.${statementCodeKey(YEAR_END_REFUSALS, answer.status === 0 ? 'NO_ANSWER' : answer.reason)}`));
            },
            undoAction: show,
            onError: (error) => {
                show();
                toast.error(error instanceof Error && error.message ? error.message : t('refusal.generic'));
            },
        });
    };
    return (
        <StepSection
            step="OWNER_DECISION"
            standings={standings}
            action={
                can.record && (
                    <Button variant="secondary" size="sm" icon={<Plus />} id="erp-year-end-decision-add" onClick={() => open({ kind: 'decision' })}>
                        {t('decision.add')}
                    </Button>
                )
            }
        >
            {result && (
                <dl className="grid grid-cols-2 gap-default md:grid-cols-4">
                    <Fact label={t(result.minor.startsWith('-') ? 'decision.loss' : 'decision.profit')} value={money(result.minor.replace('-', ''))} />
                </dl>
            )}
            {items.length === 0 ? (
                <InlineEmptyState title={t('decision.noDecisions')} description={t(result ? 'decision.noDecisionsHint' : 'decision.statementsFirst')} />
            ) : (
                <ul className="space-y-compact">
                    {items
                        .filter((row) => !removing.has(row.id))
                        .map((row) => (
                            <ShadedRow as="li" key={row.id} className="space-y-compact text-sm" data-testid={`erp-year-end-decision-${row.decisionNo}`}>
                                <div className="flex flex-wrap items-center justify-between gap-compact">
                                    <span className="font-medium text-content-emphasis">{t('decision.decidedOn', { day: formatDate(row.decidedOn) })}</span>
                                    <StatusBadge variant={statementStatusVariant(OWNER_DECISION_STATUS_VARIANT, row.decisionStatus)}>{t(`decisionStatus.${statementStatusKey(OWNER_DECISION_STATUS_VARIANT, row.decisionStatus)}`)}</StatusBadge>
                                </div>
                                {row.outdated && <InlineNotice variant="warning">{t('decision.outdated')}</InlineNotice>}
                                <dl className="grid grid-cols-2 gap-compact md:grid-cols-4">
                                    {row.allocations.map((a) => (
                                        <Fact key={a.code} label={t(`allocation.${a.code}`)} value={money(a.minor)} />
                                    ))}
                                    <Fact label={t('proof')} value={row.proofRef} />
                                </dl>
                                {row.decisionStatus === 'ACTIVE' && row.allocations.some((a) => a.code === 'DIVIDEND') && <p className="text-content-muted">{t('decision.dividendNote')}</p>}
                                {row.can.remove && (
                                    <Button variant="ghost" size="sm" id={`erp-year-end-decision-${row.decisionNo}-remove`} onClick={() => remove(row)}>
                                        {t('decision.remove')}
                                    </Button>
                                )}
                            </ShadedRow>
                        ))}
                </ul>
            )}
            {truncated && <p className="text-sm text-content-muted">{t('newestOnly', { count: items.length })}</p>}
        </StepSection>
    );
}
