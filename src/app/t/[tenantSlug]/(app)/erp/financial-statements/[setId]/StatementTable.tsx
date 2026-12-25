'use client';

/**
 * One statement as a table (Inflect Business P18.3): its lines in the order
 * of the layout, this year beside the year before, each line opening the
 * accounts behind it. A year before that was never entered has no column of
 * zeros: the page says it is missing.
 */
import { useMemo } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { DataTable, createColumns } from '@/components/ui/table';
import { cn } from '@inflect/ui/lib/cn';
import { lineDepth, priorOf, statementExact, statementLabel, type StatementLineRow, type StatementSetWire } from '@/lib/erp/statements/statements-ui';
import { statementFigure, type StatementUnit } from './set-ui';

const INDENT = ['', 'pl-2 md:pl-4', 'pl-4 md:pl-8', 'pl-6 md:pl-12'] as const;

export function StatementTable({
    id,
    set,
    lines,
    unit,
    cash = false,
    onLine,
}: {
    id: string;
    set: StatementSetWire;
    lines: StatementLineRow[];
    unit: StatementUnit;
    /** The cash flow shows what came in and what went out, in exact figures. */
    cash?: boolean;
    onLine: (line: string) => void;
}) {
    const t = useTranslations('modules.erp.financialStatements');
    const locale = useLocale();
    const { comparatives, fiscalYear } = set;
    const withPrior = comparatives.source !== 'NONE' && (!cash || comparatives.cashFlowGiven);

    const columns = useMemo(() => {
        const figure = (row: StatementLineRow, text: string) => <span className={cn('tabular-nums', row.kind === 'TOTAL' && 'font-semibold text-content-emphasis')}>{text}</span>;
        return createColumns<StatementLineRow>([
            {
                id: 'line',
                header: t('set.colLine'),
                accessorFn: (r) => r.line,
                cell: ({ row }) => (
                    // A button, so the line opens from the keyboard too; the rest of the row opens it by click.
                    <button
                        type="button"
                        className={cn('block whitespace-normal text-left hover:underline', INDENT[Math.min(lineDepth(lines, row.original.line), 3)], row.original.kind === 'TOTAL' && 'font-semibold text-content-emphasis')}
                        onClick={() => onLine(row.original.line)}
                    >
                        {statementLabel(row.original.label, locale)}
                    </button>
                ),
            },
            ...(cash && unit === 'exact'
                ? [
                      {
                          id: 'in',
                          header: t('set.colIn'),
                          accessorFn: (r: StatementLineRow) => r.inMinor,
                          cell: ({ row }: { row: { original: StatementLineRow } }) => figure(row.original, row.original.inMinor == null ? '—' : statementExact(row.original.inMinor, locale)),
                      },
                      {
                          id: 'out',
                          header: t('set.colOut'),
                          accessorFn: (r: StatementLineRow) => r.outMinor,
                          cell: ({ row }: { row: { original: StatementLineRow } }) => figure(row.original, row.original.outMinor == null ? '—' : statementExact(row.original.outMinor, locale)),
                      },
                  ]
                : []),
            {
                id: 'year',
                header: String(fiscalYear),
                accessorFn: (r) => r.minor,
                cell: ({ row }) => figure(row.original, statementFigure(row.original, unit, locale)),
            },
            ...(withPrior
                ? [
                      {
                          id: 'prior',
                          header: String(fiscalYear - 1),
                          accessorFn: (r: StatementLineRow) => priorOf(comparatives, r.line)?.minor,
                          cell: ({ row }: { row: { original: StatementLineRow } }) => figure(row.original, statementFigure(priorOf(comparatives, row.original.line), unit, locale)),
                      },
                  ]
                : []),
        ]);
    }, [t, locale, lines, cash, unit, withPrior, comparatives, fiscalYear, onLine]);

    return (
        <DataTable
            data-testid={id}
            // A statement is read down its figures: as cards, seventy lines would
            // be nineteen thousand pixels on a phone, and no two figures would align.
            mobileFallback="scroll"
            data={lines}
            columns={columns}
            getRowId={(r) => r.line}
            selectionEnabled={false}
            onRowClick={(row) => onLine(row.original.line)}
            emptyState={t('set.noLines')}
            resourceName={(plural) => t(plural ? 'set.linePlural' : 'set.line')}
        />
    );
}
