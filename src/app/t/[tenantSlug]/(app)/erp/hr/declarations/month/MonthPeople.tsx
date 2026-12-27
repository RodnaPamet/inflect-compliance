'use client';

/** Everybody payroll has for the month, and whether the revenue agency has them; whoever still needs something first (Inflect Business P24). */
import { useMemo } from 'react';
import { EmptyState } from '@/components/ui/empty-state';
import { StatusBadge } from '@/components/ui/status-badge';
import { createColumns, DataTable } from '@/components/ui/table';
import type { MonthReconciliation } from '@/app-layer/usecases/erp/hr/declarations/views';
import { peopleInOrder, PERSON_STATE_VARIANT } from '@/lib/erp/declarations/declarations-ui';
import { CodesText } from '../[declarationId]/CodesText';
import { useDeclarationWords } from '../use-declarations';

type Standing = MonthReconciliation['people'][number];

export function MonthPeople({ people }: { people: readonly Standing[] }) {
    const { t } = useDeclarationWords();
    const rows = useMemo(() => [...peopleInOrder(people)], [people]);
    const columns = useMemo(
        () =>
            createColumns<Standing>([
                {
                    id: 'person',
                    header: t('erp.declarations.records.person'),
                    accessorFn: (p) => p.name ?? p.employmentNumber,
                    cell: ({ row: { original: p } }) => (
                        <span className="flex flex-col">
                            <span className="font-medium text-content-default">{p.name ?? p.employmentNumber}</span>
                            {p.name && <span className="text-xs text-content-muted">{p.employmentNumber}</span>}
                        </span>
                    ),
                },
                {
                    id: 'state',
                    header: t('erp.declarations.monthView.standing'),
                    accessorFn: (p) => p.state,
                    cell: ({ row }) => (
                        <StatusBadge variant={PERSON_STATE_VARIANT[row.original.state]} size="sm">
                            {t(`erp.declarations.monthView.state.${row.original.state}`)}
                        </StatusBadge>
                    ),
                },
                {
                    id: 'reference',
                    header: t('erp.declarations.records.acceptedUnder'),
                    accessorFn: (p) => p.acceptedReference ?? '',
                    cell: ({ row }) => <span className="break-words tabular-nums">{row.original.acceptedReference ?? t('erp.hr.common.none')}</span>,
                },
                {
                    id: 'codes',
                    header: t('erp.filings.attempt.codes'),
                    accessorFn: (p) => p.resultCodes.join(', '),
                    cell: ({ row }) => <CodesText refused={row.original.state === 'REFUSED'} codes={row.original.resultCodes} />,
                },
            ]),
        [t],
    );
    return (
        <DataTable<Standing>
            data={rows}
            columns={columns}
            getRowId={(p) => p.employmentId}
            selectionEnabled={false}
            data-testid="erp-month-people-table"
            resourceName={(plural) => t(plural ? 'erp.declarations.monthView.peoplePlural' : 'erp.declarations.monthView.peopleSingular')}
            emptyState={<EmptyState size="sm" title={t('erp.declarations.monthView.noPeople')} description={t('erp.declarations.monthView.noPeopleDesc')} />}
        />
    );
}
