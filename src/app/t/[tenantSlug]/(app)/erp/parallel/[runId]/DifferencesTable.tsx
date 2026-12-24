'use client';

/**
 * Every line of the newest comparisons that differs (Inflect Business P27.2),
 * the unexplained ones first: both sides, the difference, and its cause and
 * document once somebody named them.
 */
import { useMemo } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { StatusBadge } from '@/components/ui/status-badge';
import { createColumns, DataTable } from '@/components/ui/table';
import { BulletList } from '@inflect/ui/components/ui/icons/glyphs';
import { formatDate } from '@inflect/ui/lib/format-date';
import { isPayrollCheck, type ParallelCheckKind } from '@/lib/erp/cutover/parallel';
import { parallelLineName, parallelLineText, type ParallelCheckWire, type ParallelVarianceWire } from '@/lib/erp/cutover/parallel-ui';
import type { ClosePersonName } from '../../close/use-people';

interface Row {
    check: ParallelCheckWire;
    variance: ParallelVarianceWire;
}

export function DifferencesTable({ checks, explainable, nameOf, onExplain }: {
    checks: readonly ParallelCheckWire[];
    explainable: readonly ParallelCheckKind[];
    nameOf: ClosePersonName;
    onExplain: (check: ParallelCheckWire, variance: ParallelVarianceWire) => void;
}) {
    const t = useTranslations('modules');
    const locale = useLocale();
    const rows = useMemo<Row[]>(() => {
        const all = checks.flatMap((check) => check.variances.map((variance) => ({ check, variance })));
        return [...all.filter((r) => r.variance.varianceStatus === 'OPEN'), ...all.filter((r) => r.variance.varianceStatus !== 'OPEN')];
    }, [checks]);
    const columns = useMemo(() => {
        const amount = ({ check, variance }: Row, value: string | null) =>
            value !== null ? (
                <span className="tabular-nums">{parallelLineText(variance.lineCode, value, locale)}</span>
            ) : (
                <span className="text-content-muted">{t(isPayrollCheck(check.checkKind as ParallelCheckKind) ? 'erp.parallel.notKept' : 'erp.parallel.notNamed')}</span>
            );
        return createColumns<Row>([
            {
                id: 'line',
                header: t('erp.parallel.differences.colLine'),
                cell: ({ row }) => (
                    <span className="block min-w-40 whitespace-normal">
                        <span className="block text-content-emphasis">{parallelLineName((k, v) => t(k, v as never), row.original.variance.lineCode)}</span>
                        <span className="block text-xs text-content-muted">{t(`erp.parallel.kind.${row.original.check.checkKind}`)}</span>
                    </span>
                ),
            },
            { id: 'former', header: t('erp.parallel.differences.colFormer'), cell: ({ row }) => amount(row.original, row.original.variance.formerAmount) },
            { id: 'erp', header: t('erp.parallel.differences.colErp'), cell: ({ row }) => amount(row.original, row.original.variance.erpAmount) },
            { id: 'difference', header: t('erp.parallel.differences.colDifference'), cell: ({ row }) => amount(row.original, row.original.variance.differenceAmount) },
            {
                id: 'cause',
                header: t('erp.parallel.differences.colCause'),
                cell: ({ row }) => {
                    const { causeCode, evidenceReference, explainedByUserId, explainedAt } = row.original.variance;
                    if (!causeCode) return <StatusBadge variant="warning">{t('erp.parallel.differences.unexplained')}</StatusBadge>;
                    return (
                        <span className="block min-w-48 whitespace-normal">
                            <span className="block text-content-default">{t(`erp.parallel.cause.${causeCode}`)}</span>
                            <span className="block break-words text-xs text-content-muted">
                                {[evidenceReference, nameOf(explainedByUserId), explainedAt ? formatDate(explainedAt) : null].filter(Boolean).join(' · ')}
                            </span>
                        </span>
                    );
                },
            },
            {
                id: 'act',
                header: '',
                cell: ({ row }) => {
                    const { check, variance } = row.original;
                    if (variance.varianceStatus !== 'OPEN' || !explainable.includes(check.checkKind as ParallelCheckKind)) return null;
                    const line = parallelLineName((k, v) => t(k, v as never), variance.lineCode);
                    return (
                        <Button variant="secondary" size="sm" onClick={() => onExplain(check, variance)} aria-label={t('erp.parallel.differences.explainAria', { line })}>
                            {t('erp.parallel.differences.explain')}
                        </Button>
                    );
                },
            },
        ]);
    }, [t, locale, explainable, nameOf, onExplain]);
    return (
        <DataTable<Row>
            data={rows}
            columns={columns}
            getRowId={(r) => r.variance.id}
            selectionEnabled={false}
            data-testid="erp-parallel-differences-table"
            resourceName={(plural) => t(plural ? 'erp.parallel.differences.resourcePlural' : 'erp.parallel.differences.resourceSingular')}
            emptyState={<EmptyState icon={BulletList} title={t('erp.parallel.differences.noneFound')} description={t(checks.length > 0 ? 'erp.parallel.differences.noneFoundDesc' : 'erp.parallel.differences.notComparedDesc')} />}
        />
    );
}
