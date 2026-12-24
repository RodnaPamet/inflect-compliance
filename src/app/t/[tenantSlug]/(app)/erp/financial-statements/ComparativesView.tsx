'use client';

/**
 * The figures filed for the year before (Inflect Business P18.3), entered
 * from the filed statements and approved. They are needed
 * only where the year before was not prepared and approved here.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Plus } from 'lucide-react';
import { EntityListPage } from '@/components/layout/EntityListPage';
import { Button } from '@/components/ui/button';
import { InlineEmptyState } from '@/components/ui/inline-empty-state';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { statementCataloguePath, statementsRoot, type CatalogueWire, type ComparativeRow } from '@/lib/erp/statements/statements-ui';
import { ComparativeFigures } from './ComparativeFigures';
import { ComparativeModal } from './ComparativeModal';
import { Fact } from './fields';
import { ProposalCard } from './ProposalCard';
import type { StatementViewProps } from './StatementsClient';
import { StepModal, type StatementStep } from './StepModal';
import { useStatementDialog } from './use-statement-dialog';

export function ComparativesView({ scope, comparatives, filterDefs, strip, notice, refresh }: StatementViewProps) {
    const t = useTranslations('modules.erp.financialStatements');
    const { dialog, open, close, done, stale } = useStatementDialog<'propose' | StatementStep>(refresh);
    const [reading, setReading] = useState<ComparativeRow | null>(null);
    const items = comparatives?.items ?? [];
    const year = scope ? String(Number(scope.year) - 1) : '';
    const catalogue = useTenantSWR<CatalogueWire>(scope && (reading !== null || dialog === 'propose') ? statementCataloguePath(scope.bookId) : null);
    return (
        <EntityListPage
            header={{
                title: t('title'),
                description: t('prior.description'),
                actions:
                    scope && comparatives?.can.propose ? (
                        <Button variant="primary" icon={<Plus />} onClick={() => open('propose')} id="erp-statements-prior-new">
                            {t('prior.new')}
                        </Button>
                    ) : undefined,
            }}
            kpis={strip}
            banner={notice}
            filters={{ defs: filterDefs }}
            body={
                !scope ? (
                    <InlineEmptyState title={t('noPeriods')} description={t('noPeriodsDesc')} />
                ) : comparatives && items.length === 0 ? (
                    <InlineEmptyState title={t('prior.noPrior', { year })} description={t('prior.noPriorDesc', { year })} />
                ) : (
                    <div className="space-y-section" id="erp-statements-comparatives">
                        {items.map((c) => (
                            <ProposalCard
                                key={c.id}
                                kind="prior"
                                title={t('prior.cardTitle', { year: String(c.fiscalYear) })}
                                proposal={{ ...c, status: c.comparativeStatus, canDecide: c.can.decide }}
                                onePersonAllowed={comparatives?.onePersonAllowed ?? false}
                                decisionPath={`${statementsRoot(scope.bookId)}/comparatives/${c.id}/decision`}
                                onDecide={open}
                            >
                                <dl className="grid grid-cols-1 gap-default md:grid-cols-3">
                                    <Fact label={t('prior.currency')} value={c.sourceCurrency} />
                                    <Fact label={t('prior.statedIn')} value={t(`statedIn.${c.statedIn}`)} />
                                    <Fact label={t('paper.ref')} value={c.evidenceReference} />
                                </dl>
                                <Button variant="secondary" size="sm" onClick={() => setReading(c)} id={`erp-statements-prior-figures-${c.id}`}>
                                    {t('prior.viewFigures', { count: c.lines.length })}
                                </Button>
                            </ProposalCard>
                        ))}
                        {comparatives?.truncated && <p className="text-sm text-content-muted">{t('proposal.newestOnly')}</p>}
                    </div>
                )
            }
        >
            {reading && <ComparativeFigures row={reading} catalogue={catalogue.data ?? null} failed={Boolean(catalogue.error)} onClose={() => setReading(null)} />}
            {dialog === 'propose' && scope && (
                <ComparativeModal scope={scope} year={year} catalogue={catalogue.data ?? null} failed={Boolean(catalogue.error)} onClose={close} onDone={done} onStale={stale} />
            )}
            {dialog && dialog !== 'propose' && <StepModal step={dialog} onClose={close} onDone={done} onStale={stale} onReread={refresh} />}
        </EntityListPage>
    );
}
