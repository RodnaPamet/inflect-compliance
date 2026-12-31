'use client';

/** Form 1: a record for each person, and what the authority said of it (Inflect Business P24). A row opens the record field by field. */
import { useMemo } from 'react';
import { EmptyState } from '@/components/ui/empty-state';
import { StatusBadge } from '@/components/ui/status-badge';
import { createColumns, DataTable } from '@/components/ui/table';
import type { DeclarationDetail } from '@/app-layer/usecases/erp/hr/declarations/views';
import { FILED_RESULT_VARIANT } from '@/lib/erp/declarations/declarations-ui';
import { useDeclarationWords } from '../use-declarations';
import { CodesText } from './CodesText';

type FiledRow = DeclarationDetail['records'][number];

export function RecordsPanel({ records, onOpen }: { records: readonly FiledRow[]; onOpen: (recordId: string) => void }) {
    const { t } = useDeclarationWords();
    const columns = useMemo(
        () =>
            createColumns<FiledRow>([
                {
                    id: 'person',
                    header: t('erp.declarations.records.person'),
                    accessorFn: (r) => r.name ?? r.employmentNumber,
                    cell: ({ row: { original: r } }) => (
                        <span className="flex flex-col">
                            <span className="font-medium text-content-default">{r.name ?? r.employmentNumber}</span>
                            {r.name && <span className="text-xs text-content-muted">{r.employmentNumber}</span>}
                        </span>
                    ),
                },
                { id: 'code', header: t('erp.declarations.records.code'), accessorFn: (r) => r.code, cell: ({ row }) => t(`erp.declarations.records.codeOf.${row.original.code}`) },
                {
                    id: 'result',
                    header: t('erp.declarations.answer'),
                    accessorFn: (r) => r.result,
                    cell: ({ row }) => (
                        <StatusBadge variant={FILED_RESULT_VARIANT[row.original.result]} size="sm">
                            {t(`erp.declarations.result.${row.original.result}`)}
                        </StatusBadge>
                    ),
                },
                {
                    id: 'codes',
                    header: t('erp.filings.attempt.codes'),
                    accessorFn: (r) => r.resultCodes.join(', '),
                    cell: ({ row }) => <CodesText refused={row.original.result === 'REJECTED'} codes={row.original.resultCodes} />,
                },
                {
                    id: 'reference',
                    header: t('erp.declarations.records.acceptedUnder'),
                    accessorFn: (r) => r.acceptedReference ?? '',
                    cell: ({ row }) => <span className="break-words tabular-nums">{row.original.acceptedReference ?? t('erp.hr.common.none')}</span>,
                },
            ]),
        [t],
    );
    return (
        <DataTable<FiledRow>
            data={[...records]}
            columns={columns}
            getRowId={(r) => r.id}
            onRowClick={(row) => onOpen(row.original.id)}
            selectionEnabled={false}
            data-testid="erp-declaration-records-table"
            resourceName={(plural) => t(plural ? 'erp.declarations.records.plural' : 'erp.declarations.records.singular')}
            emptyState={<EmptyState size="sm" title={t('erp.declarations.records.none')} description={t('erp.declarations.records.noneDesc')} />}
        />
    );
}
