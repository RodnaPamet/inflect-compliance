'use client';

/** The statement of changes in equity (Inflect Business P18.3): one column per kind of equity, exact figures. */
import { useMemo } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { DataTable, createColumns } from '@/components/ui/table';
import { statementExact, statementLabel, type StatementSetWire } from '@/lib/erp/statements/statements-ui';

type EquityRow = StatementSetWire['statements']['equity']['rows'][number];

export function EquityTable({ equity }: { equity: StatementSetWire['statements']['equity'] }) {
    const t = useTranslations('modules.erp.financialStatements');
    const locale = useLocale();
    const columns = useMemo(() => {
        return createColumns<EquityRow>([
            {
                id: 'row',
                header: t('set.colMovement'),
                accessorFn: (r) => r.row,
                cell: ({ row }) => <span className="block whitespace-normal text-content-emphasis">{statementLabel(row.original.label, locale)}</span>,
            },
            ...equity.columns.map((c) => ({
                id: c.column,
                header: statementLabel(c.label, locale),
                accessorFn: (r: EquityRow) => r.cells.find((cell) => cell.column === c.column)?.minor,
                cell: ({ row }: { row: { original: EquityRow } }) => {
                    const minor = row.original.cells.find((cell) => cell.column === c.column)?.minor;
                    return <span className="tabular-nums">{minor == null ? '—' : statementExact(minor, locale)}</span>;
                },
            })),
            {
                id: 'total',
                header: t('set.colTotal'),
                accessorFn: (r) => r.totalMinor,
                cell: ({ row }) => <span className="font-semibold tabular-nums text-content-emphasis">{statementExact(row.original.totalMinor, locale)}</span>,
            },
        ]);
    }, [equity, t, locale]);
    return (
        <DataTable
            data-testid="erp-statement-equity-table"
            data={equity.rows}
            columns={columns}
            getRowId={(r) => r.row}
            selectionEnabled={false}
            emptyState={t('set.noLines')}
            resourceName={(plural) => t(plural ? 'set.linePlural' : 'set.line')}
        />
    );
}
