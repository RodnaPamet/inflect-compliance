'use client';

/** Both sides of one comparison, line by line (Inflect Business P27.2). A side that does not name a line says so; it is never a zero. Pay has none: its amounts are not kept. */
import { useMemo } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { createColumns, DataTable } from '@/components/ui/table';
import { comparedLines, parallelLineName, parallelLineText, type ComparedLine, type ParallelCheckWire } from '@/lib/erp/cutover/parallel-ui';
import { RecordSheet } from '../../_shared/RecordSheet';

export function FiguresSheet({ check, month, onClose }: { check: ParallelCheckWire; month: string; onClose: () => void }) {
    const t = useTranslations('modules');
    const locale = useLocale();
    const lines = useMemo(() => comparedLines(check) ?? [], [check]);
    const columns = useMemo(() => {
        const amount = (line: ComparedLine, value: string | null) =>
            value === null ? <span className="text-content-muted">{t('erp.parallel.notNamed')}</span> : <span className="tabular-nums">{parallelLineText(line.lineCode, value, locale)}</span>;
        return createColumns<ComparedLine>([
            { id: 'line', header: t('erp.parallel.differences.colLine'), cell: ({ row }) => <span className="whitespace-normal text-content-emphasis">{parallelLineName((k, v) => t(k, v as never), row.original.lineCode)}</span> },
            { id: 'former', header: t('erp.parallel.differences.colFormer'), cell: ({ row }) => amount(row.original, row.original.former) },
            { id: 'erp', header: t('erp.parallel.differences.colErp'), cell: ({ row }) => amount(row.original, row.original.erp) },
            {
                id: 'difference',
                header: t('erp.parallel.differences.colDifference'),
                cell: ({ row }) => (row.original.difference === null || row.original.difference === '0' ? <span className="text-content-muted">—</span> : <span className="font-medium tabular-nums text-content-emphasis">{parallelLineText(row.original.lineCode, row.original.difference, locale)}</span>),
            },
        ]);
    }, [t, locale]);
    return (
        <RecordSheet id="erp-parallel-figures" title={t(`erp.parallel.kind.${check.checkKind}`)} description={t('erp.parallel.check.sheetDescription', { month, revision: check.revision })} failed={false} ready onClose={onClose}>
            <DataTable<ComparedLine>
                data={lines}
                columns={columns}
                getRowId={(r) => r.lineCode}
                selectionEnabled={false}
                data-testid="erp-parallel-figures-table"
                resourceName={(plural) => t(plural ? 'erp.parallel.check.linePlural' : 'erp.parallel.check.lineSingular')}
                emptyState={<p className="text-sm text-content-muted">{t('erp.parallel.check.emptyLines')}</p>}
            />
        </RecordSheet>
    );
}
