'use client';

/**
 * The lines of one ERP journal (Inflect Business P15.3b). A row opens its
 * trace; the button in the first cell does the same for the keyboard.
 */
import { useMemo } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { createColumns, DataTable } from '@/components/ui/table';
import { ledgerAmountText } from '@/lib/erp/ledger-ui';
import type { JournalDetailWire } from './JournalClient';

type LineRow = JournalDetailWire['lines'][number];

export function JournalLinesTable({
    lines,
    periodCurrency,
    onTrace,
}: {
    lines: LineRow[];
    periodCurrency: string;
    onTrace: (lineId: string) => void;
}) {
    const t = useTranslations('modules');
    const locale = useLocale();
    const columns = useMemo(
        () =>
            createColumns<LineRow>([
                {
                    id: 'lineNo',
                    header: t('erp.journal.colLine'),
                    accessorFn: (r) => r.lineNo,
                    cell: ({ row }) => (
                        <button
                            type="button"
                            className="font-mono tabular-nums text-content-emphasis underline"
                            onClick={(e) => {
                                e.stopPropagation();
                                onTrace(row.original.id);
                            }}
                            aria-label={t('erp.journal.trace.openTrace', { line: row.original.lineNo })}
                            id={`erp-journal-line-trace-${row.original.lineNo}`}
                        >
                            {row.original.lineNo}
                        </button>
                    ),
                },
                {
                    id: 'account',
                    header: t('erp.journal.colAccount'),
                    accessorFn: (r) => r.accountCode,
                    cell: ({ row }) => (
                        <span>
                            <span className="font-mono">{row.original.accountCode}</span>{' '}
                            <span className="text-content-muted">{row.original.accountLabel}</span>
                        </span>
                    ),
                },
                {
                    id: 'debit',
                    header: t('erp.journal.colDebit'),
                    accessorFn: (r) => r.debitMinor,
                    cell: ({ row }) => <span className="whitespace-nowrap tabular-nums">{ledgerAmountText(row.original.debit, periodCurrency, locale)}</span>,
                },
                {
                    id: 'credit',
                    header: t('erp.journal.colCredit'),
                    accessorFn: (r) => r.creditMinor,
                    cell: ({ row }) => <span className="whitespace-nowrap tabular-nums">{ledgerAmountText(row.original.credit, periodCurrency, locale)}</span>,
                },
                {
                    id: 'amount',
                    header: t('erp.journal.colAmount'),
                    accessorFn: (r) => r.amount,
                    cell: ({ row }) =>
                        row.original.currency === periodCurrency ? (
                            <span className="text-content-muted">—</span>
                        ) : (
                            <span className="whitespace-nowrap tabular-nums">{ledgerAmountText(row.original.amount, row.original.currency, locale)}</span>
                        ),
                },
                {
                    id: 'document',
                    header: t('erp.journal.colDocument'),
                    accessorFn: (r) => r.documentRef ?? '',
                    cell: ({ row }) => <span className="text-content-muted">{row.original.documentRef ?? '—'}</span>,
                },
                {
                    id: 'memo',
                    header: t('erp.journal.colMemo'),
                    accessorFn: (r) => r.memo ?? '',
                    cell: ({ row }) => <span className="line-clamp-1">{row.original.memo ?? '—'}</span>,
                },
            ]),
        [t, locale, periodCurrency, onTrace],
    );
    return (
        <DataTable
            data={lines}
            columns={columns}
            getRowId={(r) => r.id}
            selectionEnabled={false}
            onRowClick={(row) => onTrace(row.original.id)}
            resourceName={(plural) => (plural ? t('erp.journal.linePlural') : t('erp.journal.lineSingular'))}
            data-testid="erp-journal-lines-table"
        />
    );
}
