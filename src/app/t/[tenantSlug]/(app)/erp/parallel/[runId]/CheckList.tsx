'use client';

/** What a trial month compares (Inflect Business P27.2), one card per area: whether it was compared, how it came out, and the next step. */
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { StatusBadge } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import { formatDateTime } from '@inflect/ui/lib/format-date';
import { isPayrollCheck, type ParallelCheckKind } from '@/lib/erp/cutover/parallel';
import { linesComparedOf, PARALLEL_CHECK_VARIANT, parallelCheckState, type ParallelCheckWire } from '@/lib/erp/cutover/parallel-ui';
import type { ClosePersonName } from '../../close/use-people';

export function CheckList({ scope, checkOf, recordable, nameOf, onRecord, onFigures, onDifferences }: {
    scope: readonly ParallelCheckKind[];
    checkOf: (kind: ParallelCheckKind) => ParallelCheckWire | undefined;
    recordable: readonly ParallelCheckKind[];
    nameOf: ClosePersonName;
    onRecord: (kind: ParallelCheckKind) => void;
    onFigures: (check: ParallelCheckWire) => void;
    onDifferences: () => void;
}) {
    const t = useTranslations('modules');
    return (
        <ul className="space-y-default" id="erp-parallel-checks">
            {scope.map((kind) => {
                const check = checkOf(kind);
                const state = parallelCheckState(check);
                const name = t(`erp.parallel.kind.${kind}`);
                return (
                    <li key={kind}>
                        <Card density="compact" className="space-y-compact text-sm" data-testid={`erp-parallel-check-${kind}`}>
                            <div className="flex flex-wrap items-center gap-compact">
                                <Heading level={3}>{name}</Heading>
                                <StatusBadge variant={PARALLEL_CHECK_VARIANT[state]}>{t(`erp.parallel.checkState.${state}`)}</StatusBadge>
                            </div>
                            <p className="text-content-muted">{t(`erp.parallel.kindAbout.${kind}`)}</p>
                            {check && (
                                <p className="break-words text-content-default">
                                    {t('erp.parallel.check.compared', { lines: linesComparedOf(check) })}{' '}
                                    {check.variances.length === 0 ? t('erp.parallel.check.agrees') : t('erp.parallel.check.differs', { count: check.variances.length })}{' '}
                                    {t('erp.parallel.check.madeBy', { revision: check.revision, name: nameOf(check.recordedByUserId, 'by'), when: formatDateTime(check.createdAt) })}{' '}
                                    {t('erp.parallel.document.shown', { reference: check.evidenceReference })}
                                </p>
                            )}
                            {check && isPayrollCheck(kind) && <p className="text-content-muted">{t('erp.parallel.check.payNotKept')}</p>}
                            <div className="flex flex-wrap gap-compact">
                                {recordable.includes(kind) && (
                                    <Button variant="secondary" size="sm" onClick={() => onRecord(kind)} aria-label={t('erp.parallel.check.actAria', { act: t(check ? 'erp.parallel.check.again' : 'erp.parallel.check.enter'), name })}>
                                        {t(check ? 'erp.parallel.check.again' : 'erp.parallel.check.enter')}
                                    </Button>
                                )}
                                {check && !isPayrollCheck(kind) && (
                                    <Button variant="ghost" size="sm" onClick={() => onFigures(check)} aria-label={t('erp.parallel.check.actAria', { act: t('erp.parallel.check.figures'), name })}>
                                        {t('erp.parallel.check.figures')}
                                    </Button>
                                )}
                                {check && check.variances.length > 0 && (
                                    <Button variant="ghost" size="sm" onClick={onDifferences} aria-label={t('erp.parallel.check.actAria', { act: t('erp.parallel.check.seeDifferences'), name })}>
                                        {t('erp.parallel.check.seeDifferences')}
                                    </Button>
                                )}
                            </div>
                        </Card>
                    </li>
                );
            })}
        </ul>
    );
}
